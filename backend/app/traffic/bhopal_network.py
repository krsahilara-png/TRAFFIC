"""Bhopal, Madhya Pradesh geographical road graph derived from OpenStreetMap coordinates."""

from __future__ import annotations

import math
from app.schemas.traffic import IntersectionNode, RoadSegment


def haversine_meters(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    earth_radius = 6_371_000.0
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    d_phi = math.radians(lat2 - lat1)
    d_lam = math.radians(lng2 - lng1)
    a = (
        math.sin(d_phi / 2.0) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(d_lam / 2.0) ** 2
    )
    return 2.0 * earth_radius * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))


INTERSECTIONS: list[IntersectionNode] = [
    IntersectionNode("roshanpura", "Roshanpura Square", "New Market / Malviya Nagar", 23.2377, 77.4017, "Central Arterial", ["N", "S", "E", "W"]),
    IntersectionNode("polytechnic", "Polytechnic Square", "Shyamla Hills / TT Nagar", 23.2435, 77.3924, "VIP Road Feeder", ["N", "S", "E", "W"]),
    IntersectionNode("vip-retghat", "VIP Road / Retghat", "Upper Lake / Kamla Park", 23.2598, 77.3911, "VIP Road Waterfront", ["N", "S", "E", "W"]),
    IntersectionNode("lalghati", "Lalghati Square", "Airport Road / Kohefiza", 23.2712, 77.3672, "Western Gateway", ["N", "E", "W"]),
    IntersectionNode("nadra-bus", "Nadra Bus Stand", "Hamidia Road / Old Bhopal", 23.2654, 77.4098, "Hamidia Road", ["N", "S", "E", "W"]),
    IntersectionNode("bhopal-jn", "Bhopal Junction Square", "Station Road / Bajaria", 23.2682, 77.4167, "Railway Arterial", ["N", "S", "E", "W"]),
    IntersectionNode("board-office", "Board Office Square", "Arera Hills / MP Nagar", 23.2336, 77.4304, "Hoshangabad / Link Corridor", ["N", "S", "E", "W"]),
    IntersectionNode("mp-nagar", "MP Nagar Zone-II (Jyoti)", "Maharana Pratap Nagar", 23.2286, 77.4368, "Hoshangabad Road", ["N", "S", "E", "W"]),
    IntersectionNode("isbt", "ISBT Bhopal / Habibganj Naka", "Govindpura / Chetak Bridge", 23.2348, 77.4465, "Chetak / BHEL Corridor", ["N", "S", "E", "W"]),
    IntersectionNode("rani-kamlapati", "Rani Kamlapati Station", "Habibganj / Metro Hub", 23.2211, 77.4384, "Hoshangabad Road", ["N", "S", "E", "W"]),
    IntersectionNode("arera-10no", "10 No. Market Square", "Arera Colony", 23.2134, 77.4272, "Arera Colony Arterial", ["N", "S", "E", "W"]),
    IntersectionNode("kolar-chunabhatti", "Chunabhatti / Kolar Road", "Kolar Road / Shahpura", 23.1965, 77.4165, "Kolar Road Corridor", ["N", "S", "E", "W"]),
    IntersectionNode("aiims-bhopal", "AIIMS Bhopal Gate", "Saket Nagar / Bagh Swaniya", 23.2067, 77.4601, "Medical & East Corridor", ["N", "S", "W"]),
    IntersectionNode("bhel-govindpura", "BHEL / Govindpura Square", "Govindpura Industrial Area", 23.2481, 77.4596, "Raisen / BHEL Road", ["N", "S", "E", "W"]),
]

INTERSECTION_MAP: dict[str, IntersectionNode] = {n.id: n for n in INTERSECTIONS}


def polyline_length_meters(waypoints: list[tuple[float, float]]) -> int:
    total = 0.0
    for idx in range(len(waypoints) - 1):
        lat1, lng1 = waypoints[idx]
        lat2, lng2 = waypoints[idx + 1]
        total += haversine_meters(lat1, lng1, lat2, lng2)
    return round(total)


def _seg(
    seg_id: str,
    name: str,
    u: str,
    v: str,
    speed: int,
    lanes: int,
    cls: str,
    mid_points: list[tuple[float, float]] | None = None,
) -> RoadSegment:
    nu, nv = INTERSECTION_MAP[u], INTERSECTION_MAP[v]
    waypoints: list[tuple[float, float]] = [(nu.lat, nu.lng), *(mid_points or []), (nv.lat, nv.lng)]
    dist = polyline_length_meters(waypoints)
    axis = "NS" if abs(nv.lat - nu.lat) >= abs(nv.lng - nu.lng) else "EW"
    return RoadSegment(seg_id, name, u, v, dist, speed, lanes, cls, axis, True, waypoints)


