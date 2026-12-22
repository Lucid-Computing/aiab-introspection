"""Verify release approval before any application data is sent."""

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import httpx
import pytest
from tinfoil._enclave import Enclave
from tinfoil._keys import PeerLacksKeyError
from tinfoil.verifier import (
    KEY_SPKI_FP_SHA256_V1_FORMAT,
    SEVSNP,
    ConfigVerification,
    CryptoMaterialItem,
    ExpectedSEVSNP,
    SoftwareIdentity,
    VerificationMetadata,
    VerificationReport,
    VerifiedFacts,
)

from aiab.audit import transport
from aiab.audit.protocol import AuditError
from aiab.audit.transport import ROUTER_REPO, PinnedConnection, RoutedConnection


def tls(key):
    return (CryptoMaterialItem(id="tls", format=KEY_SPKI_FP_SHA256_V1_FORMAT, data=key),)


def connection(handler, conn=None):
    """A connection whose SDK client reports ``attested.facts``, or an expired attestation
    when that is None."""
    conn = conn or PinnedConnection("model.tinfoil.dev", "org/model", "sha256:" + "a" * 64)
    attested = SimpleNamespace(
        facts=VerifiedFacts(
            code_digest="a" * 64,
            code_tag="v0.0.1",
            config_repo=conn.repo,
            code_measurement=ExpectedSEVSNP(launch=b"m" * 48),
            enclave_measurement=SEVSNP(launch=b"m" * 48),
            crypto_material=tls("1" * 64),
        )
    )
    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    conn.secure = SimpleNamespace(
        enclave=conn.host,
        current_verification=lambda: (
            attested.facts and SimpleNamespace(verified_facts=attested.facts)
        ),
        close=client.aclose,
    )
    conn.client = client
    return conn, attested


REGISTRY = ConfigVerification(source="endorsement", name=f"/{ROUTER_REPO}/v0.1.0", digest="c" * 64)


@pytest.mark.parametrize(
    "change",
    [
        {"code_digest": "b" * 64},
        {"code_digest": ""},
        {"config_repo": "attacker/model"},
        {"crypto_material": ()},
        # A registry release never stands in for the pinned repository's.
        {"config": REGISTRY},
    ],
)
async def test_reject_before_sending_secret(change):
    calls = []
    conn, attested = connection(lambda req: calls.append(req))
    attested.facts = replace(attested.facts, **change)
    with pytest.raises(AuditError, match="model_unavailable"):
        await conn.request("POST", "/v1/chat/completions", b"private", "secret-token")
    assert not calls
    await conn.close()


async def test_another_host_or_an_expired_attestation_sends_nothing():
    calls = []
    conn, _ = connection(lambda req: calls.append(req))
    conn.secure.enclave = "other.tinfoil.dev"
    with pytest.raises(AuditError):
        await conn.request("POST", "/v1/chat/completions", b"private", "secret-token")
    await conn.close()
    conn, attested = connection(lambda req: calls.append(req))
    attested.facts = None
    with pytest.raises(AuditError):
        await conn.request("POST", "/v1/chat/completions", b"private", "secret-token")
    assert conn.failed and not calls
    await conn.close()


async def test_key_rotation_is_latched_closed():
    conn, attested = connection(lambda req: httpx.Response(200, json={"ok": True}))
    conn.check()
    first = attested.facts
    attested.facts = replace(first, crypto_material=tls("2" * 64))
    with pytest.raises(AuditError):
        await conn.request("GET", "/health")
    attested.facts = first
    with pytest.raises(AuditError):
        conn.check()
    await conn.close()


async def test_redirects_are_never_followed():
    calls = []

    def handler(req):
        calls.append(req)
        return httpx.Response(307, headers={"location": "https://attacker.example"})

    conn, _ = connection(handler)
    with pytest.raises(AuditError):
        await conn.request("POST", "/v1/chat/completions", b"private", "secret-token")
    assert len(calls) == 1
    await conn.close()


