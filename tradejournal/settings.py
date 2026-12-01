"""Пользовательские настройки (хранятся в таблице settings как JSON)."""
from __future__ import annotations

import json
import sqlite3

DEFAULT_FEEDS = [
    {"id": "forexlive", "name": "ForexLive", "url": "https://www.forexlive.com/feed/", "lang": "en", "enabled": True},
    {"id": "cnbc", "name": "CNBC Markets", "url": "https://www.cnbc.com/id/20910258/device/rss/rss.html", "lang": "en", "enabled": True},
    {"id": "marketwatch", "name": "MarketWatch", "url": "https://feeds.content.dowjones.io/public/rss/mw_topstories", "lang": "en", "enabled": True},
    {"id": "cointelegraph", "name": "Cointelegraph", "url": "https://cointelegraph.com/rss", "lang": "en", "enabled": True},
    {"id": "investing_ru", "name": "Investing.com (RU)", "url": "https://ru.investing.com/rss/news.rss", "lang": "ru", "enabled": True},
    {"id": "rbc", "name": "РБК", "url": "https://rssexport.rbc.ru/rbcnews/news/30/full.rss", "lang": "ru", "enabled": False},
]

DEFAULT_KEYWORDS = [
    "Fed", "FOMC", "Powell", "rate", "CPI", "inflation", "NFP", "payrolls", "GDP", "ECB", "BoJ", "SEC", "ETF",
    "tariff", "recession", "ФРС", "ставк", "инфляц", "ЦБ", "санкц", "пошлин", "ВВП", "ETF", "Bitcoin", "биткоин",
]

DEFAULTS = {
    "show_money": False,          # False — весь результат в R; True — ещё и в деньгах / % депозита
    "news_enabled": True,
    "news_currencies": ["USD", "EUR", "GBP", "JPY", "CNY"],
    "news_min_impact": "Medium",
    "news_feeds": DEFAULT_FEEDS,
    "news_keywords": DEFAULT_KEYWORDS,
}


def get_all(conn: sqlite3.Connection) -> dict:
    out = json.loads(json.dumps(DEFAULTS))
    for row in conn.execute("SELECT key, value FROM settings"):
        try:
            out[row["key"]] = json.loads(row["value"])
        except (TypeError, ValueError):
            continue
    return out


def get(conn: sqlite3.Connection, key: str):
    return get_all(conn).get(key)


def save(conn: sqlite3.Connection, data: dict) -> dict:
    allowed = set(DEFAULTS)
    with conn:
        for k, v in data.items():
            if k in allowed:
                conn.execute("INSERT INTO settings (key, value) VALUES (?, ?) "
                             "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                             (k, json.dumps(v, ensure_ascii=False)))
    return get_all(conn)
