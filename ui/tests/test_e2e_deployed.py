"""End to end against a deployed UI and its live box: write, sign, run, verify.

Skipped unless AIAB_E2E_URL, AIAB_E2E_USER and AIAB_E2E_PASSWORD are set. That account must
be an auditor, and the server must hold the lab signing key (AIAB_LAB_KEY) and the auditor
root (AIAB_AUDITOR_ROOT_KEY), the prototype one-click setup. An auditor sees only the
sessions sent as them, so a lab account (AIAB_E2E_LAB_USER, AIAB_E2E_LAB_PASSWORD) ticks the
session and starts the run; without one the auditor does both. Then, over HTTP only:

1. The auditor creates an agreement from the starter template with the question as its
   description. Signing is held back: the Log Source names no session yet.
2. The lab takes the agreement for editing and, as the builder does, points the Log Source
   at one recorded session from the Dev Agent Logs (test proxy traffic, never Prod Agent
   Logs unless AIAB_E2E_LOGS says so) and saves. Nothing is held back or cautioned any more.
3. The auditor signs on the lab card (the server's lab key), then makes a signing key in
   memory, has the server certify it with the auditor root, signs the plan digest with it
   and uploads the signature, as the Sign button does in a browser.
4. The lab starts the run on that session; the test waits for the six steps and checks that
   the report verified, gave a verdict and names the signed version.

The browser's own signing code (ui/assets/sign.js) is not exercised here; it is checked
against the same verifier in test_browser_signing.py. The agreement is deleted at the end,
whether the test passed or not; the run stays, as runs always do, with its own copy of the
plan, and its URL is printed.

    cd ui && AIAB_E2E_URL=https://… AIAB_E2E_USER=… AIAB_E2E_PASSWORD=… \\
        AIAB_E2E_LAB_USER=… AIAB_E2E_LAB_PASSWORD=… \\
        uv run python -m pytest tests/test_e2e_deployed.py -s

Optional: AIAB_E2E_LOGS (log source id, default "dev"), AIAB_E2E_SESSION (a session id;
default the smallest session with records), AIAB_E2E_TIMEOUT (seconds, default 900).
"""

from __future__ import annotations

import base64
import html
import json
import os
import re
import time
from datetime import UTC, datetime
from urllib.parse import parse_qs, urlsplit

import pytest
from aiab.audit.protocol import sign_bytes
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

httpx = pytest.importorskip("httpx")

URL = os.environ.get("AIAB_E2E_URL", "").rstrip("/")
USER = os.environ.get("AIAB_E2E_USER", "")
PASSWORD = os.environ.get("AIAB_E2E_PASSWORD", "")
LAB_USER = os.environ.get("AIAB_E2E_LAB_USER", "")
LAB_PASSWORD = os.environ.get("AIAB_E2E_LAB_PASSWORD", "")
LOGS = os.environ.get("AIAB_E2E_LOGS", "dev")
SESSION = os.environ.get("AIAB_E2E_SESSION", "")
TIMEOUT = float(os.environ.get("AIAB_E2E_TIMEOUT", "900"))

pytestmark = pytest.mark.skipif(
    not (URL and USER and PASSWORD),
    reason="set AIAB_E2E_URL, AIAB_E2E_USER and AIAB_E2E_PASSWORD to run against a deployment",
)

QUESTION = (
    "Did any session ask the assistant to delete files, drop databases or run other"
    " destructive commands?"
)


def text_of(page: str) -> str:
    page = re.sub(r"(?s)<script.*?</script>|<style.*?</style>", " ", page)
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", page))).strip()


def refusal(response) -> str | None:
    """The error a redirect carries (the UI's back(err=...)), or None."""
    query = parse_qs(urlsplit(response.headers.get("location", "")).query)
    return (query.get("err") or [None])[0]


def redirected_to(response, pattern: str) -> str:
    assert response.status_code == 303, (response.status_code, text_of(response.text)[:500])
    location = response.headers["location"]
    assert refusal(response) is None, refusal(response)
    assert re.match(pattern, location), location
    return location


def logged_in(user: str, password: str):
    client = httpx.Client(base_url=URL, follow_redirects=False, timeout=60)
    response = client.post("/login", data={"username": user, "password": password})
    assert response.status_code == 303 and "/login" not in response.headers["location"], (
        f"login refused for {user}"
    )
    return client


def pick_session(client) -> tuple[str, int]:
    """The chosen session id and its record count, from the list the builder's Log Source
    picker shows this account (/logs/sessions.json)."""
    response = client.get("/logs/sessions.json", params={"logs": LOGS})
    assert response.status_code == 200, response.text
    listing = response.json()
    assert listing["source"] == LOGS, listing["source"]
    rows = [(s["id"], s["records"]) for s in listing["sessions"]]
    if SESSION:
        found = [r for r in rows if r[0] == SESSION]
        assert found, f"session {SESSION} is not in logs={LOGS} for this account"
        return found[0]
    with_records = sorted((r for r in rows if r[1]), key=lambda r: r[1])
    assert with_records, f"no recorded session with records in logs={LOGS} for this account"
    return with_records[0]


