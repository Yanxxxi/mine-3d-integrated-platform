"""Tests for the independent interval volume integrator."""

import importlib.util
import math
from pathlib import Path

import pytest


_MODULE_PATH = Path(__file__).with_name("cloud_volume.py")
_SPEC = importlib.util.spec_from_file_location("_cloud_volume_under_test", _MODULE_PATH)
if _SPEC is None or _SPEC.loader is None:  # pragma: no cover - import machinery guard
    raise RuntimeError(f"cannot load {_MODULE_PATH}")
_MODULE = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(_MODULE)
integrate = _MODULE.integrate

_KEYS = ("volume", "covered", "skipped", "excess", "deficit")
_NON_FINITE = (math.nan, math.inf, -math.inf)


def _station(s, area, valid=True):
    return {"s": s, "area": area, "valid": valid}


def _stations():
    return [_station(0.0, 10.0), _station(10.0, 20.0), _station(20.0, 30.0)]


def _check_result(result, *, volume, covered, skipped, excess, deficit):
    assert tuple(result) == _KEYS
    assert all(type(result[key]) is float for key in _KEYS)
    assert result["volume"] == pytest.approx(volume, rel=1e-13, abs=1e-13)
    assert result["covered"] == pytest.approx(covered, rel=1e-13, abs=1e-13)
    assert result["skipped"] == pytest.approx(skipped, rel=1e-13, abs=1e-13)
    assert result["excess"] == pytest.approx(excess, rel=1e-13, abs=1e-13)
    assert result["deficit"] == pytest.approx(deficit, rel=1e-13, abs=1e-13)


def test_interpolates_at_interior_limits_and_uses_trapezoids():
    stations = [
        _station(0.0, 4.0),
        _station(10.0, 12.0),
        _station(20.0, 4.0),
    ]

    result = integrate(stations, 2.5, 17.5, 8.0)

    # [2.5, 10]: areas 6 -> 12; [10, 17.5]: areas 12 -> 6.
    _check_result(
        result,
        volume=135.0,
        covered=15.0,
        skipped=0.0,
        excess=20.0,
        deficit=5.0,
    )


def test_splits_reference_crossings_exactly_and_does_not_round():
    # Both segments cross area 8, once rising and once falling.  Splitting at
    # each zero yields triangles rather than trapezoids with clipped endpoint
    # values.
    stations = [
        _station(0.0, 2.0),
        _station(10.0, 18.0),
        _station(20.0, 6.0),
    ]

    result = integrate(stations, 0.0, 20.0, 8.0)

    _check_result(
        result,
        volume=220.0,
        covered=20.0,
        skipped=0.0,
        excess=875.0 / 12.0,
        deficit=155.0 / 12.0,
    )
    # These tolerances would fail for a result rounded to six decimal places.
    assert result["excess"] == pytest.approx(875.0 / 12.0, rel=1e-15, abs=1e-15)
    assert result["deficit"] == pytest.approx(155.0 / 12.0, rel=1e-15, abs=1e-15)
    assert result["volume"] - 8.0 * result["covered"] == pytest.approx(
        result["excess"] - result["deficit"], abs=1e-12
    )


def test_excludes_every_interval_touching_missing_or_invalid_data():
    stations = [
        _station(0.0, 10.0, True),
        _station(10.0, 20.0, True),
        _station(20.0, None, True),   # missing area
        _station(30.0, 30.0, True),
        _station(40.0, 40.0, False),  # invalid despite a numeric area
        _station(50.0, 50.0, True),
        _station(60.0, 60.0, True),
    ]

    result = integrate(stations, 5.0, 55.0, 30.0)

    # Only [5, 10] and [50, 55] are covered.  The missing station at 20 and
    # invalid station at 40 exclude both of their neighboring intervals; no
    # area is interpolated across either station.
    _check_result(
        result,
        volume=350.0,
        covered=10.0,
        skipped=40.0,
        excess=112.5,
        deficit=62.5,
    )
    assert result["covered"] + result["skipped"] == 50.0
    assert result["volume"] == pytest.approx(
        30.0 * result["covered"] + result["excess"] - result["deficit"]
    )


def test_all_unusable_intervals_are_skipped_with_float_zero_results():
    stations = [
        _station(0.0, None, True),
        _station(10.0, 12.0, False),
        _station(20.0, None, False),
    ]

    result = integrate(stations, 2.0, 18.0, 8.0)

    _check_result(
        result,
        volume=0.0,
        covered=0.0,
        skipped=16.0,
        excess=0.0,
        deficit=0.0,
    )


def test_accepts_the_full_station_range_and_a_zero_net_area_endpoint():
    stations = [
        _station(-5.0, 2.0),
        _station(0.0, 4.0),
        _station(5.0, 10.0),
    ]

    result = integrate(stations, -5.0, 5.0, 4.0)

    _check_result(
        result,
        volume=50.0,
        covered=10.0,
        skipped=0.0,
        excess=15.0,
        deficit=5.0,
    )