SEGMENTS: list[RoadSegment] = [
    _seg("seg-lalghati-vip", "VIP Road (West)", "lalghati", "vip-retghat", 60, 4, "arterial", [
        (23.2665, 77.3782),
        (23.2624, 77.3849),
    ]),
    _seg("seg-vip-polytechnic", "Kamla Park / Shyamla Rd", "vip-retghat", "polytechnic", 45, 3, "primary", [
        (23.2512, 77.3921),
    ]),
    _seg("seg-vip-nadra", "Hamidia Rd (West)", "vip-retghat", "nadra-bus", 40, 3, "primary", [
        (23.2627, 77.4005),
    ]),
    _seg("seg-nadra-bhopaljn", "Station Approach Rd", "nadra-bus", "bhopal-jn", 35, 3, "primary"),
    _seg("seg-polytechnic-roshanpura", "TT Nagar / New Market Marg", "polytechnic", "roshanpura", 45, 3, "arterial", [
        (23.2405, 77.3975),
    ]),
    _seg("seg-roshanpura-board", "Link Road 1 / Jail Road", "roshanpura", "board-office", 50, 4, "arterial", [
        (23.2361, 77.4162),
    ]),
    _seg("seg-roshanpura-arera", "Main Road 1 / Tulsi Nagar - 10 No. Rd", "roshanpura", "arera-10no", 50, 3, "primary", [
        (23.2255, 77.4128),
    ]),
    _seg("seg-roshanpura-kolar", "Main Road 1 / Kolar Road (Chunabhatti)", "roshanpura", "kolar-chunabhatti", 55, 3, "arterial", [
        (23.2194, 77.4021),
        (23.2072, 77.4092),
    ]),
    _seg("seg-nadra-board", "Subhash Nagar / Pul Bogda Rd", "nadra-bus", "board-office", 45, 3, "arterial", [
        (23.2512, 77.4201),
    ]),
    _seg("seg-bhopaljn-bhel", "Raisen Road / BHEL Link", "bhopal-jn", "bhel-govindpura", 50, 3, "arterial", [
        (23.2602, 77.4384),
    ]),
    _seg("seg-board-mpnagar", "Hoshangabad Rd (Board Office - MP Nagar)", "board-office", "mp-nagar", 50, 4, "arterial"),
    _seg("seg-board-isbt", "Chetak Bridge / ISBT Marg", "board-office", "isbt", 55, 4, "arterial", [
        (23.2352, 77.4388),
    ]),
    _seg("seg-mpnagar-isbt", "Zone-II Connector", "mp-nagar", "isbt", 40, 2, "connector"),
    _seg("seg-mpnagar-rkmp", "Hoshangabad Rd (MP Nagar - RKMP)", "mp-nagar", "rani-kamlapati", 55, 4, "arterial"),
    _seg("seg-rkmp-arera", "Habibganj - 10 No. Market Rd", "rani-kamlapati", "arera-10no", 45, 3, "primary"),
    _seg("seg-arera-kolar", "Shahpura - Chunabhatti Rd", "arera-10no", "kolar-chunabhatti", 50, 3, "primary", [
        (23.2044, 77.4221),
    ]),
    _seg("seg-rkmp-aiims", "Habibganj ROB / Saket Nagar - AIIMS Rd", "rani-kamlapati", "aiims-bhopal", 55, 4, "arterial", [
        (23.2145, 77.4495),
    ]),
    _seg("seg-isbt-bhel", "Govindpura Industrial Rd", "isbt", "bhel-govindpura", 50, 3, "primary", [
        (23.2414, 77.4535),
    ]),
    _seg("seg-isbt-aiims", "Habibganj Naka - Saket Nagar / AIIMS Rd", "isbt", "aiims-bhopal", 50, 3, "primary", [
        (23.2215, 77.4542),
    ]),
    _seg("seg-board-arera", "Shivaji Nagar / Arera Colony (10 No. Rd)", "board-office", "arera-10no", 45, 3, "primary", [
        (23.2238, 77.4289),
    ]),
]

# Populate neighbor adjacency lists
for _s in SEGMENTS:
    if _s.to_id not in INTERSECTION_MAP[_s.from_id].neighbor_ids:
        INTERSECTION_MAP[_s.from_id].neighbor_ids.append(_s.to_id)
    if _s.bidirectional and _s.from_id not in INTERSECTION_MAP[_s.to_id].neighbor_ids:
        INTERSECTION_MAP[_s.to_id].neighbor_ids.append(_s.from_id)
