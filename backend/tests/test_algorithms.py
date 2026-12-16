"""Unit tests verifying Bhopal graph connectivity, Dijkstra/A* routing, road closures, and signal algorithms."""

from __future__ import annotations

import os
import sys
import unittest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from app.algorithms.routing import compute_route, estimate_bpr_travel_time
from app.algorithms.signal_control import (
    ALL_RED_CLEARANCE_SECONDS,
    MAX_GREEN_SECONDS,
    MIN_GREEN_SECONDS,
    YELLOW_CLEARANCE_SECONDS,
    compute_signal_plan,
)
from app.traffic.bhopal_network import INTERSECTIONS, SEGMENTS, haversine_meters


class TestUrbanFlowBackend(unittest.TestCase):
    def test_bhopal_network_loaded_and_polyline_waypoints_present(self) -> None:
        self.assertEqual(len(INTERSECTIONS), 14)
        self.assertEqual(len(SEGMENTS), 20)
        for node in INTERSECTIONS:
            self.assertGreaterEqual(len(node.neighbor_ids), 1)
        seg_by_id = {s.id: s for s in SEGMENTS}
        vip = seg_by_id["seg-lalghati-vip"]
        self.assertEqual(len(vip.waypoints), 4)
        straight_line = round(
            haversine_meters(vip.waypoints[0][0], vip.waypoints[0][1], vip.waypoints[-1][0], vip.waypoints[-1][1])
        )
        self.assertGreaterEqual(vip.length_meters, straight_line)

    def test_astar_matches_dijkstra_distance(self) -> None:
        r_dijk = compute_route("aiims-bhopal", "lalghati", algorithm="dijkstra")
        r_astar = compute_route("aiims-bhopal", "lalghati", algorithm="astar")
        self.assertTrue(r_dijk.reachable)
        self.assertTrue(r_astar.reachable)
        self.assertEqual(r_dijk.total_distance_meters, r_astar.total_distance_meters)
        self.assertEqual(r_dijk.predicted_eta_seconds, r_astar.predicted_eta_seconds)

    def test_dynamic_rerouting_on_full_road_closure(self) -> None:
        normal = compute_route("board-office", "rani-kamlapati", algorithm="astar")
        closed = compute_route(
            "board-office",
            "rani-kamlapati",
            algorithm="astar",
            closed_segment_ids={"seg-board-mpnagar"},
        )
        self.assertTrue(normal.reachable)
        self.assertTrue(closed.reachable)
        self.assertNotIn("seg-board-mpnagar", closed.segment_ids)

    def test_partial_closure_increases_eta_while_remaining_reachable(self) -> None:
        base = compute_route("lalghati", "vip-retghat", algorithm="astar")
        partial = compute_route(
            "lalghati",
            "vip-retghat",
            algorithm="astar",
            partial_closed_segment_ids={"seg-lalghati-vip"},
        )
        self.assertTrue(base.reachable)
        self.assertTrue(partial.reachable)
        self.assertIn("seg-lalghati-vip", partial.segment_ids)
        self.assertIn("seg-lalghati-vip", partial.partial_closure_segments_used)
        self.assertGreater(partial.predicted_eta_seconds, base.predicted_eta_seconds)
        self.assertGreater(partial.congestion_delay_seconds, 0)

    def test_bpr_congestion_delay_positive_under_high_density(self) -> None:
        seg = SEGMENTS[0]
        _, low_delay = estimate_bpr_travel_time(seg, density_pcu_per_km=0.0)
        _, high_delay = estimate_bpr_travel_time(seg, density_pcu_per_km=28.0)
        self.assertEqual(low_delay, 0.0)
        self.assertGreater(high_delay, 10.0)

    def test_spillback_prevention_gates_to_pedestrian_safe_min_green(self) -> None:
        decision = compute_signal_plan(
            mode="adaptive",
            queue_active=12,
            queue_cross=2,
            downstream_occupancy_pct=88.0,
            spillback_guard=True,
        )
        self.assertTrue(decision.spillback_gated)
        self.assertEqual(decision.green_seconds, MIN_GREEN_SECONDS)
        self.assertEqual(decision.yellow_seconds, YELLOW_CLEARANCE_SECONDS)
        self.assertEqual(decision.all_red_seconds, ALL_RED_CLEARANCE_SECONDS)

    def test_manual_and_adaptive_respect_15s_to_55s_bounds(self) -> None:
        low_manual = compute_signal_plan("manual", 0, 0, 0.0, fixed_green_seconds=5)
        high_manual = compute_signal_plan("manual", 0, 0, 0.0, fixed_green_seconds=120)
        high_adaptive = compute_signal_plan("adaptive", 90, 0, 10.0)
        self.assertEqual(low_manual.green_seconds, MIN_GREEN_SECONDS)
        self.assertEqual(high_manual.green_seconds, MAX_GREEN_SECONDS)
        self.assertLessEqual(high_adaptive.green_seconds, MAX_GREEN_SECONDS)
        self.assertGreaterEqual(high_adaptive.green_seconds, MIN_GREEN_SECONDS)


if __name__ == "__main__":
    unittest.main()
