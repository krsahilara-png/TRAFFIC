"""Shared UrbanFlow domain schemas (Python dataclasses + optional Pydantic compatibility)."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal

DataSourceTag = Literal[
    "REAL_OSM_GEOMETRY",
    "SIMULATED",
    "PREDICTED",
    "SAMPLE_TEST_MODE",
    "PERSISTED_DB",
    "UNCONFIGURED_FEED",
]

ControlMode = Literal["fixed", "adaptive", "coordinated", "manual", "drl_experimental"]


@dataclass
class IntersectionNode:
    id: str
    name: str
    area: str
    lat: float
    lng: float
    corridor: str
    approaches: list[str]
    neighbor_ids: list[str] = field(default_factory=list)


@dataclass
class RoadSegment:
    id: str
    name: str
    from_id: str
    to_id: str
    length_meters: int
    speed_limit_kmh: int
    lanes: int
    road_class: str
    axis: Literal["NS", "EW"]
    bidirectional: bool = True
    waypoints: list[tuple[float, float]] = field(default_factory=list)


@dataclass
class RoutePrediction:
    algorithm: Literal["dijkstra", "astar"]
    origin_id: str
    destination_id: str
    node_ids: list[str]
    segment_ids: list[str]
    total_distance_meters: int
    free_flow_seconds: int
    congestion_delay_seconds: int
    signal_delay_seconds: int
    predicted_eta_seconds: int
    reachable: bool
    partial_closure_segments_used: list[str] = field(default_factory=list)
    data_source: DataSourceTag = "PREDICTED"
