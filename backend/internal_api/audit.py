"""Structured JSON audit log for Zone 1 authentication, authorization & simulation runs.

Station Owner: P3 (P3_Radu)

Every record is one JSON line on the `orte.internal_api.audit` logger. Bearer tokens,
request bodies and query strings are NEVER logged — only the request path, the
authenticated staff subject/role, and a machine-readable decision reason.
"""

from __future__ import annotations

import json
import logging
from datetime import UTC, datetime
from typing import Literal

from fastapi import Request

AUDIT_LOGGER_NAME = "orte.internal_api.audit"
AuditOutcome = Literal["ALLOW", "DENY"]

audit_logger = logging.getLogger(AUDIT_LOGGER_NAME)
if not audit_logger.handlers:
    _handler = logging.StreamHandler()
    _handler.setFormatter(logging.Formatter("%(message)s"))
    audit_logger.addHandler(_handler)
audit_logger.setLevel(logging.INFO)
audit_logger.propagate = False


def audit_event(
    event: str,
    *,
    outcome: AuditOutcome,
    request: Request,
    status_code: int | None = None,
    subject: str | None = None,
    role: str | None = None,
    auth_method: str | None = None,
    reason: str | None = None,
    **details: object,
) -> None:
    """Emit a single structured audit record."""
    record: dict[str, object] = {
        "ts_utc": datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
        "zone": "ZONE_1_INTERNAL_STAFF",
        "event": event,
        "outcome": outcome,
        "status_code": status_code,
        "method": request.method,
        "path": request.url.path,
        "subject": subject,
        "role": role,
        "auth_method": auth_method,
        "reason": reason,
    }
    if details:
        record["details"] = details
    audit_logger.info(json.dumps(record, ensure_ascii=False, default=str))
