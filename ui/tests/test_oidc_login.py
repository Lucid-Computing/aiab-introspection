"""OpenID Connect login: the browser goes to the provider and comes back with a code; the
server exchanges it, checks the ID token and issues its own cookie; an optional provider group gates
access; admins.json says who is the lab, everyone else is the auditor."""

import json
import time
from dataclasses import replace
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient

from server import app as web
from server import auth
from server.config import load_settings

ISSUER = "https://lucid.okta.example"
CLIENT_ID = "0oa-test-client"
CLIENT_SECRET = "client-secret-unused"
ORIGIN = "http://testserver"
REDIRECT = ORIGIN + "/login/callback"


@pytest.fixture(scope="module")
def keypair():
    private = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(private.public_key()))
    jwk.update(kid="okta-key-1", use="sig", alg="RS256")
    return private, jwk


class FakeOkta:
    """Discovery, the key set and the token endpoint. ``claims`` is what the next ID token
    carries; ``issued`` records what the token endpoint was asked."""

    def __init__(self, private, jwk):
        self.private, self.jwk = private, jwk
        self.claims = {}
        self.issued = []
        self.nonce = None  # set by the test from the authorize request

    def id_token(self, **override):
        now = int(time.time())
        claims = {
            "iss": ISSUER,
            "aud": CLIENT_ID,
            "sub": "00u-teddy",
            "iat": now,
            "exp": now + 300,
            "nonce": self.nonce,
            "preferred_username": "teddy@lucid.example",
            "email": "teddy@lucid.example",
            "name": "Teddy Lab",
            "groups": ["Everyone", "aiab"],
        }
        claims.update(self.claims)
        claims.update(override)
        claims = {k: v for k, v in claims.items() if v is not None}  # None: leave it out
        return jwt.encode(claims, self.private, algorithm="RS256", headers={"kid": "okta-key-1"})

    def __call__(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/.well-known/openid-configuration":
            return httpx.Response(
                200,
                json={
                    "issuer": ISSUER,
                    "authorization_endpoint": f"{ISSUER}/oauth2/v1/authorize",
                    "token_endpoint": f"{ISSUER}/oauth2/v1/token",
                    "jwks_uri": f"{ISSUER}/oauth2/v1/keys",
                    "end_session_endpoint": f"{ISSUER}/oauth2/v1/logout",
                },
            )
        if path == "/oauth2/v1/keys":
            return httpx.Response(200, json={"keys": [self.jwk]})
        if path == "/oauth2/v1/token":
            form = parse_qs(request.content.decode())
            self.issued.append(
                {k: v[0] for k, v in form.items()} | {"auth": request.headers.get("authorization")}
            )
            if form["code"][0] != "good-code":
                return httpx.Response(
                    400, json={"error": "invalid_grant", "error_description": "bad code"}
                )
            return httpx.Response(
                200,
                json={"id_token": self.id_token(), "access_token": "at", "token_type": "Bearer"},
            )
        return httpx.Response(404)


@pytest.fixture
def okta(keypair, monkeypatch, tmp_path):
    private, jwk = keypair
    fake = FakeOkta(private, jwk)
    admins = tmp_path / "admins.json"
    auth.save_admin(admins, "Teddy@lucid.example", True)  # case does not matter
    login = auth.OidcLogin(
        ISSUER,
        CLIENT_ID,
        CLIENT_SECRET,
        admins_file=admins,
        group="aiab",  # the Okta shape: a group in the ID token, fetched with its scope
        scopes="openid profile email groups",
        transport=httpx.MockTransport(fake),
    )
    monkeypatch.setattr(web, "oidc", login)
    monkeypatch.setattr(
        web,
        "settings",
        replace(
            load_settings(),
            oidc_issuer=ISSUER,
            oidc_client_id=CLIENT_ID,
            oidc_client_secret=CLIENT_SECRET,
            admins_file=admins,
            accounts_file=tmp_path / "accounts.json",
        ),
    )
    auth.save_account(  # a local account the operator made on this side, next to Okta
        web.settings.accounts_file,
        auth.Account("demo", "auditor", "Demo", auth.hash_password("demo-pass-1234")),
    )
    fake.admins = admins
    return fake


@pytest.fixture
def client():
    return TestClient(web.app, follow_redirects=False)


def start(client, okta, next_path="/a/bio/plan"):
    """GET /login/start: returns the state the provider must echo and the callback params."""
    response = client.get("/login/start", params={"next": next_path})
    assert response.status_code == 303
    url = urlsplit(response.headers["location"])
    q = {k: v[0] for k, v in parse_qs(url.query).items()}
    assert f"{url.scheme}://{url.netloc}{url.path}" == f"{ISSUER}/oauth2/v1/authorize"
    assert q["response_type"] == "code" and q["client_id"] == CLIENT_ID
    assert q["redirect_uri"] == REDIRECT and q["code_challenge_method"] == "S256"
    assert ("groups" in q["scope"].split()) == bool(web.oidc.group)  # scope follows the setting
    okta.nonce = q["nonce"]
    return q


def test_login_page_offers_the_provider_and_links_the_password_form(okta, client):
    html = client.get("/login?next=/runs").text
    assert 'href="/login/start?next=/runs"' in html and "Sign in with WorkOS" in html
    assert 'name="password"' not in html  # local accounts have their own screen
    assert 'href="/login/local?next=/runs"' in html
    local = client.get("/login/local?next=/runs").text
    assert 'name="password"' in local and 'href="/login?next=/runs"' in local


def test_the_whole_flow_issues_the_ui_cookie_with_the_party_from_the_group(okta, client):
    q = start(client, okta)
    response = client.get("/login/callback", params={"code": "good-code", "state": q["state"]})
    assert response.status_code == 303 and response.headers["location"] == "/a/bio/plan"
    user = web.signer.read(response.cookies[web.COOKIE])
    assert user == {
        "username": "teddy",
        "party": "lab",
        "display_name": "Teddy Lab",
        "email": "teddy@lucid.example",
    }
    assert response.cookies.get(web.ID_TOKEN_COOKIE)
    # The code went to the token endpoint with PKCE and the client secret, not in the URL.
    [asked] = okta.issued
    assert asked["grant_type"] == "authorization_code" and asked["redirect_uri"] == REDIRECT
    assert asked["code_verifier"] and asked["auth"].startswith("Basic ")


def test_anyone_not_on_the_admin_list_is_the_auditor(okta, client):
    okta.claims = {"preferred_username": "caleb@auditor.example", "email": "caleb@auditor.example"}
    q = start(client, okta)
    response = client.get("/login/callback", params={"code": "good-code", "state": q["state"]})
    assert web.signer.read(response.cookies[web.COOKIE])["party"] == "auditor"
    assert web.signer.read(response.cookies[web.COOKIE])["username"] == "caleb"


def test_not_in_the_group_is_refused_and_a_stranger_is_the_auditor(okta, client):
    okta.claims = {"groups": ["Everyone"]}
    q = start(client, okta)
    response = client.get("/login/callback", params={"code": "good-code", "state": q["state"]})
    assert response.status_code == 200 and web.COOKIE not in response.cookies
    assert "not in the aiab group" in response.text
    okta.claims = {
        "email": "stranger@lucid.example",
        "preferred_username": "stranger@lucid.example",
    }
    q = start(client, okta)
    response = client.get("/login/callback", params={"code": "good-code", "state": q["state"]})
    assert response.status_code == 303
    assert web.signer.read(response.cookies[web.COOKIE])["party"] == "auditor"
    # The operator makes them an admin; the next login is the lab without a restart.
    auth.save_admin(okta.admins, "stranger@lucid.example", True)
    q = start(client, okta)
    response = client.get("/login/callback", params={"code": "good-code", "state": q["state"]})
    assert web.signer.read(response.cookies[web.COOKIE])["party"] == "lab"


def test_no_group_setting_means_anyone_signed_in_gets_in(okta, client):
    """The WorkOS shape: no groups claim in the ID token at all, and no groups scope."""
    web.oidc.group = None
    web.oidc.scopes = "openid profile email"
    okta.claims = {"groups": None}
    q = start(client, okta)
    response = client.get("/login/callback", params={"code": "good-code", "state": q["state"]})
    assert response.status_code == 303
    assert web.signer.read(response.cookies[web.COOKIE])["party"] == "lab"
    auth.save_admin(web.settings.admins_file, "teddy@lucid.example", False)  # demoted
    q = start(client, okta)
    response = client.get("/login/callback", params={"code": "good-code", "state": q["state"]})
    assert response.status_code == 303
    assert web.signer.read(response.cookies[web.COOKIE])["party"] == "auditor"


def test_defaults_are_the_workos_shape(monkeypatch):
    for key in ("OIDC_GROUP", "OIDC_SCOPES", "OIDC_PROVIDER_NAME"):
        monkeypatch.delenv(key, raising=False)
    settings = load_settings()
    assert settings.oidc_group is None and settings.oidc_scopes == "openid profile email"
    assert settings.oidc_provider_name == "WorkOS"


def test_admin_file_and_cli(tmp_path, monkeypatch):
    path = tmp_path / "admins.json"
    assert auth.load_admins(path) == set()  # no file yet: nobody is the lab
    auth.save_admin(path, "B@x.example", True)
    auth.save_admin(path, "a@x.example", True)
    auth.save_admin(path, "a@x.example", True)  # twice is once
    assert json.loads(path.read_text()) == {"admin": ["a@x.example", "b@x.example"]}
    assert auth.main(["admin", "c@x.example", "--file", str(path)]) == 0
    assert auth.main(["admin", "b@x.example", "--remove", "--file", str(path)]) == 0
    assert auth.load_admins(path) == {"a@x.example", "c@x.example"}


def test_the_committed_admins_file_is_the_lab():
    admins = auth.load_admins(Path(__file__).resolve().parents[1] / "admins.json")
    assert admins == {"jonathan.ng@lucidcomputing.ai", "teddy.chang@lucidcomputing.ai"}


def test_wrong_state_missing_cookie_and_provider_errors_are_refused(okta, client):
    q = start(client, okta)
    wrong = client.get("/login/callback", params={"code": "good-code", "state": "someone-elses"})
    assert wrong.status_code == 200 and "not the one this browser started" in wrong.text
    refused = client.get(
        "/login/callback",
        params={"state": q["state"], "error": "access_denied", "error_description": "no app"},
    )
    assert refused.status_code == 200 and "WorkOS refused: no app" in refused.text
    bad_code = client.get("/login/callback", params={"code": "bad-code", "state": q["state"]})
    assert bad_code.status_code == 200 and "bad code" in bad_code.text
    fresh = TestClient(web.app, follow_redirects=False)  # no login cookie at all
    assert (
        "not the one this browser started"
        in fresh.get("/login/callback", params={"code": "good-code", "state": q["state"]}).text
    )


def test_id_token_for_another_client_issuer_nonce_or_expired_is_refused(okta, client):
    login = web.oidc
    q = start(client, okta)
    for override, reason in [
        ({"aud": "other-client"}, "did not verify"),
        ({"iss": "https://evil.example"}, "did not verify"),
        ({"exp": int(time.time()) - 60}, "did not verify"),
        ({"nonce": "other"}, "not belong to this login attempt"),
    ]:
        with pytest.raises(auth.LoginError, match=reason):
            login.claims(okta.id_token(**override), q["nonce"])
    assert login.claims(okta.id_token(), q["nonce"])["sub"] == "00u-teddy"


def test_local_accounts_work_next_to_okta(okta, client):
    bad = client.post("/login", data={"username": "demo", "password": "whatever-1234"})
    assert bad.status_code == 200 and web.COOKIE not in bad.cookies
    assert 'name="password"' in bad.text  # the error stays on the local-account screen
    good = client.post("/login", data={"username": "demo", "password": "demo-pass-1234"})
    assert good.status_code == 303
    assert web.signer.read(good.cookies[web.COOKIE])["party"] == "auditor"
    assert client.post("/logout").headers["location"] == "/login"  # no Okta session to end


def test_logout_ends_the_provider_session_too_when_it_has_an_end_session_endpoint(okta, client):
    q = start(client, okta)
    client.get("/login/callback", params={"code": "good-code", "state": q["state"]})
    response = client.post("/logout")
    assert response.status_code == 303
    url = urlsplit(response.headers["location"])
    assert url.path == "/oauth2/v1/logout"
    out = {k: v[0] for k, v in parse_qs(url.query).items()}
    assert out["post_logout_redirect_uri"] == ORIGIN + "/login" and out["id_token_hint"]


def test_redirect_uri_follows_the_proxy_headers(okta, client):
    response = client.get(
        "/login/start", headers={"x-forwarded-proto": "https", "host": "aiab-ui-dev.onrender.com"}
    )
    q = {k: v[0] for k, v in parse_qs(urlsplit(response.headers["location"]).query).items()}
    assert q["redirect_uri"] == "https://aiab-ui-dev.onrender.com/login/callback"


def test_discovery_must_name_the_same_issuer(keypair, tmp_path):
    private, jwk = keypair

    def lying(request):
        return httpx.Response(200, json={"issuer": "https://other.example"})

    login = auth.OidcLogin(
        ISSUER,
        CLIENT_ID,
        CLIENT_SECRET,
        admins_file=tmp_path / "a.json",
        transport=httpx.MockTransport(lying),
    )
    with pytest.raises(auth.LoginError, match="calls itself"):
        login.metadata()


def test_without_okta_the_local_accounts_still_work(tmp_path, monkeypatch, client):
    monkeypatch.setattr(web, "oidc", None)
    monkeypatch.setattr(  # whatever ui/.env holds, this test is the no-Okta case
        web,
        "settings",
        replace(
            load_settings(),
            accounts_file=tmp_path / "accounts.json",
            oidc_issuer=None,
            oidc_client_id=None,
            oidc_client_secret=None,
        ),
    )
    auth.save_account(
        web.settings.accounts_file,
        auth.Account("caleb", "auditor", "Caleb", auth.hash_password("auditor-pass-1")),
    )
    assert 'name="password"' in client.get("/login").text
    assert client.get("/login/start").status_code == 303  # back to /login with an error
    bad = client.post("/login", data={"username": "caleb", "password": "wrong-pass-1"})
    assert bad.status_code == 200 and web.COOKIE not in bad.cookies
    assert 'name="password"' in bad.text  # the error stays on the local-account screen
    good = client.post("/login", data={"username": "caleb", "password": "auditor-pass-1"})
    assert good.status_code == 303
    assert web.signer.read(good.cookies[web.COOKIE])["party"] == "auditor"
    assert client.post("/logout").headers["location"] == "/login"


def test_bootstrap_adds_new_accounts_and_keeps_existing_passwords(tmp_path, monkeypatch, capsys):
    path = tmp_path / "accounts.json"
    auth.save_account(path, auth.Account("lab@lab.com", "lab", "Lab", auth.hash_password("kept-1")))
    entries = "lab@lab.com:lab:lab123,auditor@auditor.com:auditor:auditor123,x:lab:short"
    monkeypatch.setenv("UI_BOOTSTRAP_ACCOUNTS", entries)
    assert auth.main(["bootstrap", "--file", str(path)]) == 0
    assert auth.authenticate(path, "lab@lab.com", "kept-1") is not None  # not overwritten
    assert auth.authenticate(path, "auditor@auditor.com", "auditor123").party == "auditor"
    assert "skipping x" in capsys.readouterr().err


# UI_LAB_EMAILS and UI_AUDITOR_EMAILS: a service's own list of who the provider may sign in.

LISTED = {"teddy@lucid.example": "auditor", "noor@partner.example": "lab"}


def callback(client, okta, **claims):
    """One sign-in with these ID token claims (None leaves a claim out): the response."""
    okta.claims = claims
    q = start(client, okta)
    return client.get("/login/callback", params={"code": "good-code", "state": q["state"]})


def test_a_listed_verified_email_gets_its_lists_party_and_admins_json_is_not_read(
    okta, client, monkeypatch
):
    monkeypatch.setattr(web.oidc, "allowed", LISTED)
    # teddy is the lab in admins.json; this service's list says auditor, and the list decides.
    teddy = callback(client, okta, email_verified=True)
    assert teddy.status_code == 303
    assert web.signer.read(teddy.cookies[web.COOKIE])["party"] == "auditor"
    # Case and spaces around the address do not matter.
    noor = callback(
        client, okta, email=" Noor@Partner.Example ", preferred_username=None, email_verified=True
    )
    assert web.signer.read(noor.cookies[web.COOKIE]) == {
        "username": "noor",
        "party": "lab",
        "display_name": "Teddy Lab",
        "email": "noor@partner.example",
    }


def test_an_unlisted_email_is_refused_on_the_login_page_with_no_cookie(okta, client, monkeypatch):
    monkeypatch.setattr(web.oidc, "allowed", LISTED)
    response = callback(
        client,
        okta,
        email="stranger@lucid.example",
        preferred_username="stranger@lucid.example",
        email_verified=True,
    )
    assert response.status_code == 200 and web.COOKIE not in response.cookies
    assert "stranger@lucid.example is signed in but not on this UI" in response.text
    # An empty list is still a list: nobody gets in.
    monkeypatch.setattr(web.oidc, "allowed", {})
    response = callback(client, okta, email_verified=True)
    assert response.status_code == 200 and web.COOKIE not in response.cookies


def test_with_no_auditor_list_any_other_verified_email_is_the_auditor(okta, client, monkeypatch):
    monkeypatch.setattr(web.oidc, "allowed", {"noor@partner.example": "lab", "*": "auditor"})
    sam = callback(
        client, okta, email="sam@else.example", preferred_username=None, email_verified=True
    )
    assert web.signer.read(sam.cookies[web.COOKIE])["party"] == "auditor"
    assert web.signer.read(sam.cookies[web.COOKIE])["username"] == "sam"
    # The lab stays the lab; teddy, in admins.json, is not the lab here.
    noor = callback(client, okta, email="noor@partner.example", email_verified=True)
    assert web.signer.read(noor.cookies[web.COOKIE])["party"] == "lab"
    teddy = callback(client, okta, email_verified=True)
    assert web.signer.read(teddy.cookies[web.COOKIE])["party"] == "auditor"
    # Unverified is still refused.
    response = callback(client, okta, email="sam@else.example", email_verified=False)
    assert web.COOKIE not in response.cookies and "is verified" in response.text
    # Another address with a listed person's user name would share their sessions: refused.
    response = callback(client, okta, email="noor@evil.example", email_verified=True)
    assert web.COOKIE not in response.cookies
    assert "already has the user name" in response.text and "noor@evil.example" in response.text


@pytest.mark.parametrize("verified", [None, False, "true", 1])
def test_a_listed_email_the_provider_has_not_verified_is_refused(
    okta, client, monkeypatch, verified
):
    monkeypatch.setattr(web.oidc, "allowed", LISTED)
    response = callback(client, okta, email_verified=verified)
    assert response.status_code == 200 and web.COOKIE not in response.cookies
    assert "does not say teddy@lucid.example is verified" in response.text


def test_only_the_email_claim_counts_against_the_list(okta, client, monkeypatch):
    monkeypatch.setattr(web.oidc, "allowed", LISTED)
    # A listed address in preferred_username does not admit another email.
    response = callback(
        client,
        okta,
        preferred_username="teddy@lucid.example",
        email="mallory@evil.example",
        email_verified=True,
    )
    assert web.COOKIE not in response.cookies and "mallory@evil.example" in response.text
    # No email claim at all: preferred_username and sub do not stand in for it.
    response = callback(
        client, okta, email=None, preferred_username="teddy@lucid.example", email_verified=True
    )
    assert web.COOKIE not in response.cookies and "sent no email" in response.text
    # The username comes from the email too: it decides whose sessions an auditor sees.
    response = callback(client, okta, preferred_username="someone-else", email_verified=True)
    assert web.signer.read(response.cookies[web.COOKIE])["username"] == "teddy"


def test_the_group_is_still_required_with_a_list(okta, client, monkeypatch):
    monkeypatch.setattr(web.oidc, "allowed", LISTED)
    response = callback(client, okta, groups=["Everyone"], email_verified=True)
    assert response.status_code == 200 and web.COOKIE not in response.cookies
    assert "not in the aiab group" in response.text


def test_a_local_account_signs_in_whatever_the_list_says(okta, client, monkeypatch):
    monkeypatch.setattr(web.oidc, "allowed", {})  # the list covers the provider only
    good = client.post("/login", data={"username": "demo", "password": "demo-pass-1234"})
    assert good.status_code == 303
    assert web.signer.read(good.cookies[web.COOKIE])["party"] == "auditor"


def test_the_lists_come_from_the_environment():
    from server.config import signin_emails_from_env as lists

    assert lists({}) is None  # unset: anyone the provider signs in, as before
    assert lists({"UI_LAB_EMAILS": "", "UI_AUDITOR_EMAILS": ""}) == {}  # both empty: nobody
    assert lists({"UI_AUDITOR_EMAILS": " , "}) == {}
    # No auditor list: every other verified email is the auditor.
    assert lists({"UI_LAB_EMAILS": "Noor@Partner.example"}) == {
        "noor@partner.example": "lab",
        "*": "auditor",
    }
    assert lists({"UI_LAB_EMAILS": ""}) == {"*": "auditor"}
    assert lists(
        {
            "UI_LAB_EMAILS": "Noor@Partner.example, noor@partner.example",
            "UI_AUDITOR_EMAILS": "a@b.c",
        }
    ) == {"noor@partner.example": "lab", "a@b.c": "auditor"}
    for bad in (
        {"UI_LAB_EMAILS": "noor"},  # not an address
        {"UI_LAB_EMAILS": "@partner.example"},  # a domain is not an address
        {"UI_AUDITOR_EMAILS": "Noor <noor@partner.example>"},
        {"UI_LAB_EMAILS": "a@b.c", "UI_AUDITOR_EMAILS": "A@b.c"},  # on both lists
        {"UI_LAB_EMAILS": "sam@one.example", "UI_AUDITOR_EMAILS": "sam@two.example"},  # one name
    ):
        with pytest.raises(ValueError):
            lists(bad)
