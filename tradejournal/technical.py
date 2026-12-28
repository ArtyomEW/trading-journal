"""Анализ закрытых свечей. Направление цены и прибыльность сделки — разные задачи."""
from __future__ import annotations

import math
import sqlite3
import time
from collections import defaultdict
from contextlib import closing
from typing import NamedTuple

from . import config

INTERVALS = {"M1": 60, "M3": 180, "M5": 300, "M15": 900, "M30": 1800,
             "H1": 3600, "H2": 7200, "H4": 14400, "D1": 86400}
DERIV = {k: "frx" + k for k in (
    "AUDUSD", "GBPJPY", "XAUUSD", "USDCAD", "EURCAD", "EURJPY", "EURUSD", "USDJPY",
    "GBPUSD", "USDCHF", "NZDUSD", "EURGBP", "AUDJPY", "EURCHF", "XAGUSD",
    "AUDCHF", "GBPAUD", "EURAUD", "GBPCAD", "AUDCAD")}
DERIV["US30"] = "OTC_DJI"
COINBASE = {k + "USD": k + "-USD" for k in ("BTC", "SOL", "ETH", "LTC", "XRP")}
GMO = {"CADJPY": "CAD_JPY"}
HORIZON = 3
BAND = 0.4
MIN_TRAIN = 80
WARM_UP = 60
MAX_BARS = 4000
VERSION = "atr3-v1"


class Bar(NamedTuple):
    t: int
    o: float
    h: float
    l: float
    c: float


def sources():
    return {"intervals": INTERVALS, "deriv": DERIV, "coinbase": COINBASE, "gmo": GMO,
            "granularities": {tf: granularity(sec) for tf, sec in INTERVALS.items()}}


def granularity(step):
    return max(g for g in (60, 300, 900, 3600, 86400) if step % g == 0)


def closed_bars(raw, step, unit, now, *, limit=2500, offset=0):
    """Отбрасываем формирующиеся свечи. Для агрегации нужны все части интервала."""
    if not isinstance(raw, list) or len(raw) > limit:
        raise ValueError("Неверное количество свечей.")
    bins = defaultdict(dict)
    for row in raw:
        if (not isinstance(row, list) or len(row) != 5 or type(row[0]) is not int or
                not 946684800 <= row[0] <= now + unit or
                not all(type(v) in (float, int) and 0 < v < 1e10 for v in row[1:])):
            raise ValueError("Неверный формат свечи.")
        b = Bar(*row)
        if b.l > min(b.o, b.c) or b.h < max(b.o, b.c):
            raise ValueError("Нарушен диапазон цен свечи.")
        key = b.t - (b.t - offset) % step
        if key + step <= now and (b.t - offset) % unit == 0:
            bins[key][b.t] = b
    out = []
    for key in sorted(bins):
        block = sorted(bins[key].values())
        if len(block) == step // unit:
            out.append(Bar(key, block[0].o, max(b.h for b in block), min(b.l for b in block), block[-1].c))
    return out


def _ema(values, n, alpha=None):
    """Начальное значение — среднее первых n точек. Сглаживание Уайлдера при alpha=1/n."""
    if len(values) < n:
        return [None] * len(values)
    rate = alpha or 2 / (n + 1)
    result = [None] * (n - 1) + [sum(values[:n]) / n]
    for v in values[n:]:
        result.append(result[-1] + rate * (v - result[-1]))
    return result


def indicators(bars):
    """В строке i только признаки, известные на закрытии этой свечи."""
    c = [b.c for b in bars]
    delta = [curr - prev for curr, prev in zip(c[1:], c)]
    gain = [None] + _ema([max(x, 0) for x in delta], 14, 1 / 14)
    loss = [None] + _ema([max(-x, 0) for x in delta], 14, 1 / 14)
    tr = [max(b.h, prev) - min(b.l, prev) for b, prev in zip(bars, c[:1] + c)]
    atr = _ema(tr, 14, 1 / 14)
    fast, slow, mid, long = (_ema(c, n) for n in (12, 26, 20, 50))
    macd = [a - b for a, b in zip(fast[25:], slow[25:])]
    signal = _ema(macd, 9)
    rows = [None] * len(bars)
    for i in range(WARM_UP - 1, len(bars)):
        rsi = 100 * gain[i] / (gain[i] + loss[i]) if gain[i] + loss[i] else 50.
        high = max(b.h for b in bars[i-20:i])
        low = min(b.l for b in bars[i-20:i])
        hist = macd[i-25] - signal[i-25]
        scale = max(atr[i], c[i] * 1e-10)
        values = [(mid[i] - long[i]) / (3 * scale), (c[i] - mid[i]) / (2 * scale),
                  (rsi - 50) / 25, hist * 4 / scale, (c[i] - c[i-3]) / (2 * scale),
                  (c[i] - c[i-10]) / (3 * scale), (c[i] - bars[i].o) / scale,
                  (2 * c[i] - high - low) / max(high - low, scale), tr[i] / scale - 1]
        rows[i] = {"ema20": mid[i], "ema50": long[i], "atr": atr[i], "rsi": rsi,
                   "macd": macd[i-25], "signal": signal[i-25], "hist": hist,
                   "support": low, "resistance": high, "x": [1.] + [math.tanh(v) for v in values]}
    return rows


