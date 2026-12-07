"""EventOS analytics service (FastAPI): attendance forecasting for the Express backend.

Express is the only client (ARC-08): every data endpoint needs X-Analytics-Token. Express has
already checked that the organiser owns the event and chose the training events (their own
completed events with the same real/synthetic flag); this service re-checks what it can see
and reads only aggregate, non-personal data through the read-only role (DB-13).

Run: uvicorn app.main:create_app --factory   (the service refuses to start without a valid
ANALYTICS_SERVICE_TOKEN and ANALYTICS_DATABASE_URL).
"""

from __future__ import annotations

import logging
from typing import Annotated
from uuid import UUID

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, model_validator
from starlette.exceptions import HTTPException as StarletteHTTPException

from app import model
from app.config import Settings, load_settings
from app.db import DatabaseUnavailable, PostgresSource, SnapshotSource
from app.security import require_service_token

MAX_TRAINING_EVENTS = 200
log = logging.getLogger("eventos.analytics")


class ForecastRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    eventId: UUID
    trainingEventIds: Annotated[list[UUID], Field(max_length=MAX_TRAINING_EVENTS)]

    @model_validator(mode="after")
    def distinct_ids(self) -> ForecastRequest:
        if len(set(self.trainingEventIds)) != len(self.trainingEventIds):
            raise ValueError("trainingEventIds must not repeat")
        if self.eventId in self.trainingEventIds:
            raise ValueError("the event cannot be in its own training events")
        return self


def _error(status: int, code: str) -> HTTPException:
    return HTTPException(status_code=status, detail=code)


def create_app(settings: Settings | None = None, source: SnapshotSource | None = None) -> FastAPI:
    settings = settings or load_settings()
    app = FastAPI(title="EventOS Analytics", version="0.2.0", docs_url=None, redoc_url=None)
    app.state.settings = settings
    app.state.source = source or PostgresSource(settings.database_url)

    @app.exception_handler(StarletteHTTPException)
    async def http_error(_: Request, exc: StarletteHTTPException) -> JSONResponse:
        code = exc.detail if isinstance(exc, HTTPException) else "not_found"
        if exc.status_code == 405:
            code = "method_not_allowed"
        return JSONResponse({"error": code}, status_code=exc.status_code)

    @app.exception_handler(RequestValidationError)
    async def validation_error(_: Request, exc: RequestValidationError) -> JSONResponse:
        # Locations and error types only: submitted values are never echoed back.
        issues = [{"loc": list(e["loc"]), "type": e["type"]} for e in exc.errors()]
        return JSONResponse({"error": "validation_failed", "issues": issues}, status_code=422)

    @app.get("/health")
    def health() -> dict[str, str]:
        """Liveness only; returns no data and needs no token."""
        return {"status": "ok", "service": "eventos-analytics"}

    @app.post("/v1/forecasts", dependencies=[Depends(require_service_token)])
    def create_forecast(body: ForecastRequest, request: Request) -> dict:
        source: SnapshotSource = request.app.state.source
        try:
            snapshots = source.snapshots([body.eventId, *body.trainingEventIds])
        except DatabaseUnavailable as error:
            log.warning("Forecast failed: database unavailable (%s).", error)
            raise _error(503, "database_unavailable") from None

        target = snapshots.get(str(body.eventId))
        if target is None:
            raise _error(404, "event_not_found")
        # Forecasts only before the freeze point (U5): Published, not started, no check-ins.
        if target["status"] != "published" or not target["before_start"] or target["check_ins"]:
            raise _error(409, "event_not_forecastable")

        history = [snapshots.get(str(event_id)) for event_id in body.trainingEventIds]
        for row in history:
            if (
                row is None
                or row["status"] != "completed"
                or row["is_synthetic"] != target["is_synthetic"]
                or row["starts_at"] >= target["starts_at"]
            ):
                raise _error(422, "invalid_training_events")

        return {"eventId": str(body.eventId), **model.forecast(target, history)}

    return app
