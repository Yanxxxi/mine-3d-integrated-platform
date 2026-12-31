"""Pure-Python interval volume integration for point-cloud cross-sections.

A station describes the clearance area at a chainage ``s``.  Area varies
linearly between consecutive stations; this module integrates that piecewise
linear profile without interpolating across missing or invalid stations.
"""

import math

__all__ = ["integrate"]


def _finite_float(value: object, name: str) -> float:
    """Return ``value`` as a finite float, rejecting booleans and non-numbers."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite number")
    try:
        number = float(value)
    except (OverflowError, ValueError):
        raise ValueError(f"{name} must be a finite number") from None
    if not math.isfinite(number):
        raise ValueError(f"{name} must be a finite number")
    return number


def _area_at(x: float, s0: float, s1: float, a0: float, a1: float) -> float:
    """Linearly interpolate the area between two stations."""
    if x == s0:
        return a0
    if x == s1:
        return a1
    fraction = (x - s0) / (s1 - s0)
    return a0 + (a1 - a0) * fraction


def _excess_and_deficit(
    a0: float, a1: float, width: float, reference_area: float
) -> tuple[float, float]:
    """Integrate the positive and negative parts of a linear net-area profile."""
    d0 = a0 - reference_area
    d1 = a1 - reference_area

    if d0 >= 0.0 and d1 >= 0.0:
        return width * (d0 + d1) / 2.0, 0.0
    if d0 <= 0.0 and d1 <= 0.0:
        return 0.0, width * (-d0 - d1) / 2.0

    # The linear profile crosses the reference exactly once.  Splitting at the
    # zero gives two triangles, integrated analytically below.
    magnitude = abs(d0) + abs(d1)
    if d0 > 0.0:
        excess = width * (d0 * d0) / (2.0 * magnitude)
        deficit = width * (d1 * d1) / (2.0 * magnitude)
    else:
        deficit = width * (d0 * d0) / (2.0 * magnitude)
        excess = width * (d1 * d1) / (2.0 * magnitude)
    return excess, deficit


def integrate(
    stations: list[dict], start: float, end: float, reference_area: float
) -> dict:
    """Integrate clearance area over ``[start, end]`` and compare it with a reference.

    ``stations`` must be ordered by strictly increasing finite chainage ``s``.
    Each station has a finite ``area`` in square metres, or ``None`` when the
    area is missing, and a boolean ``valid`` flag.  Both ends of a station
    interval must have ``valid is True`` and a non-``None`` area for any part
    of that interval to be included; an unusable endpoint excludes the entire
    interval rather than bridging it.  Query endpoints may lie between stations.

    The returned dictionary has exactly these float values:

    ``volume``
        Integrated clearance volume over covered parts, in cubic metres.
    ``covered``
        Covered chainage length, in metres.
    ``skipped``
        Excluded chainage length, in metres.
    ``excess``
        Integral of ``max(area - reference_area, 0)`` over covered parts.
    ``deficit``
        Integral of ``max(reference_area - area, 0)`` over covered parts.

    Values are not rounded.  Invalid input raises ``ValueError``.
    """
    start_value = _finite_float(start, "start")
    end_value = _finite_float(end, "end")
    reference = _finite_float(reference_area, "reference_area")

    if reference <= 0.0:
        raise ValueError("reference_area must be positive")
    if start_value >= end_value:
        raise ValueError("start must be less than end")

    if not isinstance(stations, list):
        raise ValueError("stations must be a list of dictionaries")
    if len(stations) < 2:
        raise ValueError("at least two stations are required")

    chainages: list[float] = []
    areas: list[float | None] = []
    usable: list[bool] = []
    previous_s: float | None = None

    for index, station in enumerate(stations):
        if not isinstance(station, dict):
            raise ValueError(f"stations[{index}] must be a dictionary")
        missing = [key for key in ("s", "area", "valid") if key not in station]
        if missing:
            raise ValueError(
                f"stations[{index}] is missing required key(s): {', '.join(missing)}"
            )

        s_value = _finite_float(station["s"], f"stations[{index}].s")
        if previous_s is not None and s_value <= previous_s:
            raise ValueError("station chainages must be strictly increasing")
        previous_s = s_value

        valid = station["valid"]
        if not isinstance(valid, bool):
            raise ValueError(f"stations[{index}].valid must be a boolean")

        raw_area = station["area"]
        area_value: float | None
        if raw_area is None:
            area_value = None
        else:
            area_value = _finite_float(raw_area, f"stations[{index}].area")

        chainages.append(s_value)
        areas.append(area_value)
        usable.append(valid and area_value is not None)

    if start_value < chainages[0] or end_value > chainages[-1]:
        raise ValueError("interval lies outside the station chainage range")

    volume = 0.0
    covered = 0.0
    skipped = 0.0
    excess = 0.0
    deficit = 0.0

    for index in range(len(chainages) - 1):
        s0 = chainages[index]
        s1 = chainages[index + 1]
        left = max(start_value, s0)
        right = min(end_value, s1)
        if right <= left:
            continue

        width = right - left
        if not (usable[index] and usable[index + 1]):
            skipped += width
            continue

        a0 = areas[index]
        a1 = areas[index + 1]
        assert a0 is not None and a1 is not None

        area_left = _area_at(left, s0, s1, a0, a1)
        area_right = _area_at(right, s0, s1, a0, a1)

        covered += width
        volume += width * (area_left + area_right) / 2.0
        segment_excess, segment_deficit = _excess_and_deficit(
            area_left, area_right, width, reference
        )
        excess += segment_excess
        deficit += segment_deficit

    return {
        "volume": float(volume),
        "covered": float(covered),
        "skipped": float(skipped),
        "excess": float(excess),
        "deficit": float(deficit),
    }