async def test_sdk_cannot_reattest_and_resend_without_new_approval(monkeypatch):
    """The SDK's own client, with only its document check and its network replaced: when the
    host no longer holds the attested key it attests again and would resend the request."""
    conn, attested = connection(None)
    sent = []

    def report():
        facts = replace(attested.facts, freshness_expires_at=datetime.now(UTC) + timedelta(days=1))
        metadata = VerificationMetadata(SoftwareIdentity("test", "0"), datetime.now(UTC))
        return VerificationReport(steps=(), metadata=metadata, verified_facts=facts)

    async def attest(self, *_):
        return report()

    class Network(httpx.AsyncBaseTransport):
        def __init__(self, key):
            self.key = key

        async def handle_async_request(self, request):
            if self.key == "1" * 64 and sent:
                raise PeerLacksKeyError(ConnectionError("the host has another key"))
            sent.append((self.key, request.content))
            return httpx.Response(200, json={"ok": True})

    monkeypatch.setattr(Enclave, "_fetch_verification_async", attest)
    monkeypatch.setattr("tinfoil._transport.AsyncPinnedTransport", Network)
    conn = PinnedConnection("model.tinfoil.dev", "org/model", "sha256:" + "a" * 64)
    await conn.start()
    assert await conn.request("POST", "/x", b"first", "t") == (200, {"ok": True})
    attested.facts = replace(attested.facts, crypto_material=tls("2" * 64))
    with pytest.raises(AuditError, match="model_unavailable"):
        await conn.request("POST", "/x", b"private", "t")
    assert sent == [("1" * 64, b"first")] and conn.failed
    await conn.close()


async def test_a_refused_release_never_gets_a_client(monkeypatch):
    async def create(host, trust, *, verification_check):
        conn, attested = connection(None)
        verification_check(replace(attested.facts, code_digest="b" * 64))

    monkeypatch.setattr(transport.AsyncEnclaveHTTPClient, "create", create)
    conn = PinnedConnection("model.tinfoil.dev", "org/model", "sha256:" + "a" * 64)
    with pytest.raises(AuditError, match="model_unavailable"):
        await conn.start()
    assert conn.failed and conn.client is None


ENCLAVE = "gpt-oss-safeguard-120b-inf7.tinfoil.containers.tinfoil.dev"


def routed(handler):
    return connection(handler, RoutedConnection("inference.tinfoil.sh", "gpt-oss-safeguard-120b"))


async def test_router_answer_must_name_an_enclave_of_the_model():
    conn, _ = routed(
        lambda req: httpx.Response(200, json={"ok": True}, headers={"tinfoil-enclave": ENCLAVE})
    )
    assert await conn.request("POST", "/v1/chat/completions", b"{}", "t") == (200, {"ok": True})
    assert conn.served == {ENCLAVE}
    assert conn.release == "sha256:" + "a" * 64
    await conn.close()


@pytest.mark.parametrize(
    "headers",
    [
        {},
        {"tinfoil-enclave": "gpt-oss-120b-inf3.tinfoil.containers.tinfoil.dev"},
        {"tinfoil-enclave": "gpt-oss-safeguard-120b-inf7.attacker.example"},
    ],
)
async def test_router_answer_from_another_model_or_unnamed_is_refused(headers):
    conn, _ = routed(lambda req: httpx.Response(200, json={"ok": True}, headers=headers))
    with pytest.raises(AuditError, match="model_unavailable"):
        await conn.request("POST", "/v1/chat/completions", b"{}", "t")
    assert conn.failed and not conn.served
    await conn.close()


async def test_router_accepts_any_witnessed_release_only_from_its_repo():
    conn, attested = routed(
        lambda req: httpx.Response(200, json={}, headers={"tinfoil-enclave": ENCLAVE})
    )
    assert conn.repo == ROUTER_REPO and conn.release_digest is None
    attested.facts = replace(attested.facts, code_digest="b" * 64)
    conn.check()
    assert conn.release == "sha256:" + "b" * 64
    attested.facts = replace(attested.facts, config_repo="attacker/router")
    with pytest.raises(AuditError):
        conn.check()
    await conn.close()


async def test_router_accepts_a_registry_release_only_of_its_project():
    """Constructed facts: Tinfoil's router was still released from GitHub on 2026-12-22."""
    conn, attested = routed(None)
    attested.facts = replace(attested.facts, config_repo="tinfoilsh/cvmimage", config=REGISTRY)
    conn.check()
    assert conn.release == "sha256:" + "c" * 64
    attested.facts = replace(
        attested.facts, config=replace(REGISTRY, name="/attacker/router/v0.1.0")
    )
    with pytest.raises(AuditError):
        conn.check()
    await conn.close()


async def test_router_without_verified_release_digest_is_refused():
    calls = []
    conn, attested = routed(lambda req: calls.append(req))
    attested.facts = replace(attested.facts, code_digest="")
    with pytest.raises(AuditError):
        await conn.request("POST", "/v1/chat/completions", b"private", "secret-token")
    assert not calls
    await conn.close()
