"""Новости рынка: экономический календарь (ForexFactory) и ленты новостей (RSS).

Все запросы идут только к источникам из настроек и не передают никаких данных пользователя.
Ответы кешируются, события календаря сохраняются в базу — так видна история новостей
в дни сделок, даже когда интернет недоступен.
"""
from __future__ import annotations

import html
import json
import re
import sqlite3
import threading
import time
import urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from email.utils import parsedate_to_datetime

from . import config, settings

CALENDAR_URL = "https://nfs.faireconomy.media/ff_calendar_thisweek.json"
CALENDAR_TTL = 60 * 60      # календарь обновляем не чаще раза в час
FEED_TTL = 10 * 60          # ленты — раз в 10 минут
USER_AGENT = f"TradingJournal/{config.VERSION} (local desktop app)"
IMPACT_RANK = {"High": 3, "Medium": 2, "Low": 1, "Holiday": 0}

_cache: dict[str, tuple[float, object]] = {}
_cache_lock = threading.Lock()

# Перевод самых важных событий (подстрока английского названия → русское)
EVENT_RU = [
    ("ADP Non-Farm", "Занятость ADP"),
    ("Non-Farm Employment Change", "Занятость вне с/х сектора (NFP)"),
    ("Unemployment Rate", "Уровень безработицы"),
    ("Unemployment Claims", "Заявки на пособие по безработице"),
    ("Average Hourly Earnings", "Средняя почасовая зарплата"),
    ("JOLTS Job Openings", "Вакансии JOLTS"),
    ("Trimmed Mean CPI", "Усечённый индекс потребительских цен (CPI)"),
    ("Core CPI", "Базовый индекс потребительских цен (CPI)"),
    ("CPI", "Индекс потребительских цен (CPI)"),
    ("Core PCE Price Index", "Базовый индекс цен PCE"),
    ("PCE Price Index", "Индекс цен PCE"),
    ("Core PPI", "Базовый индекс цен производителей (PPI)"),
    ("PPI", "Индекс цен производителей (PPI)"),
    ("Federal Funds Rate", "Решение ФРС по ставке"),
    ("FOMC Statement", "Заявление FOMC"),
    ("FOMC Press Conference", "Пресс-конференция ФРС"),
    ("FOMC Meeting Minutes", "Протокол заседания FOMC"),
    ("FOMC Member", "Выступление члена FOMC"),
    ("Fed Chair", "Выступление главы ФРС"),
    ("Main Refinancing Rate", "Решение ЕЦБ по ставке"),
    ("ECB Press Conference", "Пресс-конференция ЕЦБ"),
    ("ECB President", "Выступление главы ЕЦБ"),
    ("Official Bank Rate", "Решение Банка Англии по ставке"),
    ("BOJ Policy Rate", "Решение Банка Японии по ставке"),
    ("Official Cash Rate", "Решение РБНЗ по ставке"),
    ("Cash Rate", "Решение РБА по ставке"),
    ("Overnight Rate", "Решение Банка Канады по ставке"),
    ("SNB Policy Rate", "Решение ШНБ по ставке"),
    ("GDP Price Index", "Дефлятор ВВП"),
    ("Advance GDP", "ВВП (предварительный)"),
    ("Prelim GDP", "ВВП (предварительный)"),
    ("Final GDP", "ВВП (окончательный)"),
    ("GDP", "ВВП"),
    ("Core Retail Sales", "Базовые розничные продажи"),
    ("Retail Sales", "Розничные продажи"),
    ("ISM Manufacturing PMI", "Индекс деловой активности ISM в производстве"),
    ("ISM Services PMI", "Индекс деловой активности ISM в услугах"),
    ("Manufacturing PMI", "PMI в производстве"),
    ("Services PMI", "PMI в сфере услуг"),
    ("Durable Goods Orders", "Заказы на товары длительного пользования"),
    ("Consumer Confidence", "Индекс доверия потребителей"),
    ("Consumer Sentiment", "Настроения потребителей (Мичиган)"),
    ("Inflation Expectations", "Инфляционные ожидания"),
    ("Building Permits", "Разрешения на строительство"),
    ("Housing Starts", "Закладки новых домов"),
    ("Existing Home Sales", "Продажи жилья на вторичном рынке"),
    ("New Home Sales", "Продажи новых домов"),
    ("Pending Home Sales", "Незавершённые сделки с жильём"),
    ("Crude Oil Inventories", "Запасы нефти (EIA)"),
    ("Natural Gas Storage", "Запасы природного газа"),
    ("Trade Balance", "Торговый баланс"),
    ("Industrial Production", "Промышленное производство"),
    ("Employment Change", "Изменение занятости"),
    ("Claimant Count Change", "Заявки на пособие по безработице"),
    ("German ifo Business Climate", "Индекс делового климата Ifo (Германия)"),
    ("ZEW Economic Sentiment", "Индекс экономических настроений ZEW"),
    ("Bank Holiday", "Выходной день (банки закрыты)"),
]