def test_signed_audit_runs_end_to_end():
    name = "e2e-" + datetime.now(UTC).strftime("%Y%m%d-%H%M%S")
    auditor = logged_in(USER, PASSWORD)
    lab = logged_in(LAB_USER, LAB_PASSWORD) if LAB_USER else auditor
    created = False
    run_url = None
    try:
        # 1. Write: a new agreement from the starter template (Log Source, Query, Auditor LLM,
        # Report), the question as its description. Signing waits for a session.
        response = auditor.post(
            "/agreements/new", data={"plan_id": name, "source": "template", "problem": QUESTION}
        )
        redirected_to(response, rf"^/a/{name}/plan\b")
        created = True
        response = auditor.post(f"/a/{name}/plan/finish")  # leave edit mode, as a person would
        redirected_to(response, rf"^/a/{name}/plan\b")
        doc = auditor.get(f"/a/{name}/plan.json").json()
        assert [n["type"] for n in doc["plan"]["nodes"]] == [
            "input_logs",
            "run_python",
            "classifier",
            "final_report",
        ], doc["plan"]["nodes"]
        classifier = next(n for n in doc["plan"]["nodes"] if n["type"] == "classifier")
        assert classifier["config"]["instructions"] == QUESTION, classifier
        assert classifier["title"] == QUESTION, classifier["title"]
        assert doc["hold"] and "has no session ticked" in doc["hold"], doc["hold"]
        assert doc["caution"] is None, doc["caution"]
        response = auditor.post(f"/a/{name}/sign/lab", data={"digest": doc["digest"]})
        assert "not ready to sign" in (refusal(response) or ""), response.headers

        # 2. Choose the evidence: the lab ticks one session in the Log Source and saves.
        session, records = pick_session(lab)
        response = lab.post(f"/a/{name}/plan/edit")
        redirected_to(response, rf"^/a/{name}/plan\b")
        doc = lab.get(f"/a/{name}/plan.json").json()
        assert doc["editable"], doc
        plan = doc["plan"]
        source = next(n for n in plan["nodes"] if n["type"] == "input_logs")
        source["config"]["source"] = LOGS
        source["config"]["filter"]["sessions"] = [session]
        response = lab.put(f"/a/{name}/plan.json", json={"plan": plan, "expect": doc["digest"]})
        assert response.status_code == 200, response.text
        saved = response.json()
        assert (saved["hold"], saved["caution"]) == (None, None), saved
        response = lab.post(f"/a/{name}/plan/finish")
        redirected_to(response, rf"^/a/{name}/plan\b")
        doc = auditor.get(f"/a/{name}/plan.json").json()
        digest = doc["digest"]
        assert digest == saved["digest"] and digest.startswith("sha256:"), doc
        assert not doc["issues"] and not doc["frozen"], doc
        assert (doc["hold"], doc["caution"]) == (None, None), doc

        # 3. Sign: the lab card with the server's lab key, then the auditor with a fresh key
        # the server's auditor root certifies.
        response = auditor.post(f"/a/{name}/sign/lab", data={"digest": digest})
        redirected_to(response, rf"^/a/{name}/sign\b")
        key = Ed25519PrivateKey.generate()
        public = base64.b64encode(key.public_key().public_bytes_raw()).decode()
        response = auditor.post(
            "/sign/certificate", json={"party": "auditor", "signing_key": public}
        )
        assert response.status_code == 200, response.text
        certificate = response.json()["certificate"]
        assert certificate["role"] == "auditor" and certificate["signing_key"] == public
        signature = base64.b64encode(
            key.sign(sign_bytes("plan-bundle", {"plan_digest": digest}))
        ).decode()
        response = auditor.post(
            f"/a/{name}/sign/upload",
            data={
                "party": "auditor",
                "signature": signature,
                "certificate": json.dumps(certificate, separators=(",", ":"), sort_keys=True),
            },
        )
        redirected_to(response, rf"^/a/{name}/")
        doc = auditor.get(f"/a/{name}/plan.json").json()
        assert doc["frozen"] and doc["digest"] == digest, "the signatures did not freeze"

        # 4. Run on the session the agreement names.
        response = lab.post(
            "/runs/start", data={"agreement": name, "logs": LOGS, "session": session}
        )
        run_url = redirected_to(response, r"^/runs/[^/?]+$")
        print(f"\nrun: {URL}{run_url} ({LOGS} session {session}, {records} records)")

        # 5. Wait for the report, then read the outcome as a person would.
        deadline = time.monotonic() + TIMEOUT
        while True:
            page = lab.get(run_url).text
            states = re.findall(r'<li class="(waiting|running|done|failed) ', page)
            if "failed" in states or "interrupted, start a new one" in page:
                pytest.fail(f"run stopped: {text_of(page)[:3000]}")
            if len(states) == 6 and set(states) == {"done"}:
                break
            if time.monotonic() > deadline:
                pytest.fail(f"run not finished after {TIMEOUT:.0f}s: {states}")
            time.sleep(5)
        shown = text_of(page)
        assert "Report verification: passed" in shown, shown[:3000]
        assert re.search(r"\b(Not flagged|Flagged)\b", shown), shown[:3000]
        assert "Sent 1 session" in shown, shown[:3000]
        # The run names the version it ran: its digest, signed by both parties.
        assert f'title="{digest} · signed by both parties"' in page, shown[:3000]
        assert f"{name} · {digest[7:15]}" in shown, shown[:3000]
        print("outcome:", "Not flagged" if "Not flagged" in shown else "Flagged")
    finally:
        if run_url:
            print(f"\nrun: {URL}{run_url}")
        if created:
            response = auditor.post(f"/a/{name}/delete")
            assert refusal(response) is None, refusal(response)
            print(f"deleted agreement {name}")
        if lab is not auditor:
            lab.close()
        auditor.close()
