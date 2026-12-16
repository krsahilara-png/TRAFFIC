"""FastAPI application entry point for standalone Python backend execution."""

from __future__ import annotations

from dataclasses import asdict
from datetime import datetime, timezone

try:
    from fastapi import FastAPI, HTTPException
    from fastapi.middleware.cors import CORSMiddleware
    from pydantic import BaseModel
except ImportError:  # Allows pure-Python algorithm & unit test execution without pip install
    FastAPI = None  # type: ignore[assignment]

from app.algorithms.routing import compute_route
from app.algorithms.signal_control import compute_signal_plan
from app.computer_vision.detector import VehicleVisionPipeline
from app.core.config import settings
from app.traffic.bhopal_network import INTERSECTIONS, SEGMENTS

vision_pipeline = VehicleVisionPipeline(
    model_path=settings.cv_model_path,
    test_mode=settings.cv_test_mode,
)

if FastAPI is not None:
    app = FastAPI(title=settings.app_name, version="0.1.0")
    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(settings.cors_origins),
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    class RouteRequest(BaseModel):
        origin_id: str
        destination_id: str
        algorithm: str = "astar"
        closed_segment_ids: list[str] = []

    class SignalPlanRequest(BaseModel):
        mode: str = "adaptive"
        queue_active: int = 5
        queue_cross: int = 2
        downstream_occupancy_pct: float = 40.0
        spillback_guard: bool = True

    @app.get("/api/health")
    def health_check() -> dict[str, object]:
        return {
            "status": "ok",
            "service": "urbanflow-fastapi",
            "timestamp_iso": datetime.now(timezone.utc).isoformat(),
            "cv_pipeline": vision_pipeline.describe_status(),
        }

    @app.get("/api/network")
    def get_network() -> dict[str, object]:
        return {
            "city": "Bhopal, Madhya Pradesh, India",
            "data_source": "REAL_OSM_GEOMETRY",
            "intersections": [asdict(n) for n in INTERSECTIONS],
            "segments": [asdict(s) for s in SEGMENTS],
        }

    @app.post("/api/routes/compute")
    def api_compute_route(payload: RouteRequest) -> dict[str, object]:
        algo = "dijkstra" if payload.algorithm == "dijkstra" else "astar"
        result = compute_route(
            origin_id=payload.origin_id,
            destination_id=payload.destination_id,
            algorithm=algo,
            closed_segment_ids=set(payload.closed_segment_ids),
        )
        if not result.reachable:
            raise HTTPException(status_code=422, detail="Route unreachable with active closures.")
        return asdict(result)

    @app.post("/api/signals/plan")
    def api_signal_plan(payload: SignalPlanRequest) -> dict[str, object]:
        decision = compute_signal_plan(
            mode=payload.mode,  # type: ignore[arg-type]
            queue_active=payload.queue_active,
            queue_cross=payload.queue_cross,
            downstream_occupancy_pct=payload.downstream_occupancy_pct,
            spillback_guard=payload.spillback_guard,
        )
        return asdict(decision)