COUNTRY_NAMES = {"USD": "США", "EUR": "Еврозона", "GBP": "Великобритания", "JPY": "Япония", "CNY": "Китай",
                 "CHF": "Швейцария", "CAD": "Канада", "AUD": "Австралия", "NZD": "Новая Зеландия", "ALL": "Все"}


def translate(title: str) -> str | None:
    if title.endswith(" Speaks") and "FOMC" not in title and "Fed Chair" not in title:
        return "Выступление: " + title[: -len(" Speaks")]
    for en, ru in EVENT_RU:
        if en.lower() in title.lower():
            suffix = ""
            m = re.search(r"\b([mqy]/[mqy])\b", title)
            if m:
                suffix = {"m/m": " (м/м)", "q/q": " (кв/кв)", "y/y": " (г/г)"}.get(m.group(1), "")
            return ru + suffix
    return None


def _fetch(url: str, timeout: float = 12) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "*/*"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read(5_000_000)


def _cached(key: str, ttl: float, loader, force: bool = False):
    with _cache_lock:
        hit = _cache.get(key)
        if hit and not force and time.time() - hit[0] < ttl:
            return hit[1]
    value = loader()
    with _cache_lock:
        _cache[key] = (time.time(), value)
    return value


# --------------------------------------------------------------------------- #
# Экономический календарь
# --------------------------------------------------------------------------- #
def _local(iso: str) -> str:
    """'2026-11-25T08:30:00-05:00' → локальное время компьютера 'YYYY-MM-DDTHH:MM'."""
    return datetime.fromisoformat(iso).astimezone().strftime("%Y-%m-%dT%H:%M")


def refresh_calendar(conn: sqlite3.Connection, force: bool = False) -> dict:
    """Скачать календарь недели и сохранить события в базу. Возвращает статус обновления."""
    def load():
        raw = json.loads(_fetch(CALENDAR_URL).decode("utf-8"))
        return [e for e in raw if isinstance(e, dict) and e.get("date") and e.get("title")]

    try:
        events = _cached("calendar", CALENDAR_TTL, load, force)
    except Exception as e:  # нет интернета, лимит запросов и т.п. — работаем по сохранённым данным
        return {"ok": False, "error": f"Календарь не обновлён: {e}"}
    rows = [(_local(e["date"]), e.get("country") or "", e["title"].strip(), e.get("impact"),
             e.get("forecast") or None, e.get("previous") or None) for e in events]
    with conn:
        conn.executemany("""
            INSERT INTO econ_events (event_time, country, title, impact, forecast, previous) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT (event_time, country, title) DO UPDATE SET
                impact = excluded.impact, forecast = excluded.forecast, previous = excluded.previous""", rows)
    return {"ok": True, "count": len(rows)}


def events(conn: sqlite3.Connection, date_from: str, date_to: str, min_impact: str = "Low",
           currencies: list[str] | None = None) -> list[dict]:
    rank = IMPACT_RANK.get(min_impact, 1)
    rows = conn.execute("SELECT * FROM econ_events WHERE substr(event_time, 1, 10) BETWEEN ? AND ? "
                        "ORDER BY event_time, country", (date_from, date_to)).fetchall()
    out = []
    cur = {c.upper() for c in currencies or []}
    for r in rows:
        d = dict(r)
        if IMPACT_RANK.get(d["impact"], 0) < rank and d["impact"] != "Holiday":
            continue
        if cur and "ALL" not in cur and d["country"] not in cur:
            continue
        if d["impact"] == "Holiday" and rank > 1:
            continue
        d["title_ru"] = translate(d["title"])
        d["country_name"] = COUNTRY_NAMES.get(d["country"], d["country"])
        out.append(d)
    return out