def label(change, margin):
    return 0 if change > margin else 2 if change < -margin else 1


def brier(p, y):
    return sum((v - int(k == y)) ** 2 for k, v in enumerate(p))


class DirectionModel:
    """Онлайн-обучение многоклассовой логистической регрессии с L2-регуляризацией."""
    def __init__(self, width):
        self.weights = [[0.] * width for _ in range(3)]
        self.counts = [0] * 3
        self.n = 0

    def predict(self, x):
        z = [sum(a*b for a, b in zip(w, x)) for w in self.weights]
        e = [math.exp(v - max(z)) for v in z]
        total = sum(e)
        return [v / total for v in e]

    def base(self):
        return [(n + 1) / (self.n + 3) for n in self.counts]

    def learn(self, x, y):
        p = self.predict(x)
        rate = 0.045 / math.sqrt(1 + self.n / 200)
        for k, weights in enumerate(self.weights):
            err = int(k == y) - p[k]
            for j, v in enumerate(x):
                weights[j] += rate * (err * v - (0.025 * weights[j] if j else 0))
        self.n += 1
        self.counts[y] += 1


def walk(bars, rows, step, predictions=None):
    """В момент i известна метка для i−3. Проверка всегда предшествует обучению."""
    model = DirectionModel(len(rows[-1]["x"]))
    pending = {}
    total = base_total = 0.
    scored = 0
    for i in range(WARM_UP - 1, len(bars)):
        start = i - HORIZON
        if (start >= WARM_UP - 1 and bars[i].t - bars[start].t == HORIZON * step
                and rows[start]["atr"] > 0):
            y = label(bars[i].c - bars[start].c, BAND * rows[start]["atr"])
            if start in pending:
                p, base = pending[start]
                total += brier(p, y)
                base_total += brier(base, y)
                scored += 1
            model.learn(rows[start]["x"], y)
        pending.pop(start, None)
        if model.n >= MIN_TRAIN and rows[i]["atr"] > 0:
            pending[i] = model.predict(rows[i]["x"]), model.base()
            if predictions is not None:
                predictions[i] = pending[i][0]
    score = {"n": scored}
    if scored:
        score.update(model=total / scored, base=base_total / scored)
    return model.n, pending.get(len(bars) - 1), score

# Отдельная база не меняет торговый журнал и не попадает в его ежедневные копии.
_SCHEMA = """
CREATE TABLE IF NOT EXISTS candles (
    series TEXT, t INTEGER, o REAL, h REAL, l REAL, c REAL,
    PRIMARY KEY (series,t)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS calls (
    model TEXT, series TEXT, t INTEGER, issued INTEGER, price REAL, band REAL,
    up REAL, flat REAL, down REAL, b0 REAL, b1 REAL, b2 REAL,
    actual INTEGER, error REAL, baseline_error REAL,
    PRIMARY KEY (model,series,t)
) WITHOUT ROWID;
"""


