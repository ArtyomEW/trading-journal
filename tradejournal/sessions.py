"""Торговые сессии по времени входа.

Время сделок хранится в местном времени компьютера. Оно переводится в часовой пояс каждой биржевой
площадки с учётом перехода на летнее время (Лондон и Нью-Йорк переходят в разные даты).

Часы работы (местное время площадки, пн–пт):
    Сидней 07–16, Токио 09–18, Лондон 08–17, Нью-Йорк 08–17.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

try:
    from zoneinfo import ZoneInfo
    _ZONES = {k: ZoneInfo(v) for k, v in {
        "sydney": "Australia/Sydney", "tokyo": "Asia/Tokyo",
        "london": "Europe/London", "newyork": "America/New_York"}.items()}
except Exception:  # нет базы часовых поясов — считаем переходы на летнее время сами
    _ZONES = None

HOURS = {"sydney": (7, 16), "tokyo": (9, 18), "london": (8, 17), "newyork": (8, 17)}

# Порядок и подписи итоговых меток
SESSIONS = {
    "asia": "Азия (Токио / Сидней)",
    "asia_london": "Азия + Лондон",
    "london": "Лондон (Европа)",
    "london_newyork": "Лондон + Нью-Йорк",
    "newyork": "Нью-Йорк (Америка)",
    "newyork_asia": "Нью-Йорк + Азия",
    "off": "Между сессиями",
    "weekend": "Выходные",
}
ORDER = list(SESSIONS)


# ---- запасной расчёт летнего времени (если нет zoneinfo) ----
def _nth_sunday(year: int, month: int, n: int) -> datetime:
    d = datetime(year, month, 1)
    d += timedelta(days=(6 - d.weekday()) % 7)
    return d + timedelta(weeks=n - 1)


def _last_sunday(year: int, month: int) -> datetime:
    d = datetime(year + (month == 12), month % 12 + 1, 1) - timedelta(days=1)
    return d - timedelta(days=(d.weekday() + 1) % 7)


def _fallback_local(utc: datetime, key: str) -> datetime:
    u = utc.replace(tzinfo=None)
    y = u.year
    if key == "tokyo":
        return u + timedelta(hours=9)
    if key == "london":
        dst = _last_sunday(y, 3) + timedelta(hours=1) <= u < _last_sunday(y, 10) + timedelta(hours=1)
        return u + timedelta(hours=1 if dst else 0)
    if key == "newyork":
        dst = _nth_sunday(y, 3, 2) + timedelta(hours=7) <= u < _nth_sunday(y, 11, 1) + timedelta(hours=6)
        return u + timedelta(hours=-4 if dst else -5)
    # Сидней: летнее время с первого воскресенья октября до первого воскресенья апреля
    dst = not (_nth_sunday(y, 4, 1) - timedelta(hours=8) <= u < _nth_sunday(y, 10, 1) - timedelta(hours=8))
    return u + timedelta(hours=11 if dst else 10)


def _local_at(utc: datetime, key: str) -> datetime:
    if _ZONES:
        return utc.astimezone(_ZONES[key]).replace(tzinfo=None)
    return _fallback_local(utc, key)


def to_utc(local_iso: str) -> datetime:
    """Местное время компьютера ('ГГГГ-ММ-ДДTЧЧ:ММ') → UTC."""
    return datetime.fromisoformat(local_iso).astimezone().astimezone(timezone.utc)


def open_markets(utc: datetime) -> list[str]:
    out = []
    for key, (start, end) in HOURS.items():
        t = _local_at(utc, key)
        if t.weekday() < 5 and start <= t.hour < end:
            out.append(key)
    return out


def session_of(local_iso: str | None) -> tuple[str, str] | tuple[None, None]:
    """Ключ и название сессии для времени входа."""
    if not local_iso:
        return None, None
    try:
        utc = to_utc(local_iso)
    except ValueError:
        return None, None
    m = set(open_markets(utc))
    if "london" in m and "newyork" in m:
        key = "london_newyork"
    elif "newyork" in m:
        key = "newyork"
    elif "london" in m and ("tokyo" in m or "sydney" in m):
        key = "asia_london"
    elif "london" in m:
        key = "london"
    elif m & {"tokyo", "sydney"}:
        key = "asia"
    else:
        # пт после закрытия Нью-Йорка — вс до открытия Сиднея: форекс закрыт
        ny = _local_at(utc, "newyork")
        weekend = ny.weekday() == 5 or (ny.weekday() == 4 and ny.hour >= 17) or (ny.weekday() == 6 and ny.hour < 17)
        key = "weekend" if weekend else "off"
    return key, SESSIONS[key]
