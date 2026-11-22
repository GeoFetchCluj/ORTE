"""Server-side JWT RBAC for the Zone 1 Internal API (`viewer` / `analyst` / `admin`).

Station Owner: P3 (P3_Radu) — RBAC edge cases to be audited with Claude Opus 5.5.

- `401` when the bearer token is missing, malformed, expired, badly signed, or carries
  an unknown role (`WWW-Authenticate: Bearer`).
- `403` when the token is valid but the role is not allowed on the route.
- Every decision is written to the structured audit log (`backend.internal_api.audit`).

Tokens are HS256 JWTs signed with `INTERNAL_JWT_SECRET`, verified with the standard
library (pinned algorithm, mandatory `exp`, constant-time signature comparison) so no
extra dependency is needed. While `OFFLINE_DEMO_MODE=true`, the fixed demo bearer
tokens in `DEMO_TOKENS` are also accepted for offline Demo Day and CI.

Mint a local-dev token (requires `INTERNAL_JWT_SECRET` in `.env`):
    uv run python -m backend.internal_api.auth --role analyst --sub p4-dev
"""

from __future__ import annotations

import argparse
import base64
import binascii
import hashlib
import hmac
import json
import math
import re
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Literal, NoReturn, get_args

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from backend.internal_api.audit import audit_event
from backend.internal_api.settings import InternalApiSettings, get_settings
from contracts.schemas import UserRole

JWT_ALGORITHM = "HS256"
JWT_LEEWAY_SEC = 30
MAX_TOKEN_LENGTH = 4096
VALID_ROLES: frozenset[str] = frozenset(get_args(UserRole))

DEMO_TOKENS: dict[str, UserRole] = {
    "viewer-demo-token": "viewer",
    "analyst-demo-token": "analyst",
    "admin-demo-token": "admin",
}

VIEWER_OR_ABOVE: tuple[UserRole, ...] = ("viewer", "analyst", "admin")
ANALYST_OR_ABOVE: tuple[UserRole, ...] = ("analyst", "admin")

AuthMethod = Literal["jwt", "demo_token"]

_B64URL_SEGMENT = re.compile(r"[A-Za-z0-9_-]+")
_bearer_scheme = HTTPBearer(
    auto_error=False,
    scheme_name="StaffBearerJWT",
    description="Server-side RBAC JWT carrying role (viewer | analyst | admin)",
)


@dataclass(frozen=True, slots=True)
class Principal:
    """Authenticated Zone 1 staff identity."""

    subject: str
    role: UserRole
    auth_method: AuthMethod


