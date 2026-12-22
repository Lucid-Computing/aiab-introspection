"""Verified TLS transport pinned to a reviewed release before sending any body."""

from __future__ import annotations

import re

from tinfoil import AsyncEnclaveHTTPClient, EitherPin, RepoPin
from tinfoil.verifier import VerifiedFacts

from aiab.audit.protocol import AuditError, decode


class PinnedConnection:
    """Attested TLS to one host. ``release_digest`` pins the exact measured release; None
    accepts any release of the repository that Tinfoil currently witnesses, as verified by
    the SDK through Sigstore."""

    def __init__(self, host: str, repo: str, release_digest: str | None):
        self.host, self.repo, self.release_digest = host, repo, release_digest
        self.trust = RepoPin(repo)
        self.secure = None
        self.client = None
        self.key = None
        self.release: str | None = None  # the attested release digest, once verified
        self.failed = False

    async def start(self):
        try:
            self.secure = await AsyncEnclaveHTTPClient.create(
                self.host, self.trust, verification_check=self.approve
            )
            self.client = self.secure.http_client
            self.check()
        except Exception:
            self.failed = True
            await self.close()
            raise AuditError("model_unavailable", 503) from None

    def approve(self, facts: VerifiedFacts):
        """Our own rule on top of the SDK's, for every verification, before its key is used.

        The SDK attests again by itself, and sends the request again, when the host's TLS key
        changes or the attestation expires. A changed key is refused here, so nothing is sent
        to it: a new key needs a new connection."""
        try:
            release = self.release_of(facts)
            key = facts.tls_public_key_fp
            if (
                self.failed
                or not re.fullmatch(r"[0-9a-f]{64}", release)
                or (self.release_digest is not None and "sha256:" + release != self.release_digest)
                or not key
                or (self.key is not None and key != self.key)
            ):
                raise ValueError("release or key not approved")
        except Exception:
            self.failed = True
            raise
        self.key, self.release = key, "sha256:" + release

    def release_of(self, facts: VerifiedFacts) -> str:
        """The digest of the release that ``facts`` prove, if it is one of our repository."""
        if facts.config is not None or facts.config_repo != self.repo:
            raise ValueError("not a release of the pinned repository")
        return facts.code_digest

    def check(self):
        """Refuse to go on unless the connection is bound to an approved, unexpired attestation."""
        try:
            report = self.secure.current_verification()
            if self.failed or report is None or self.secure.enclave != self.host:
                raise ValueError
            self.approve(report.verified_facts)
        except Exception:
            self.failed = True
            raise AuditError("model_unavailable", 503) from None

    async def request(
        self,
        method: str,
        path: str,
        body: bytes | None = None,
        token: str | None = None,
        timeout: float = 120,
    ):
        self.check()
        if not path.startswith("/") or ".." in path or "?" in path or "#" in path:
            raise AuditError("invalid_path")
        try:
            headers = {"content-type": "application/json"}
            if token:
                headers["authorization"] = "Bearer " + token
            self.client.cookies.clear()
            async with self.client.stream(
                method,
                "https://" + self.host + path,
                content=body,
                headers=headers,
                timeout=timeout,
                follow_redirects=False,
            ) as response:
                if 300 <= response.status_code < 400:
                    raise AuditError("model_unavailable", 503)
                self.check_response(response)
                result = bytearray()
                async for chunk in response.aiter_bytes():
                    result.extend(chunk)
                    if len(result) > 2_097_152:
                        raise AuditError("model_unavailable", 503)
                self.check()
                return response.status_code, decode(bytes(result))
        except Exception:
            self.failed = True
            raise AuditError("model_unavailable", 503) from None

    def check_response(self, response):
        """Further checks on a response's headers before its body is read."""

    async def close(self):
        if self.secure is not None:
            await self.secure.close()


ROUTER_REPO = "tinfoilsh/confidential-model-router"
ENCLAVE_HEADER = "tinfoil-enclave"


class RoutedConnection(PinnedConnection):
    """Attested TLS to Tinfoil's model router, which forwards each request to an enclave
    serving the named model and verifies that enclave itself.

    The router's code is a currently witnessed release of its repository (Sigstore-verified
    by the SDK); the router publishes releases every few days, so no single digest is pinned.
    Tinfoil is moving releases from GitHub to its config registry, so a release of the
    registry project of the same name is accepted too, as the SDK's own router client does. The box
    cannot attest the model enclave behind it: it checks that the router names, for every
    answer, an enclave of the expected model, and records which enclaves served it.
    """

    def __init__(self, host: str, model_id: str):
        super().__init__(host, ROUTER_REPO, None)
        self.trust = EitherPin(repo=ROUTER_REPO, project=ROUTER_REPO)
        self.enclave = re.compile(
            re.escape(model_id) + r"-[a-z0-9-]+\.tinfoil\.containers\.tinfoil\.dev"
        )
        self.served: set[str] = set()

    def release_of(self, facts: VerifiedFacts) -> str:
        # A registry release is named by its config; config_repo is then Tinfoil's VM image.
        if facts.config is not None:
            if not facts.config.name.startswith(f"/{self.repo}/"):
                raise ValueError("not a release of the router's project")
            return facts.config.digest
        return super().release_of(facts)

    def check_response(self, response):
        enclave = response.headers.get(ENCLAVE_HEADER, "")
        if response.status_code == 200 and not self.enclave.fullmatch(enclave):
            raise AuditError("model_unavailable", 503)
        if enclave and self.enclave.fullmatch(enclave):
            self.served.add(enclave)