def _record(db, key, bars, step, prediction, now, band):
    last = bars[-1]
    if prediction:
        p, base = prediction
        db.execute("""INSERT OR IGNORE INTO calls
            (model,series,t,issued,price,band,up,flat,down,b0,b1,b2)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
                   (VERSION, key, last.t, now, last.c, band, *p, *base))
    by_time = {b.t: b.c for b in bars}
    ready = db.execute("""SELECT t,price,band,up,flat,down,b0,b1,b2 FROM calls
        WHERE model=? AND series=? AND actual IS NULL AND t BETWEEN ? AND ?""",
                       (VERSION, key, bars[0].t, last.t - HORIZON * step)).fetchall()
    for t, price, margin, *prob in ready:
        if all(t + j * step in by_time for j in range(1, HORIZON + 1)):
            y = label(by_time[t + HORIZON * step] - price, margin)
            db.execute("""UPDATE calls SET actual=?,error=?,baseline_error=?
                WHERE model=? AND series=? AND t=?""",
                       (y, brier(prob[:3], y), brier(prob[3:], y), VERSION, key, t))
    count, n, err, ref = db.execute("""SELECT count(*),count(actual),avg(error),avg(baseline_error)
        FROM calls WHERE model=? AND series=?""", (VERSION, key)).fetchone()
    recent = db.execute("""SELECT t,issued,up,flat,down,actual FROM calls
        WHERE model=? AND series=? ORDER BY t DESC LIMIT 5""", (VERSION, key))
    results = [{"start": t + step, "end": t + (1 + HORIZON) * step, "issued": issued,
                "p": [a, b, c], "actual": y} for t, issued, a, b, c, y in recent]
    return {"count": count, "n": n, "model": err, "base": ref, "recent": results}


def series_params(data):
    symbol, tf = data.get("symbol"), data.get("interval")
    if (not isinstance(symbol, str) or symbol not in {**DERIV, **COINBASE, **GMO}
            or not isinstance(tf, str) or tf not in INTERVALS):
        raise ValueError("Выбери доступный инструмент и интервал.")
    step = INTERVALS[tf]
    if symbol in GMO:
        return symbol, tf, "GMO Coin · BID", step, {180: 60, 7200: 3600}.get(step, step), 75600 if tf == "D1" else 0
    if symbol in COINBASE:
        return symbol, tf, "Coinbase", step, granularity(step), 0
    return symbol, tf, "Deriv", step, step, 0


def analyze(data, *, now=None, path=None):
    now = int(time.time()) if now is None else now
    symbol, tf, source, step, unit, offset = series_params(data)
    key = f"{source}/{symbol}/{tf}"
    fresh = closed_bars(data.get("bars"), step, unit, now, offset=offset)
    if not fresh and data.get("cache") is not True:
        raise ValueError("Нет полных закрытых свечей. Проверь источник и время на компьютере.")
    with closing(sqlite3.connect(path or config.DATA_DIR / "market.db", timeout=8)) as db:
        db.executescript(_SCHEMA)
        with db:
            # Первую полную свечу фиксируем вместе с ценой, на которой строился прогноз.
            db.executemany("INSERT OR IGNORE INTO candles VALUES (?,?,?,?,?,?)",
                           ((key, *b) for b in fresh))
            rows = db.execute("""SELECT t,o,h,l,c FROM candles WHERE series=? AND t<=?
                ORDER BY t DESC LIMIT ?""", (key, now-step, MAX_BARS)).fetchall()
            bars = [Bar(*r) for r in reversed(rows)]
            if len(bars) == MAX_BARS:
                db.execute("DELETE FROM candles WHERE series=? AND t<?", (key, bars[0].t))
        if len(bars) < WARM_UP:
            raise ValueError(f"Недостаточно данных. Получено {len(bars)} из {WARM_UP} необходимых свечей.")
        analysis = indicators(bars)
        n, prediction, history = walk(bars, analysis, step)
        last, current = bars[-1], analysis[-1]
        end = last.t + step
        stale = not fresh or fresh[-1].t != last.t or now >= end + step
        band = current["atr"] * BAND
        with db:
            record = _record(db, key, bars, step, None if stale else prediction, now, band)
    # Повторный запуск в том же интервале показывает первоначальную оценку.
    saved = next((r for r in record["recent"] if r["start"] == end), None)
    return {
        "symbol": symbol, "interval": tf, "source": source, "step": step, "close_time": end,
        "due": end + HORIZON * step, "horizon": HORIZON, "cache": not fresh, "stale": stale,
        "bars": len(bars), "n": n, "minimum": MIN_TRAIN, "price": last.c, "band": band,
        "indicators": {k: v for k, v in current.items() if k != "x"},
        "chart": [[*b, a["ema20"], a["ema50"]] for b, a in zip(bars[-48:], analysis[-48:]) if a],
        "p": saved["p"] if saved else prediction[0] if prediction else None,
        "saved": bool(saved), "history": history, "record": record,
    }
