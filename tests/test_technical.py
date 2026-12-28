"""Воспроизводимые тесты анализа свечей без подключений к поставщикам."""
import math
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

from tradejournal import technical as ta


class MarketAnalysisTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "market.db"
        self.t0 = 1735689600  # 2025-01-01 UTC
        self.raw = []
        for i in range(330):
            c = 100 + 4 * math.sin(i / 11) + 1.1 * math.cos(i / 3)
            self.raw.append([self.t0 + 300*i, c - .1, c + .7, c - .5, c])

    def analyze(self, n, data=None, symbol="AUDUSD", **params):
        return ta.analyze(dict(symbol=symbol, interval="M5", bars=self.raw[:n] if data is None else data,
                               **params), now=self.t0 + n*300 + 5, path=self.path)

    def test_closed_only_and_validation(self):
        a = self.analyze(160, self.raw[:161][::-1])
        self.assertEqual(a["bars"], 160)
        self.assertEqual(a["price"], self.raw[159][4])
        self.assertEqual(a["close_time"], self.t0 + 160*300)
        self.assertEqual(a["due"], self.t0 + 163*300)
        self.assertEqual(a["n"], 160 - (ta.WARM_UP - 1) - ta.HORIZON)
        self.assertAlmostEqual(sum(a["p"]), 1)
        for data in ([[self.t0, 5, 6, 2, 1]], [[self.t0, 5, 6, 2, float("nan")]],
                     [[self.t0, 5, float("inf"), 2, 5]], [], "bad"):
            with self.assertRaises(ValueError):
                self.analyze(160, data)
        with self.assertRaises(ValueError):
            self.analyze(160, symbol="unknown")

    def test_aggregate_requires_every_candle(self):
        raw = [[self.t0 + i*60, 10+i, 12+i, 8+i, 11+i] for i in (0, 1, 1, 2, 3, 5, 6)]
        bars = ta.closed_bars(raw[::-1], 180, 60, self.t0 + 7*60)
        self.assertEqual(bars, [(self.t0, 10, 14, 8, 13)])
        self.assertEqual(ta.granularity(14400), 3600)

    def test_causal_indicators_and_known_trend(self):
        bars = [ta.Bar(self.t0 + i*300, 10+i, 11+i, 9+i, 10+i) for i in range(100)]
        r = ta.indicators(bars)[-1]
        self.assertEqual(r["rsi"], 100)
        self.assertAlmostEqual(r["atr"], 2)
        self.assertAlmostEqual(r["ema20"], 99.5)
        self.assertAlmostEqual(r["ema50"], 84.5)
        self.assertAlmostEqual(r["macd"], 7)
        self.assertAlmostEqual(r["hist"], 0)
        self.assertEqual((r["support"], r["resistance"]), (88, 109))
        sample = [ta.Bar(*b) for b in self.raw]
        self.assertEqual(ta.indicators(sample)[:125], ta.indicators(sample[:125]))
        self.assertIsNone(self.analyze(100)["p"])

    def test_forward_score_uses_only_previous_labels(self):
        bars = [ta.Bar(*b) for b in self.raw[:200]]
        scores = []
        first = ta.WARM_UP - 1 + ta.HORIZON + ta.MIN_TRAIN
        for i in range(first, len(bars) - ta.HORIZON + 1):
            subset = bars[:i]
            rows = ta.indicators(subset)
            _, (p, _), _ = ta.walk(subset, rows, 300)
            y = ta.label(bars[i-1+ta.HORIZON].c - bars[i-1].c, ta.BAND * rows[-1]["atr"])
            scores.append(ta.brier(p, y))
        d = self.analyze(200)
        self.assertEqual(d["history"]["n"], len(scores))
        self.assertAlmostEqual(d["history"]["model"], sum(scores)/len(scores))

    def test_snapshot_scored_once_learning_persists(self):
        a = self.analyze(210)
        self.assertTrue(a["saved"])
        self.assertEqual(self.analyze(210)["record"]["count"], 1)
        revised = self.analyze(210, [[self.raw[209][0], 95, 96, 93, 94]])
        self.assertEqual(revised["price"], a["price"])
        self.assertEqual(revised["p"], a["p"])
        self.assertEqual(self.analyze(212, self.raw[210:212])["record"]["n"], 0)
        b = self.analyze(213, self.raw[212:213])
        self.assertEqual(b["n"], a["n"] + 3)
        self.assertEqual(b["record"]["n"], 1)
        self.assertEqual(b["record"]["recent"][-1]["p"], a["p"])
        self.assertNotEqual(b["p"], a["p"])
        actual = ta.label(self.raw[212][4] - a["price"], a["band"])
        self.assertAlmostEqual(b["record"]["model"], ta.brier(a["p"], actual))
        cached = self.analyze(230, [], cache=True)
        self.assertTrue(cached["stale"] and cached["cache"])
        self.assertEqual(cached["record"], b["record"])
        with self.assertRaises(ValueError):
            self.analyze(230, [], symbol="EURUSD", cache=True)

    def test_gap_and_stale_data(self):
        old = self.analyze(221, self.raw[:210])
        self.assertTrue(old["stale"])
        self.assertFalse(old["saved"])
        self.assertEqual(old["record"]["count"], 0)
        self.analyze(221)
        b = self.analyze(225, self.raw[222:225])
        self.assertEqual(b["record"]["n"], 0)
        self.assertEqual(self.analyze(225, self.raw[221:225])["record"]["n"], 1)
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute("PRAGMA integrity_check").fetchone()[0], "ok")
