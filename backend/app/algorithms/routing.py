"""Dijkstra and A* shortest travel-time routing with BPR congestion & predictive ETA."""

from __future__ import annotations

import heapq
from typing import Literal

from app.schemas.traffic import RoadSegment, RoutePrediction
from app.traffic.bhopal_network import INTERSECTION_MAP, SEGMENTS, haversine_meters


def estimate_bpr_travel_time(
    segment: RoadSegment,
    density_pcu_per_km: float = 0.0,
    partial_closure: bool = False,
) -> tuple[float, float]:
    factor = 0.5 if partial_closure else 1.0
    effective_lanes = max(0.5, segment.lanes * factor)
    effective_speed_kmh = max(12.0, segment.speed_limit_kmh * factor)

    base_free_flow_ms = (segment.speed_limit_kmh * 1000.0) / 3600.0
    effective_free_flow_ms = (effective_speed_kmh * 1000.0) / 3600.0
    base_free_flow_sec = segment.length_meters / max(base_free_flow_ms, 1.0)
    effective_free_flow_sec = segment.length_meters / max(effective_free_flow_ms, 1.0)
    partial_delay = max(0.0, effective_free_flow_sec - base_free_flow_sec)

    capacity_density = max(0.5, effective_lanes * 6.0)
    vc = min(2.5, density_pcu_per_km / capacity_density)
    bpr_delay = effective_free_flow_sec * (0.45 * (vc ** 2.6))
    return base_free_flow_sec, partial_delay + bpr_delay


def compute_route(
    origin_id: str,
    destination_id: str,
    algorithm: Literal["dijkstra", "astar"] = "astar",
    closed_segment_ids: set[str] | None = None,
    partial_closed_segment_ids: set[str] | None = None,
    segment_densities: dict[str, float] | None = None,
) -> RoutePrediction:
    closed = closed_segment_ids or set()
    partial_closed = partial_closed_segment_ids or set()
    densities = segment_densities or {}

    if origin_id not in INTERSECTION_MAP or destination_id not in INTERSECTION_MAP:
        return RoutePrediction(algorithm, origin_id, destination_id, [], [], 0, 0, 0, 0, 0, False)

    if origin_id == destination_id:
        return RoutePrediction(algorithm, origin_id, destination_id, [origin_id], [], 0, 0, 0, 0, 0, True)

    adj: dict[str, list[tuple[str, RoadSegment]]] = {nid: [] for nid in INTERSECTION_MAP}
    for seg in SEGMENTS:
        if seg.id in closed:
            continue
        adj[seg.from_id].append((seg.to_id, seg))
        if seg.bidirectional:
            adj[seg.to_id].append((seg.from_id, seg))

    dest = INTERSECTION_MAP[destination_id]
    max_speed_ms = (65.0 * 1000.0) / 3600.0

    def heuristic(node_id: str) -> float:
        if algorithm == "dijkstra":
            return 0.0
        node = INTERSECTION_MAP[node_id]
        return haversine_meters(node.lat, node.lng, dest.lat, dest.lng) / max_speed_ms

    g_score: dict[str, float] = {origin_id: 0.0}
    prev: dict[str, tuple[str, RoadSegment]] = {}
    heap: list[tuple[float, str]] = [(heuristic(origin_id), origin_id)]
    visited: set[str] = set()

    while heap:
        _, current = heapq.heappop(heap)
        if current in visited:
            continue
        visited.add(current)
        if current == destination_id:
            break

        for nxt, seg in adj[current]:
            if nxt in visited:
                continue
            ff, delay = estimate_bpr_travel_time(
                seg,
                densities.get(seg.id, 0.0),
                partial_closure=(seg.id in partial_closed),
            )
            tentative_g = g_score[current] + ff + delay + 8.0
            if tentative_g < g_score.get(nxt, float("inf")):
                g_score[nxt] = tentative_g
                prev[nxt] = (current, seg)
                heapq.heappush(heap, (tentative_g + heuristic(nxt), nxt))

    if destination_id not in prev:
        return RoutePrediction(algorithm, origin_id, destination_id, [], [], 0, 0, 0, 0, 0, False)

    node_ids: list[str] = []
    segment_ids: list[str] = []
    partial_used: list[str] = []
    total_dist = 0
    total_ff = 0.0
    total_delay = 0.0
    total_sig = 0

    cur = destination_id
    while cur != origin_id:
        node_ids.append(cur)
        parent, seg = prev[cur]
        segment_ids.append(seg.id)
        is_partial = seg.id in partial_closed
        if is_partial:
            partial_used.append(seg.id)
        total_dist += seg.length_meters
        ff, delay = estimate_bpr_travel_time(seg, densities.get(seg.id, 0.0), partial_closure=is_partial)
        total_ff += ff
        total_delay += delay
        total_sig += 8
        cur = parent
    node_ids.append(origin_id)
    node_ids.reverse()
    segment_ids.reverse()
    partial_used.reverse()

    return RoutePrediction(
        algorithm=algorithm,
        origin_id=origin_id,
        destination_id=destination_id,
        node_ids=node_ids,
        segment_ids=segment_ids,
        total_distance_meters=total_dist,
        free_flow_seconds=round(total_ff),
        congestion_delay_seconds=round(total_delay),
        signal_delay_seconds=total_sig,
        predicted_eta_seconds=round(total_ff + total_delay + total_sig),
        reachable=True,
        partial_closure_segments_used=partial_used,
    )
