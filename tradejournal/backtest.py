"""Подготовка рыночной истории без записи в базу сделок или прогнозов."""
from __future__ import annotations

import json
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from functools import lru_cache

from . import technical as ta


def _gmo_page(period, date):
    # Фиксированный публичный источник. Пользовательский ввод в URL не попадает.
    endpoint = "https://forex-api.coin.z.com/public/v1/klines"
    url = f"{endpoint}?symbol=CAD_JPY&priceType=BID&interval={period}&date={date}"
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "TradingJournal/1.8"}), timeout=7) as res:
            data = json.loads(res.read(1_000_000))
        if data.get("status") != 0:
            raise ValueError
        return [[int(b["openTime"])//1000, *(float(b[k]) for k in ("open", "high", "low", "close"))]
                for b in data["data"]]
    except (OSError, KeyError, TypeError, ValueError, AttributeError) as exc:
        raise ValueError("GMO Coin не вернул данные CADJPY. Проверь подключение или выбери другую дату.") from exc


_cached_page = lru_cache(maxsize=64)(_gmo_page)


def at_time(data, now):
    end = data.get("end", now)
    if type(end) is not int or end < 946684800:
        raise ValueError("Проверь дату окончания.")
    return min(end, now)


def cadjpy(data):
    now = int(time.time())
    end = at_time(data, now)
    _, tf, _, step, unit, _ = ta.series_params({"symbol": "CADJPY", "interval": data.get("interval")})
    count = data.get("count", 600)
    if type(count) is not int or not 1 <= count <= 2300:
        raise ValueError("Проверь длину истории.")
    period = {60: "1min", 300: "5min", 900: "15min", 1800: "30min",
              3600: "1hour", 14400: "4hour", 86400: "1day"}[unit]
    # Сутки у поставщика начинаются в 06:00 JST.
    day = datetime.fromtimestamp(end-1, timezone.utc) + timedelta(hours=3)
    current = datetime.fromtimestamp(now, timezone.utc) + timedelta(hours=3)
    years = tf in ("D1", "H4")
    dates = [str(day.year-i) if years else (day-timedelta(days=i)).strftime("%Y%m%d")
             for i in range(5 if years else 30)]
    today = current.strftime("%Y" if years else "%Y%m%d")
    dates = [d for d in dates if d >= ("2023" if years else "20230426")]

    def read(date):
        return (_gmo_page if date >= today else _cached_page)(period, date)

    rows = {}
    need = count * step // unit
    with ThreadPoolExecutor(max_workers=4) as pool:
        while dates and len(rows) < need:
            batch = min(4, max(1, (need-len(rows) + 86400//unit-1)//(86400//unit))) if not years else 1
            started = time.monotonic()
            for page in pool.map(read, dates[:batch]):
                for b in page:
                    if b[0] + unit <= end:
                        rows[b[0]] = b
            dates = dates[batch:]
            if len(rows) < need and dates:
                time.sleep(max(0, 1.05 - (time.monotonic()-started)))
    if not rows:
        raise ValueError("Нет истории CADJPY до этой даты.")
    return {"bars": [rows[t] for t in sorted(rows)[-need:]]}


def prepare(data, now=None):
    """Рассчитываем признаки для каждой свечи только по доступному на тот момент префиксу."""
    now = int(time.time()) if now is None else now
    symbol, tf, source, step, unit, offset = ta.series_params(data)
    count = data.get("count", 600)
    if type(count) is not int or not 20 <= count <= 2000:
        raise ValueError("Длина теста должна быть от 20 до 2 000 свечей.")
    end = at_time(data, now)
    raw = ta.closed_bars(data.get("bars"), step, unit, now, limit=12000, offset=offset)
    bars = [b for b in raw if b.t + step <= end][-(count + 180):]
    if len(bars) < 82:
        raise ValueError(f"Доступно свечей — {len(bars)}. Нужно не меньше 82. Измени дату или интервал.")
    rows = ta.indicators(bars)
    predictions = {}
    ta.walk(bars, rows, step, predictions)
    out = []
    for i, b in enumerate(bars):
        r = rows[i]
        out.append({"t": b.t, "o": b.o, "h": b.h, "l": b.l, "c": b.c,
                    "fast": r["ema20"] if r else None, "slow": r["ema50"] if r else None,
                    "atr": r["atr"] if r else None, "rsi": r["rsi"] if r else None,
                    "high20": r["resistance"] if r else None, "low20": r["support"] if r else None,
                    "p": predictions.get(i)})
    start = max(ta.WARM_UP + 1, len(bars)-count)
    return {"symbol": symbol, "tf": tf, "source": source, "step": step,
            "bars": out, "start": start, "count": count, "end": end}
