"""Adaptive signal timing, neighbor green-wave coordination, spillback gating, and experimental RL policy."""

from __future__ import annotations

from dataclasses import dataclass
from app.schemas.traffic import ControlMode


MIN_GREEN_SECONDS = 15
MAX_GREEN_SECONDS = 55
YELLOW_CLEARANCE_SECONDS = 3
ALL_RED_CLEARANCE_SECONDS = 2


@dataclass
class SignalDecision:
    green_seconds: int
    spillback_gated: bool
    reason: str
    yellow_seconds: int = YELLOW_CLEARANCE_SECONDS
    all_red_seconds: int = ALL_RED_CLEARANCE_SECONDS


def _clamp_safe(seconds: float) -> int:
    return max(MIN_GREEN_SECONDS, min(MAX_GREEN_SECONDS, round(seconds)))


def compute_signal_plan(
    mode: ControlMode,
    queue_active: int,
    queue_cross: int,
    downstream_occupancy_pct: float,
    spillback_guard: bool = True,
    fixed_green_seconds: int = 30,
    neighbor_wave_bias_sec: int = 0,
) -> SignalDecision:
    if mode in ("fixed", "manual"):
        return SignalDecision(
            green_seconds=_clamp_safe(fixed_green_seconds),
            spillback_gated=False,
            reason="Fixed-time or manual operator cycle plan (safety-clamped 15s–55s)",
        )

    if spillback_guard and downstream_occupancy_pct >= 80.0:
        return SignalDecision(
            green_seconds=MIN_GREEN_SECONDS,
            spillback_gated=True,
            reason=f"Spillback prevention gated green to {MIN_GREEN_SECONDS}s floor (downstream occupancy {downstream_occupancy_pct:.0f}%)",
        )

    if mode == "drl_experimental":
        pressure = queue_active - 0.65 * queue_cross - 0.12 * downstream_occupancy_pct
        green = _clamp_safe(24.0 + pressure * 2.0)
        return SignalDecision(
            green_seconds=green,
            spillback_gated=False,
            reason=f"Experimental RL linear value heuristic (pressure={pressure:.1f})",
        )

    total_q = max(1, queue_active + queue_cross)
    ratio = queue_active / total_q
    green = 16.0 + ratio * 32.0 + min(10.0, queue_active * 1.15)
    if mode == "coordinated":
        green += neighbor_wave_bias_sec
    clamped = _clamp_safe(green)

    return SignalDecision(
        green_seconds=clamped,
        spillback_gated=False,
        reason=f"{mode.capitalize()} phase timing (Q_active={queue_active}, Q_cross={queue_cross})",
    )
