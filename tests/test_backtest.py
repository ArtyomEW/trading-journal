"""Проверки источников, границ периода и отсутствия подглядывания в будущее."""
import math
import unittest
from unittest.mock import patch

from tradejournal import backtest, technical


class HistoryTests(unittest.TestCase):
    def setUp(self):
        self.t0 = 1735689600
        self.rows = [[self.t0+300*i, 100, 103, 97, 100+2*math.cos(i/4)] for i in range(310)]
        self.req = dict(symbol="AUDCHF", interval="M5", count=200, bars=self.rows)

    def test_limit_and_end(self):
        d = backtest.prepare(dict(self.req, end=self.t0+300*300), now=self.t0+400*300)
        self.assertEqual(len(d["bars"]), 300)
        self.assertEqual(d["start"], 100)
        self.assertEqual(d["bars"][-1]["t"], self.t0+299*300)
        with self.assertRaises(ValueError):
            backtest.prepare(dict(self.req, end=self.t0+300*20))
        with self.assertRaises(ValueError):
            backtest.prepare(dict(self.req, count=2001))

    def test_future_does_not_change_signals(self):
        future = self.rows[:230] + [[t, 300, 400, 200, 320] for t, *_ in self.rows[230:]]
        a = backtest.prepare(self.req)
        b = backtest.prepare(dict(self.req, bars=future))
        self.assertEqual(a["bars"][:230], b["bars"][:230])
        self.assertIsNotNone(a["bars"][229]["p"])
        self.assertNotEqual(a["bars"][-1]["p"], b["bars"][-1]["p"])

    def test_cad_jpy_session_and_aggregation(self):
        day = self.t0 - 3*3600
        req = dict(symbol="CADJPY", interval="D1", count=200)
        bars = [[day+i*86400, 111, 115, 109, 110] for i in range(120)]
        daily = backtest.prepare(dict(req, bars=bars))
        self.assertEqual(daily["bars"][0]["t"], day)
        self.assertEqual(daily["source"], "GMO Coin · BID")
        self.assertEqual(technical.series_params(dict(req, interval="M3"))[4], 60)
        with patch.object(backtest, "_cached_page", return_value=self.rows):
            data = backtest.cadjpy(dict(req, interval="M5", count=120, end=self.t0+300*240))
            self.assertEqual(data["bars"], self.rows[120:240])