def week_bounds(day: datetime | None = None) -> tuple[str, str]:
    day = day or datetime.now()
    monday = day - timedelta(days=day.weekday())
    return monday.strftime("%Y-%m-%d"), (monday + timedelta(days=6)).strftime("%Y-%m-%d")


def events_near(conn: sqlite3.Connection, moment: str, minutes: int = 60, min_impact: str = "High") -> list[dict]:
    """События ±minutes вокруг момента (для отметки «сделка во время новостей»)."""
    t = datetime.fromisoformat(moment)
    a = (t - timedelta(minutes=minutes)).strftime("%Y-%m-%dT%H:%M")
    b = (t + timedelta(minutes=minutes)).strftime("%Y-%m-%dT%H:%M")
    rank = IMPACT_RANK.get(min_impact, 3)
    rows = conn.execute("SELECT * FROM econ_events WHERE event_time BETWEEN ? AND ? ORDER BY event_time", (a, b))
    return [dict(r) | {"title_ru": translate(r["title"])} for r in rows if IMPACT_RANK.get(r["impact"], 0) >= rank]


# --------------------------------------------------------------------------- #
# Ленты новостей
# --------------------------------------------------------------------------- #
_TAG_RE = re.compile(r"<[^>]+>")


def _clean(text: str | None, limit: int = 280) -> str:
    text = html.unescape(_TAG_RE.sub(" ", text or ""))
    text = " ".join(text.split())
    return text if len(text) <= limit else text[: limit - 1].rsplit(" ", 1)[0] + "…"


def _parse_date(s: str | None) -> str | None:
    if not s:
        return None
    s = s.strip()
    try:
        dt = parsedate_to_datetime(s)
    except (TypeError, ValueError):
        try:
            dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        except ValueError:
            return None
    if dt.tzinfo is not None:
        dt = dt.astimezone()
    return dt.strftime("%Y-%m-%dT%H:%M")


def parse_feed(raw: bytes, source: dict) -> list[dict]:
    root = ET.fromstring(raw)
    items = []
    atom = "{http://www.w3.org/2005/Atom}"
    nodes = root.findall(".//item") or root.findall(f".//{atom}entry")
    for it in nodes[:40]:
        def text(*names):
            for n in names:
                el = it.find(n)
                if el is not None and (el.text or "").strip():
                    return el.text
            return None
        link = text("link")
        if link is None:
            el = it.find(f"{atom}link")
            link = el.get("href") if el is not None else None
        title = _clean(text("title", f"{atom}title"), 300)
        if not title or not link or not link.startswith(("http://", "https://")):
            continue
        items.append({
            "title": title,
            "link": link.strip(),
            "summary": _clean(text("description", f"{atom}summary", f"{atom}content")),
            "published": _parse_date(text("pubDate", f"{atom}updated", f"{atom}published",
                                          "{http://purl.org/dc/elements/1.1/}date")),
            "source": source["name"],
            "source_id": source["id"],
            "lang": source.get("lang", "en"),
        })
    return items


def feed_items(conn: sqlite3.Connection, force: bool = False) -> dict:
    cfg = settings.get_all(conn)
    feeds = [f for f in cfg["news_feeds"] if f.get("enabled") and str(f.get("url", "")).startswith("http")]
    patterns = [re.compile(rf"\b{re.escape(k.strip())}\b" if k.strip().isascii() else re.escape(k.strip()), re.I)
                for k in cfg["news_keywords"] if k.strip()]

    def load_one(src):
        try:
            return src, _cached(f"feed:{src['url']}", FEED_TTL, lambda: parse_feed(_fetch(src["url"]), src), force), None
        except Exception as e:
            return src, [], str(e)

    items, errors = [], []
    if feeds:
        with ThreadPoolExecutor(max_workers=min(6, len(feeds))) as pool:
            for src, got, err in pool.map(load_one, feeds):
                items += got
                if err:
                    errors.append({"source": src["name"], "error": err})
    seen = set()
    unique = []
    for it in sorted(items, key=lambda x: x["published"] or "", reverse=True):
        key = it["title"].lower()[:90]
        if key in seen:
            continue
        seen.add(key)
        hay = f"{it['title']} {it['summary']}"
        hits = [m.group(0) for m in (pt.search(hay) for pt in patterns) if m]
        it["important"] = bool(hits)
        it["keywords"] = sorted(set(hits), key=str.lower)[:4]
        unique.append(it)
    return {"items": unique[:150], "errors": errors, "updated_at": datetime.now().strftime("%Y-%m-%dT%H:%M")}
