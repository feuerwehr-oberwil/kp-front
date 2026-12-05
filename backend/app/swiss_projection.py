"""Inverse Swiss Oblique Mercator (EPSG:2056) and CH1903+ to WGS84 (EPSG:1676)."""

import math

_A = 6377397.155  # Bessel 1841
_F = 1 / 299.1528128
_E2 = _F * (2 - _F)
_E = math.sqrt(_E2)
_PHI = math.radians(46 + 57 / 60 + 8.66 / 3600)
_LAMBDA = math.radians(7 + 26 / 60 + 22.5 / 3600)
_ALPHA = math.sqrt(1 + _E2 * math.cos(_PHI) ** 4 / (1 - _E2))
_B0 = math.asin(math.sin(_PHI) / _ALPHA)
_R = _A * math.sqrt(1 - _E2) / (1 - _E2 * math.sin(_PHI) ** 2)
_K = math.atanh(math.sin(_B0)) - _ALPHA * (math.atanh(math.sin(_PHI)) - _E * math.atanh(_E * math.sin(_PHI)))


def address_coordinates(east: float, north: float) -> tuple[float, float]:
    """Unproject LV95, then translate the Bessel geocentric point to WGS84."""
    lon_r = (east - 2600000) / _R
    lat_r = math.atan(math.sinh((north - 1200000) / _R))
    lon = (
        _LAMBDA
        + math.atan2(math.sin(lon_r), math.cos(_B0) * math.cos(lon_r) - math.sin(_B0) * math.tan(lat_r)) / _ALPHA
    )
    sin_b = math.cos(_B0) * math.sin(lat_r) + math.sin(_B0) * math.cos(lat_r) * math.cos(lon_r)
    iso = (math.atanh(sin_b) - _K) / _ALPHA
    lat = _PHI
    for _ in range(5):
        lat = math.atan(math.sinh(iso + _E * math.atanh(_E * math.sin(lat))))
    radius = _A / math.sqrt(1 - _E2 * math.sin(lat) ** 2)
    x = radius * math.cos(lat) * math.cos(lon) + 674.374
    y = radius * math.cos(lat) * math.sin(lon) + 15.056
    z = radius * (1 - _E2) * math.sin(lat) + 405.346
    p = math.hypot(x, y)
    wgs_f = 1 / 298.257223563
    wgs_e2 = wgs_f * (2 - wgs_f)
    for _ in range(4):
        radius = 6378137 / math.sqrt(1 - wgs_e2 * math.sin(lat) ** 2)
        lat = math.atan2(z + wgs_e2 * radius * math.sin(lat), p)
    return math.degrees(lat), math.degrees(math.atan2(y, x))
