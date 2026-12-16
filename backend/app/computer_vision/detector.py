"""Computer Vision Vehicle Detection & Anonymous Tracking Interface (OpenCV / YOLO / ByteTrack).

IMPORTANT: No live municipal CCTV stream is connected by default.
Real deployment requires:
  1. Authorized RTSP camera URLs from Bhopal Smart City Command & Control Center.
  2. Pretrained YOLOv8/YOLOv11 weights (e.g., yolov8n.pt) + ByteTrack tracker.
  3. Homography calibration matrix per intersection for meter-to-pixel speed estimation.
All detections are strictly anonymous (ephemeral track IDs only; no license-plate OCR).
"""

from __future__ import annotations

from dataclasses import dataclass, field


@dataclass
class AnonymousTrack:
    track_id: int
    vehicle_class: str
    bbox_xyxy: tuple[int, int, int, int]
    centroid: tuple[float, float]
    estimated_speed_kmh: float
    direction: str


@dataclass
class CameraFrameSummary:
    camera_code: str
    intersection_id: str
    frame_index: int
    mode: str
    tracks: list[AnonymousTrack] = field(default_factory=list)
    line_crossings_by_direction: dict[str, int] = field(
        default_factory=lambda: {"N": 0, "S": 0, "E": 0, "W": 0}
    )


class VehicleVisionPipeline:
    """Adapter interface isolating OpenCV + YOLO + ByteTrack from traffic control services."""

    def __init__(self, model_path: str = "", test_mode: bool = True) -> None:
        self.model_path = model_path
        self.test_mode = test_mode
        self._ready = False

    def describe_status(self) -> dict[str, object]:
        return {
            "mode": "SAMPLE_TEST_MODE" if self.test_mode else "PRODUCTION_RTSP",
            "model_loaded": self._ready,
            "model_path": self.model_path or "UNCONFIGURED",
            "privacy_policy": "ANONYMOUS_TRACK_IDS_ONLY_NO_ANPR",
            "requirements": [
                "Authorized RTSP stream URL (rtsp://...)",
                "ultralytics YOLOv8 weights + OpenCV VideoCapture",
                "Lane ROI polygon & pixel-to-meter homography calibration",
            ],
        }