class TokenError(Exception):
    """Bearer token failed verification. `reason` goes to the audit log, never to clients."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


# ------------------------------------------------------------------------------
# HS256 JWT encode / verify (standard library only)
# ------------------------------------------------------------------------------


def _b64url_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64url_decode(segment: str) -> bytes:
    if not _B64URL_SEGMENT.fullmatch(segment):
        raise TokenError("malformed")
    try:
        return base64.urlsafe_b64decode(segment + "=" * (-len(segment) % 4))
    except (binascii.Error, ValueError) as exc:
        raise TokenError("malformed") from exc


def _reject_json_constant(name: str) -> NoReturn:
    raise ValueError(f"non-finite JSON constant {name!r} not allowed in JWT")


def _decode_json_segment(segment: str) -> dict[str, object]:
    try:
        decoded = json.loads(_b64url_decode(segment), parse_constant=_reject_json_constant)
    except ValueError as exc:  # JSONDecodeError and UnicodeDecodeError are ValueErrors
        raise TokenError("malformed") from exc
    if not isinstance(decoded, dict):
        raise TokenError("malformed")
    return decoded


def _sign(signing_input: str, secret: str) -> bytes:
    return hmac.new(secret.encode("utf-8"), signing_input.encode("ascii"), hashlib.sha256).digest()


def _numeric_claim(payload: dict[str, object], name: str, *, required: bool) -> float | None:
    value = payload.get(name)
    if value is None:
        if required:
            raise TokenError(f"missing_{name}")
        return None
    if isinstance(value, bool) or not isinstance(value, int | float) or not math.isfinite(value):
        raise TokenError(f"invalid_{name}")
    return float(value)


def issue_hs256_token(
    *,
    subject: str,
    role: UserRole,
    secret: str,
    ttl_sec: int = 3600,
    now: float | None = None,
) -> str:
    """Mint an HS256 staff JWT (local development & tests)."""
    if not subject.strip():
        raise ValueError("subject must be non-empty")
    if role not in VALID_ROLES:
        raise ValueError(f"role must be one of {sorted(VALID_ROLES)}")
    if not secret:
        raise ValueError("secret must be non-empty")
    if ttl_sec <= 0:
        raise ValueError("ttl_sec must be positive")

    issued_at = int(time.time() if now is None else now)
    header = {"alg": JWT_ALGORITHM, "typ": "JWT"}
    payload = {"sub": subject, "role": role, "iat": issued_at, "exp": issued_at + ttl_sec}
    signing_input = ".".join(
        _b64url_encode(json.dumps(part, separators=(",", ":")).encode("utf-8"))
        for part in (header, payload)
    )
    return f"{signing_input}.{_b64url_encode(_sign(signing_input, secret))}"


def verify_hs256_token(
    token: str,
    *,
    secret: str,
    now: float | None = None,
    leeway_sec: int = JWT_LEEWAY_SEC,
) -> Principal:
    """Verify an HS256 staff JWT and return its principal, or raise `TokenError`."""
    if not secret:
        raise TokenError("jwt_secret_not_configured")
    if len(token) > MAX_TOKEN_LENGTH:
        raise TokenError("malformed")
    parts = token.split(".")
    if len(parts) != 3:
        raise TokenError("malformed")
    header_b64, payload_b64, signature_b64 = parts

    header = _decode_json_segment(header_b64)
    if header.get("alg") != JWT_ALGORITHM:
        raise TokenError("alg_not_allowed")

    expected_signature = _sign(f"{header_b64}.{payload_b64}", secret)
    if not hmac.compare_digest(expected_signature, _b64url_decode(signature_b64)):
        raise TokenError("bad_signature")

    payload = _decode_json_segment(payload_b64)
    current = time.time() if now is None else now

    expires_at = _numeric_claim(payload, "exp", required=True)
    if expires_at is not None and current > expires_at + leeway_sec:
        raise TokenError("expired")
    not_before = _numeric_claim(payload, "nbf", required=False)
    if not_before is not None and current + leeway_sec < not_before:
        raise TokenError("not_yet_valid")

    subject = payload.get("sub")
    if not isinstance(subject, str) or not subject.strip():
        raise TokenError("missing_sub")
    role = payload.get("role")
    if not isinstance(role, str) or role not in VALID_ROLES:
        raise TokenError("invalid_role")

    return Principal(subject=subject, role=role, auth_method="jwt")  # type: ignore[arg-type]


# ------------------------------------------------------------------------------
# FastAPI dependencies
# ------------------------------------------------------------------------------


def _deny_unauthenticated(request: Request, reason: str) -> NoReturn:
    audit_event(
        "auth.authenticate",
        outcome="DENY",
        request=request,
        status_code=status.HTTP_401_UNAUTHORIZED,
        reason=reason,
    )
    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Missing or invalid authentication token",
        headers={"WWW-Authenticate": "Bearer"},
    )


async def authenticate(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer_scheme),
    settings: InternalApiSettings = Depends(get_settings),
) -> Principal:
    """Resolve the bearer token into a `Principal` or reject with 401."""
    if credentials is None or not credentials.credentials:
        _deny_unauthenticated(request, "missing_bearer_token")
    token = credentials.credentials

    demo_role = DEMO_TOKENS.get(token)
    if demo_role is not None:
        if not settings.offline_demo_mode:
            _deny_unauthenticated(request, "demo_tokens_disabled")
        return Principal(subject=f"demo-{demo_role}", role=demo_role, auth_method="demo_token")

    try:
        return verify_hs256_token(token, secret=settings.internal_jwt_secret or "")
    except TokenError as exc:
        _deny_unauthenticated(request, exc.reason)


def require_role(*allowed_roles: UserRole) -> Callable[..., Awaitable[Principal]]:
    """Build a route dependency that allows only `allowed_roles` (401 / 403 otherwise)."""
    if not allowed_roles or any(role not in VALID_ROLES for role in allowed_roles):
        raise ValueError(f"allowed_roles must be a non-empty subset of {sorted(VALID_ROLES)}")
    allowed = frozenset(allowed_roles)
    required = sorted(allowed)

    async def _role_guard(
        request: Request,
        principal: Principal = Depends(authenticate),
    ) -> Principal:
        identity = {
            "subject": principal.subject,
            "role": principal.role,
            "auth_method": principal.auth_method,
        }
        if principal.role not in allowed:
            audit_event(
                "authz.require_role",
                outcome="DENY",
                request=request,
                status_code=status.HTTP_403_FORBIDDEN,
                reason="insufficient_role",
                required_roles=required,
                **identity,
            )
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Insufficient role: requires one of {required}",
            )
        audit_event(
            "authz.require_role",
            outcome="ALLOW",
            request=request,
            required_roles=required,
            **identity,
        )
        return principal

    return _role_guard


# ------------------------------------------------------------------------------
# Local-dev token minting CLI
# ------------------------------------------------------------------------------


def _main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Mint a local-dev HS256 staff JWT for the Zone 1 Internal API."
    )
    parser.add_argument("--role", required=True, choices=sorted(VALID_ROLES))
    parser.add_argument("--sub", required=True, help="Staff subject identifier, e.g. p4-dev")
    parser.add_argument("--ttl-sec", type=int, default=3600)
    args = parser.parse_args(argv)

    secret = get_settings().internal_jwt_secret
    if not secret:
        parser.error("INTERNAL_JWT_SECRET is not set (configure it in your local .env)")
    print(issue_hs256_token(subject=args.sub, role=args.role, secret=secret, ttl_sec=args.ttl_sec))
    return 0


if __name__ == "__main__":
    raise SystemExit(_main())