@pytest.mark.parametrize("bad", _NON_FINITE)
def test_rejects_non_finite_chainage(bad):
    stations = _stations()
    stations[1]["s"] = bad

    with pytest.raises(ValueError):
        integrate(stations, 0.0, 20.0, 10.0)


@pytest.mark.parametrize("valid", [True, False])
@pytest.mark.parametrize("bad", _NON_FINITE)
def test_rejects_non_finite_area_even_at_an_unusable_station(bad, valid):
    stations = _stations()
    stations[1] = _station(10.0, bad, valid)

    with pytest.raises(ValueError):
        integrate(stations, 0.0, 20.0, 10.0)


@pytest.mark.parametrize("field", ["start", "end", "reference_area"])
@pytest.mark.parametrize("bad", _NON_FINITE)
def test_rejects_non_finite_query_values(field, bad):
    arguments = {"start": 0.0, "end": 20.0, "reference_area": 10.0}
    arguments[field] = bad

    with pytest.raises(ValueError):
        integrate(_stations(), **arguments)


@pytest.mark.parametrize("reference_area", [0.0, -0.0, -5.0, -1e-300])
def test_rejects_non_positive_reference_area(reference_area):
    with pytest.raises(ValueError):
        integrate(_stations(), 0.0, 20.0, reference_area)


@pytest.mark.parametrize(
    "chainages",
    [
        [0.0, 10.0, 10.0],  # duplicate
        [0.0, 10.0, 9.0],   # decreasing
        [10.0, 0.0, 20.0],  # not sorted
    ],
)
def test_rejects_non_increasing_station_chainages(chainages):
    stations = [_station(s, 10.0) for s in chainages]

    with pytest.raises(ValueError):
        integrate(
            stations,
            stations[0]["s"],
            stations[-1]["s"],
            10.0,
        )


def test_rejects_unordered_chainages_even_when_a_station_is_unusable():
    stations = [
        _station(0.0, 10.0, True),
        _station(5.0, None, False),
        _station(5.0, 20.0, True),
        _station(10.0, 30.0, True),
    ]

    with pytest.raises(ValueError):
        integrate(stations, 0.0, 10.0, 10.0)


@pytest.mark.parametrize(
    ("start", "end"),
    [
        (-0.1, 20.0),   # starts below the first station
        (0.0, 20.1),    # ends above the last station
        (-2.0, -1.0),   # wholly below the station range
        (20.1, 21.0),   # wholly above the station range
    ],
)
def test_rejects_intervals_outside_the_station_range(start, end):
    with pytest.raises(ValueError):
        integrate(_stations(), start, end, 10.0)


@pytest.mark.parametrize(("start", "end"), [(5.0, 5.0), (6.0, 5.0)])
def test_rejects_empty_or_reversed_intervals(start, end):
    with pytest.raises(ValueError):
        integrate(_stations(), start, end, 10.0)


@pytest.mark.parametrize("stations", [None, (), "not a list"])
def test_rejects_non_list_stations(stations):
    with pytest.raises(ValueError):
        integrate(stations, 0.0, 20.0, 10.0)


@pytest.mark.parametrize("stations", [[], [_station(0.0, 10.0)]])
def test_rejects_fewer_than_two_stations(stations):
    with pytest.raises(ValueError):
        integrate(stations, 0.0, 1.0, 10.0)


def test_rejects_a_non_dictionary_station():
    stations = [_station(0.0, 10.0), "not a station", _station(20.0, 30.0)]

    with pytest.raises(ValueError):
        integrate(stations, 0.0, 20.0, 10.0)


@pytest.mark.parametrize("missing_key", ["s", "area", "valid"])
def test_rejects_a_station_without_a_required_key(missing_key):
    stations = _stations()
    del stations[1][missing_key]

    with pytest.raises(ValueError):
        integrate(stations, 0.0, 20.0, 10.0)


@pytest.mark.parametrize("valid", [1, 0, None, "true"])
def test_rejects_a_non_boolean_valid_flag(valid):
    stations = _stations()
    stations[1]["valid"] = valid

    with pytest.raises(ValueError):
        integrate(stations, 0.0, 20.0, 10.0)


@pytest.mark.parametrize("bad", [True, "10", None])
def test_rejects_non_numeric_or_boolean_chainage(bad):
    stations = _stations()
    stations[1]["s"] = bad

    with pytest.raises(ValueError):
        integrate(stations, 0.0, 20.0, 10.0)


@pytest.mark.parametrize("bad", [False, "20", [20.0]])
def test_rejects_non_numeric_or_boolean_area(bad):
    stations = _stations()
    stations[1]["area"] = bad

    with pytest.raises(ValueError):
        integrate(stations, 0.0, 20.0, 10.0)
