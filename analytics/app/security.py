"""Express-only access (ARC-08): every data endpoint needs the shared service token.

The Render web service is publicly reachable, so the token is checked on every request with
a constant-time comparison. A missing or wrong token gets 401 with no detail; the token is
never logged or echoed.
"""

from __future__ import annotations

import hmac

from fastapi import Header, HTTPException, Request

TOKEN_HEADER = "X-Analytics-Token"


def require_service_token(
    request: Request,
    x_analytics_token: str | None = Header(default=None, alias=TOKEN_HEADER),
) -> None:
    expected: str = request.app.state.settings.service_token
    supplied = x_analytics_token or ""
    if not hmac.compare_digest(supplied.encode("utf-8"), expected.encode("utf-8")):
        raise HTTPException(status_code=401, detail="unauthorised")
