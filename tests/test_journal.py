"""Тесты ядра и API. Запуск: python -m unittest discover -s tests"""
import base64
import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.parse
import urllib.request
from pathlib import Path

_TMP = tempfile.mkdtemp(prefix="tj_test_")
os.environ["TJ_DATA_DIR"] = _TMP
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from tradejournal import analytics, config, db, forecast, repository as repo, server  # noqa: E402

# Test discovery can import config before this module sets TJ_DATA_DIR.
# Always set the paths explicitly, regardless of module discovery order.
config.set_data_dir(_TMP)

PNG_1PX = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
)


def sample(**kw):
    base = dict(symbol="btcusdt", direction="long", opened_at="2026-11-03 10:00", closed_at="2026-11-03 12:30",
                entry_price="100", exit_price="110", quantity="2", stop_loss="95", fees="1",
                strategy="Пробой", tags="тренд, H1", mistakes="", setup="Пробой уровня 100 на объёме")
    base.update(kw)
    return base


class CoreTests(unittest.TestCase):
    def setUp(self):
        self.conn = db.connect(Path(_TMP) / f"{self._testMethodName}.db")

    def tearDown(self):
        self.conn.close()

    def test_pnl_and_r_long(self):
        t = repo.get_trade(self.conn, repo.create_trade(self.conn, sample()))
        self.assertEqual(t["symbol"], "BTCUSDT")
        self.assertAlmostEqual(t["pnl"], 19.0)           # (110-100)*2 - 1
        self.assertAlmostEqual(t["r_multiple"], 1.9)     # риск |100-95|*2 = 10
        self.assertEqual(t["tags"], ["тренд", "H1"])
        self.assertEqual(t["holding_minutes"], 150)

    def test_short_and_manual_pnl(self):
        t = repo.get_trade(self.conn, repo.create_trade(self.conn, sample(direction="short", stop_loss="105")))
        self.assertAlmostEqual(t["pnl"], -21.0)
        t2 = repo.get_trade(self.conn, repo.create_trade(self.conn, sample(pnl="250,5", risk_amount="100")))
        self.assertEqual(t2["pnl_manual"], 1)
        self.assertAlmostEqual(t2["r_multiple"], 2.505)

    def test_update_recomputes_auto_pnl(self):
        tid = repo.create_trade(self.conn, sample())
        repo.update_trade(self.conn, tid, {"exit_price": "120", "lessons": "держать дольше"})
        t = repo.get_trade(self.conn, tid)
        self.assertAlmostEqual(t["pnl"], 39.0)
        self.assertEqual(t["lessons"], "держать дольше")
        self.assertEqual(t["tags"], ["тренд", "H1"])

    def test_imported_results_survive_edit_and_restart(self):
        data = dict(symbol="AUDUSD", direction="short", opened_at="2026-05-01 09:00")
        with self.assertRaises(repo.ValidationError):
            repo.create_trade(self.conn, dict(data, status="closed"))
        tid = repo.create_trade(self.conn, data)
        with self.conn:
            self.conn.execute("""UPDATE trades SET status='closed', imported_r=2.5,
                imported_outcome='W', imported_session='newyork_asia' WHERE id=?""", (tid,))
        self.assertEqual(repo.recompute_all(self.conn), 1)
        repo.update_trade(self.conn, tid, {"notes": "Правка"})
        self.assertEqual(repo.recompute_all(self.conn), 0)
        t, = repo.list_trades(self.conn, repo.Filters(result="win", session="newyork_asia"))
        self.assertIsNone(t["closed_at"])
        self.assertIsNone(t["holding_minutes"])
        self.assertIsNone(t["pnl"])
        s = analytics.full_stats([t], unit="r")["summary"]
        self.assertEqual(s["first_date"], t["opened_at"])
        self.assertEqual(s["net_pnl"], 2.5)
        repo.update_trade(self.conn, tid, {"entry_price": 5, "stop_loss": 6, "exit_price": 5})
        self.assertEqual(repo.get_trade(self.conn, tid)["r_multiple"], 0)

    def test_estimated_exit_keeps_original_r_until_replaced(self):
        data = dict(symbol="AUDUSD", direction="short", opened_at="2026-05-01 09:00",
                    entry_price=0.71734, stop_loss=0.71762)
        tid = repo.create_trade(self.conn, data)
        with self.conn:
            self.conn.execute("""UPDATE trades SET status='closed', imported_r=6,
                imported_outcome='W', exit_estimated=1, exit_price=?, r_multiple=6 WHERE id=?""",
                (repo.estimate_exit(data, 6), tid))
        self.assertEqual(repo.recompute_all(self.conn), 0)
        repo.update_trade(self.conn, tid, {"stop_loss": 0.71764})
        t = repo.get_trade(self.conn, tid)
        self.assertEqual(t["exit_price"], 0.71554)
        self.assertEqual(t["r_multiple"], 6)
        self.assertIsNone(t["pnl"])
        self.assertEqual(t["exit_estimated"], 1)
        repo.update_trade(self.conn, tid, {"exit_price": 0.71704})
        t = repo.get_trade(self.conn, tid)
        self.assertEqual(t["exit_estimated"], 0)
        self.assertEqual(t["r_multiple"], 1)

    def test_open_trade(self):
        t = repo.get_trade(self.conn, repo.create_trade(
            self.conn, sample(status="open", closed_at="", exit_price="")))
        self.assertEqual(t["status"], "open")
        self.assertIsNone(t["pnl"])

    def test_validation(self):
        for bad in (dict(symbol=""), dict(direction="up"), dict(entry_price="abc"),
                    dict(closed_at="2026-11-01 00:00"), dict(rating="7"), dict(opened_at="")):
            with self.assertRaises(repo.ValidationError, msg=bad):
                repo.create_trade(self.conn, sample(**bad))

    def test_filters(self):
        repo.create_trade(self.conn, sample())
        repo.create_trade(self.conn, sample(symbol="ETHUSDT", opened_at="2026-11-10 09:00",
                                            closed_at="2026-11-10 10:00", exit_price="90", mistakes="FOMO"))
        repo.create_trade(self.conn, sample(opened_at="2026-12-01 09:00", closed_at="2026-12-01 10:00", strategy="Отскок"))
        F = repo.Filters.from_mapping
        self.assertEqual(len(repo.list_trades(self.conn, F({"date_from": "2026-11-01", "date_to": "2026-11-30"}))), 2)
        self.assertEqual(len(repo.list_trades(self.conn, F({"date_to": "2026-11-03"}))), 1)
        self.assertEqual(len(repo.list_trades(self.conn, F({"strategy": "отскок"}))), 1)
        self.assertEqual(len(repo.list_trades(self.conn, F({"mistake": "fomo"}))), 1)
        self.assertEqual(len(repo.list_trades(self.conn, F({"result": "loss"}))), 1)
        self.assertEqual(len(repo.list_trades(self.conn, F({"q": "уровня"}))), 3)

    def test_analytics(self):
        for exit_ in ("110", "90", "120", "100"):
            repo.create_trade(self.conn, sample(exit_price=exit_, fees="0"))
        s = analytics.summarize(repo.list_trades(self.conn, order="asc"))
        self.assertEqual((s["trades"], s["wins"], s["losses"], s["breakeven"]), (4, 2, 1, 1))
        self.assertEqual(s["net_pnl"], 40.0)
        self.assertEqual(s["profit_factor"], 3.0)
        self.assertEqual(s["max_drawdown"], 20.0)
        self.assertEqual(s["win_rate"], 50.0)
        rows = analytics.group_by(repo.list_trades(self.conn), "tag")
        self.assertEqual({r["key"] for r in rows}, {"тренд", "H1"})

    def test_screenshots(self):
        tid = repo.create_trade(self.conn, sample())
        shot = repo.add_screenshot(self.conn, tid, PNG_1PX, "entry", "до входа")
        self.assertTrue(Path(shot["path"]).is_file())
        with self.assertRaises(repo.ValidationError):
            repo.add_screenshot(self.conn, tid, b"not an image")
        repo.delete_trade(self.conn, tid)
        self.assertFalse(Path(shot["path"]).exists())


class FeatureTests(unittest.TestCase):
    """Счета, плейбук, чек-лист, метрики в процентах, календарь."""

    def setUp(self):
        self.conn = db.connect(Path(_TMP) / f"f_{self._testMethodName}.db")

    def tearDown(self):
        self.conn.close()

    def test_migration_from_v1(self):
        import sqlite3
        path = Path(_TMP) / "v1.db"
        raw = sqlite3.connect(path)
        raw.executescript(db.MIGRATIONS[0])
        raw.execute("PRAGMA user_version = 1")
        raw.execute("INSERT INTO trades (symbol, direction, opened_at, created_at, updated_at) "
                    "VALUES ('BTC', 'long', '2026-01-01T10:00', 'x', 'x')")
        raw.commit(); raw.close()
        conn = db.connect(path)
        self.assertEqual(conn.execute("PRAGMA user_version").fetchone()[0], len(db.MIGRATIONS))
        self.assertEqual(repo.get_trade(conn, 1)["rules_checked"], [])
        conn.close()

    def test_checklist(self):
        st = repo.save_strategy(self.conn, {"name": "Пробой", "rules": "1. Тренд\n- Объём\nРиск 1%"})
        self.assertEqual(st["rules"], ["Тренд", "Объём", "Риск 1%"])
        with self.assertRaises(repo.ValidationError):
            repo.save_strategy(self.conn, {"name": "пробой"})
        tid = repo.create_trade(self.conn, sample(strategy="Пробой", rules_checked=["Тренд", "Объём"], rules_total=3))
        t = repo.get_trade(self.conn, tid)
        self.assertEqual((t["rules_checked"], t["rules_total"], t["rules_pct"]), (["Тренд", "Объём"], 3, 66.7))
        repo.update_trade(self.conn, tid, {"lessons": "x"})            # чек-лист не теряется при правке
        self.assertEqual(repo.get_trade(self.conn, tid)["rules_total"], 3)
        repo.save_strategy(self.conn, {"name": "Пробой v2", "rules": ["Тренд"]}, st["id"])  # переименование
        self.assertEqual(repo.get_trade(self.conn, tid)["strategy"], "Пробой v2")
        rows = analytics.group_by(repo.list_trades(self.conn), "rules")
        self.assertEqual(rows[0]["key"], "2) правила нарушены")

    def test_balance_metrics(self):
        repo.save_account(self.conn, {"name": "Bybit", "starting_balance": "1 000", "currency": "usdt"})
        repo.create_trade(self.conn, sample(account="bybit", fees="0"))                       # +20, риск 10
        repo.create_trade(self.conn, sample(account="Bybit", fees="0", exit_price="90",
                                            opened_at="2026-11-05 10:00", closed_at="2026-11-05 11:00"))  # −20
        accs = repo.list_accounts(self.conn)
        self.assertEqual((accs[0]["currency"], accs[0]["balance"], accs[0]["trades"]), ("USDT", 1000.0, 2))
        f = repo.Filters.from_mapping({"date_from": "2026-11-04"})
        start, cur = repo.period_start_balance(self.conn, f)
        self.assertEqual((start, cur), (1020.0, "USDT"))
        s = analytics.summarize(repo.list_trades(self.conn, f), start)
        self.assertAlmostEqual(s["return_pct"], -1.96, places=2)
        s = analytics.summarize(repo.list_trades(self.conn), 1000)
        self.assertEqual(s["return_pct"], 0.0)
        self.assertAlmostEqual(s["max_drawdown_pct"], 1.96, places=2)
        self.assertEqual(s["avg_risk_pct"], 0.99)  # 10/1000 и 10/1020
        self.assertEqual([d["date"] for d in s["daily"]], ["2026-11-03", "2026-11-05"])
        self.assertEqual(s["green_days"], 1)
        self.assertEqual(sum(b["count"] for b in s["r_distribution"]), 2)


class NotesNewsTests(unittest.TestCase):
    """Заметки, библиотека, настройки, разбор новостей (без интернета)."""

    def setUp(self):
        self.conn = db.connect(Path(_TMP) / f"n_{self._testMethodName}.db")

    def tearDown(self):
        self.conn.close()

    def test_notes_and_books(self):
        from tradejournal import notes
        b = notes.save_book(self.conn, {"title": "Торговля в зоне", "author": "Дуглас", "total_pages": "240", "current_page": 60})
        self.assertEqual((b["progress_pct"], b["status"], b["notes_count"]), (25, "reading", 0))
        n = notes.create_note(self.conn, {"title": "Глава 1", "body": "Мыслить **вероятностями**", "category": "book",
                                          "book_id": b["id"], "tags": "психология, риск"})
        self.assertEqual((n["book_title"], n["tags"]), ("Торговля в зоне", ["психология", "риск"]))
        notes.update_note(self.conn, n["id"], {"pinned": True})
        self.assertTrue(notes.get_note(self.conn, n["id"])["pinned"])
        self.assertEqual(len(notes.list_notes(self.conn, q="ВЕРОЯТНОСТ")), 1)   # кириллица без учёта регистра
        self.assertEqual(len(notes.list_notes(self.conn, tag="риск")), 1)
        self.assertEqual(len(notes.list_notes(self.conn, category="market")), 0)
        done = notes.save_book(self.conn, {"status": "done"}, b["id"])
        self.assertEqual((done["current_page"], done["progress_pct"], done["notes_count"]), (240, 100, 1))
        notes.delete_book(self.conn, b["id"])
        self.assertIsNone(notes.get_note(self.conn, n["id"])["book_id"])    # заметка осталась
        with self.assertRaises(repo.ValidationError):
            notes.create_note(self.conn, {"category": "nope"})

    def test_settings(self):
        from tradejournal import settings
        self.assertTrue(settings.get(self.conn, "news_enabled"))
        settings.save(self.conn, {"news_currencies": ["USD"], "unknown_key": 1})
        cfg = settings.get_all(self.conn)
        self.assertEqual(cfg["news_currencies"], ["USD"])
        self.assertNotIn("unknown_key", cfg)

    def test_calendar_and_feed_offline(self):
        from unittest import mock
        from tradejournal import news
        cal = json.dumps([
            {"title": "Core CPI m/m", "country": "USD", "date": "2026-11-25T08:30:00-05:00", "impact": "High", "forecast": "0.3%", "previous": "0.2%"},
            {"title": "ADP Non-Farm Employment Change", "country": "USD", "date": "2026-11-26T08:15:00-05:00", "impact": "Medium", "forecast": "", "previous": "40K"},
            {"title": "Bank Holiday", "country": "JPY", "date": "2026-11-24T00:00:00-05:00", "impact": "Holiday"},
        ]).encode()
        rss = b"""<?xml version="1.0"?><rss version="2.0"><channel>
          <item><title>Fed holds rate steady</title><link>https://ex.com/a</link><pubDate>Wed, 25 Nov 2026 18:00:00 GMT</pubDate><description>&lt;p&gt;Powell said&lt;/p&gt;</description></item>
          <item><title>Corporate earnings beat</title><link>https://ex.com/b</link><pubDate>Wed, 25 Nov 2026 17:00:00 GMT</pubDate></item>
          <item><title>Bad link</title><link>javascript:alert(1)</link></item>
        </channel></rss>"""
        news._cache.clear()
        with mock.patch.object(news, "_fetch", side_effect=lambda url, timeout=12: cal if "faireconomy" in url else rss):
            self.assertEqual(news.refresh_calendar(self.conn)["count"], 3)
            ev = news.events(self.conn, "2026-11-23", "2026-11-29", "Medium", ["USD"])
            self.assertEqual([e["title_ru"] for e in ev],
                             ["Базовый индекс потребительских цен (CPI) (м/м)", "Занятость ADP"])
            local = news._local("2026-11-25T08:30:00-05:00")
            self.assertEqual(ev[0]["event_time"], local)
            near = news.events_near(self.conn, local, 30, "High")
            self.assertEqual(len(near), 1)
            feed = news.feed_items(self.conn)
        titles = {i["title"]: i for i in feed["items"]}
        self.assertEqual(set(titles), {"Fed holds rate steady", "Corporate earnings beat"})  # без javascript:-ссылок
        self.assertTrue(titles["Fed holds rate steady"]["important"])
        self.assertFalse(titles["Corporate earnings beat"]["important"])          # «rate» не внутри «Corporate»
        self.assertEqual(titles["Fed holds rate steady"]["summary"], "Powell said")


class RModeTests(unittest.TestCase):
    """Режим R: R считается по ценам без объёма, статистика — в R."""

    def test_r_without_quantity(self):
        conn = db.connect(Path(_TMP) / "rmode.db")
        long_ = repo.get_trade(conn, repo.create_trade(conn, sample(quantity="", fees="", exit_price="110", stop_loss="95")))
        short = repo.get_trade(conn, repo.create_trade(conn, sample(quantity="", fees="", direction="short", exit_price="105", stop_loss="102")))
        be = repo.get_trade(conn, repo.create_trade(conn, sample(quantity="", fees="", exit_price="100")))
        nostop = repo.get_trade(conn, repo.create_trade(conn, sample(quantity="", fees="", stop_loss="")))
        self.assertEqual((long_["pnl"], long_["r_multiple"]), (None, 2.0))       # (110−100)/(100−95)
        self.assertAlmostEqual(short["r_multiple"], -2.5)                        # (100−105)/|100−102|
        self.assertEqual(be["r_multiple"], 0.0)
        self.assertIsNone(nostop["r_multiple"])
        data = analytics.full_stats(repo.list_trades(conn), (), unit="r")
        s = data["summary"]
        self.assertEqual((s["trades"], s["net_pnl"], s["closed_without_r"]), (3, -0.5, 1))
        self.assertIsNone(s.get("return_pct"))
        money = analytics.full_stats(repo.list_trades(conn), (), unit="money")["summary"]
        self.assertEqual(money["trades"], 1)                                     # в деньгах — только Б/У (PnL 0)
        conn.close()

    def test_recompute_all(self):
        conn = db.connect(Path(_TMP) / "recompute.db")
        tid = repo.create_trade(conn, sample(quantity="", fees=""))
        with conn:
            conn.execute("UPDATE trades SET r_multiple = NULL WHERE id = ?", (tid,))
        self.assertEqual(repo.recompute_all(conn), 1)
        self.assertEqual(repo.get_trade(conn, tid)["r_multiple"], 2.0)
        self.assertEqual(repo.recompute_all(conn), 0)
        conn.close()


class NumberingDemoTests(unittest.TestCase):
    def test_sequential_numbers_and_demo_cleanup(self):
        conn = db.connect(Path(_TMP) / "numbering.db")
        a = repo.create_trade(conn, sample(opened_at="2026-11-10 10:00", closed_at="2026-11-10 11:00"))
        b = repo.create_trade(conn, sample(opened_at="2026-11-05 10:00", closed_at="2026-11-05 11:00", tags="демо"))
        repo.create_trade(conn, sample(opened_at="2026-11-06 10:00", closed_at="2026-11-06 11:00", tags="Демо, тренд"))
        self.assertEqual(repo.get_trade(conn, b)["no"], 1)                     # самая ранняя — №1
        self.assertEqual(repo.meta(conn)["demo_count"], 2)
        self.assertEqual(repo.delete_by_tag(conn, "демо"), 2)
        self.assertEqual(repo.get_trade(conn, a)["no"], 1)                     # после удаления снова №1
        be = repo.get_trade(conn, repo.create_trade(conn, sample(exit_price="100", quantity="", fees="")))
        self.assertEqual(be["pnl"], 0.0)                                       # Б/У без объёма = 0
        conn.close()


class SessionTests(unittest.TestCase):
    """Торговые сессии: время задаётся в UTC и переводится в местное время компьютера."""

    @staticmethod
    def local(utc: str) -> str:
        from datetime import datetime, timezone
        return datetime.fromisoformat(utc).replace(tzinfo=timezone.utc).astimezone().strftime("%Y-%m-%dT%H:%M")

    def test_sessions_with_dst(self):
        from tradejournal import sessions
        cases = {
            "2026-11-25T03:00": "asia",            # Токио 12:00
            "2026-11-25T08:30": "asia_london",     # Лондон 08:30 (GMT), Токио 17:30
            "2026-11-25T11:00": "london",
            "2026-11-25T12:30": "london",          # зимой Нью-Йорк = UTC−5 → откроется только в 13:00 UTC
            "2026-11-25T13:00": "london_newyork",
            "2026-11-25T18:00": "newyork",
            "2026-07-15T12:30": "london_newyork",  # летом Нью-Йорк = UTC−4 → открыт уже с 12:00 UTC
            "2026-11-28T12:00": "weekend",         # суббота
        }
        for utc, expected in cases.items():
            self.assertEqual(sessions.session_of(self.local(utc))[0], expected, utc)

    def test_session_filter_and_group(self):
        conn = db.connect(Path(_TMP) / "sessions.db")
        repo.create_trade(conn, sample(opened_at=self.local("2026-11-24T03:00"), closed_at=self.local("2026-11-24T05:00")))
        repo.create_trade(conn, sample(opened_at=self.local("2026-11-24T15:00"), closed_at=self.local("2026-11-24T16:00"), exit_price="90"))
        trades = repo.list_trades(conn)
        self.assertEqual({t["session_key"] for t in trades}, {"asia", "london_newyork"})
        only = repo.list_trades(conn, repo.Filters.from_mapping({"session": "asia"}))
        self.assertEqual(len(only), 1)
        rows = analytics.group_by(trades, "session")
        self.assertEqual([r["key"] for r in rows], ["Азия (Токио / Сидней)", "Лондон + Нью-Йорк"])
        conn.close()


class ForecastTests(unittest.TestCase):
    def setUp(self):
        self.conn = db.connect(":memory:")
        self.addCleanup(self.conn.close)
        self.draft = dict(symbol="AUDUSD", direction="long", opened_at="2021-01-02T09:00")

    def seed(self, n=20):
        return [repo.create_trade(self.conn, sample(
            symbol="AUDUSD" if i % 2 else "USDCAD", pnl=1 if i % 2 else -1,
            opened_at=f"2020-01-{i+1:02d}T09:00", closed_at=f"2020-01-{i+1:02d}T10:00"))
            for i in range(n)]

    def test_features_use_only_information_at_entry(self):
        clean = dict(self.draft, entry_price=100, stop_loss=99, take_profit=103)
        noisy = dict(clean, tags=["W"], imported_outcome="W", exit_price=103,
                     notes="выигрыш", setup="закрыл", pnl=20, rating=5, r_multiple=3,
                     mistakes=["ранний выход"], followed_plan=1, closed_at="2021-02-02T10:00")
        self.assertEqual(forecast.features(clean), forecast.features(noisy))
        self.assertEqual(forecast.features(clean)["rr"], "от 3R")
        self.assertNotIn("rr", forecast.features(dict(clean, direction="short")))

    def test_fit_and_corrections(self):
        ids = self.seed(19)
        self.assertIsNone(forecast.forecast(self.conn, self.draft)["probabilities"])
        repo.create_trade(self.conn, sample(opened_at="2020-01-20", closed_at="2020-01-21", pnl=0))
        first = forecast.forecast(self.conn, self.draft)
        p = first["probabilities"]
        self.assertAlmostEqual(sum(p.values()), 1)
        self.assertGreater(min(p.values()), 0)
        self.assertGreater(p["W"], forecast.forecast(self.conn, dict(self.draft, symbol="USDCAD"))["probabilities"]["W"])
        self.assertEqual(first["counts"], dict(W=9, L=10, D=1))
        repo.update_trade(self.conn, ids[1], {"pnl": -1})
        self.assertLess(forecast.forecast(self.conn, self.draft)["probabilities"]["W"], p["W"])
        repo.delete_trade(self.conn, ids[1])
        self.assertEqual(forecast.forecast(self.conn, self.draft)["n"], 19)

    def test_cutoff_import_and_exclusions(self):
        for day in ("01", "02"):
            tid = repo.create_trade(self.conn, dict(self.draft, opened_at=f"2021-01-{day}T08:00"))
            with self.conn:
                self.conn.execute("UPDATE trades SET status='closed',imported_outcome='W' WHERE id=?", (tid,))
        self.assertEqual(forecast.forecast(self.conn, self.draft)["counts"]["W"], 1)
        for extra in (dict(status="open"), dict(tags="ДЕМО"), dict(quantity=None, stop_loss=None),
                      dict(closed_at=self.draft["opened_at"]), dict(closed_at="2021-01-03T11:00")):
            data = sample(opened_at="2021-01-01T04:00", closed_at="2021-01-01T07:00")
            repo.create_trade(self.conn, data | extra)
        d = forecast.forecast(self.conn, self.draft)
        self.assertEqual((d["n"], d["unknown_close"]), (1, 1))
        future = forecast.forecast(self.conn, dict(self.draft, opened_at="2021-02-01"), now="2021-01-02T09:00")
        self.assertEqual(future["n"], 1)

    def test_walk_forward_overlapping_trades(self):
        self.seed()
        # У второй сделки в момент входа не было результата первой.
        first = repo.create_trade(self.conn, dict(self.draft, closed_at="2021-01-02T13:00", pnl=1))
        second = repo.create_trade(self.conn, dict(self.draft, opened_at="2021-01-02T10:00",
                                                    closed_at="2021-01-02T12:00", pnl=-1))
        predictions = [forecast.for_trade(self.conn, repo.get_trade(self.conn, tid)) for tid in (first, second)]
        self.assertEqual([d["n"] for d in predictions], [20, 20])
        self.assertTrue(all(d["captured_at"] is None for d in predictions))
        self.assertEqual(forecast.record(self.conn)["n"], 0)
        test = forecast.forecast(self.conn, dict(self.draft, opened_at="2021-01-03T10:00"), evaluate=True)
        self.assertEqual(test["history"]["n"], 2)
        a, b = [d["probabilities"]["W"] for d in predictions]
        self.assertAlmostEqual(test["history"]["model"], ((1-a)**2 + b**2) / 2)

    def test_saved_prediction_immutable_and_scored_only_after_capture(self):
        from unittest.mock import patch
        self.seed()
        with patch.object(repo, "_now", return_value="2021-01-02T09:00:23"):
            tid = repo.create_trade(self.conn, self.draft)
            repo.create_trade(self.conn, self.draft | {"tags": ["демо"]})
        first = forecast.for_trade(self.conn, repo.get_trade(self.conn, tid))
        self.assertEqual(first["captured_at"], "2021-01-02T09:00:23")
        self.assertEqual(forecast.record(self.conn)["n"], 1)
        self.assertEqual(forecast.record(self.conn)["score"]["n"], 0)
        repo.update_trade(self.conn, tid, dict(status="closed", pnl=-1, closed_at="2021-01-02T09:00"))
        self.assertEqual(forecast.record(self.conn)["score"]["n"], 0)
        repo.update_trade(self.conn, tid, dict(closed_at="2021-01-02T09:15", strategy="Новая"))
        last = forecast.for_trade(self.conn, repo.get_trade(self.conn, tid))
        self.assertEqual(last, dict(first, actual="L"))
        self.assertAlmostEqual(forecast.record(self.conn)["score"]["model"], first["probabilities"]["W"]**2)
        self.assertEqual(forecast.forecast(self.conn, self.draft | {"opened_at": "2021-01-03"})["n"], 21)
        repo.delete_trade(self.conn, tid)
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM trade_forecasts").fetchone()[0], 0)


class CliTests(unittest.TestCase):
    """Основные команды CLI отрабатывают без ошибок (ими пользуется Claude для анализа)."""

    def test_commands(self):
        import contextlib
        import io
        from tradejournal import cli, config
        config.set_data_dir(Path(_TMP) / "cli_data")
        conn = db.connect()
        repo.create_trade(conn, sample(strategy="Пробой", rules_checked=["a"], rules_total=2))
        conn.close()
        commands = [["list"], ["show", "1"], ["stats", "--group-by", ",".join(analytics.GROUPINGS)],
                    ["report", "--notes"], ["playbook"], ["accounts"], ["notes"], ["books"],
                    ["news", "--impact", "High"], ["meta"], ["export", "--format", "json"]]
        for cmd in commands:
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                cli.main(cmd)
            self.assertTrue(buf.getvalue(), cmd)
        config.set_data_dir(_TMP)


class ApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from http.server import ThreadingHTTPServer
        cls.original_dir = config.DATA_DIR
        cls.original_conn = server._conn
        config.set_data_dir(Path(_TMP) / "api_data")
        if not config.DB_PATH.is_relative_to(Path(_TMP).resolve()):
            raise RuntimeError("API tests require an isolated database")
        server._conn = db.connect(config.DB_PATH)
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        cls.base = f"http://127.0.0.1:{cls.httpd.server_address[1]}"
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        server._conn.close()
        server._conn = cls.original_conn
        config.set_data_dir(cls.original_dir)

    def call(self, method, path, body=None):
        req = urllib.request.Request(self.base + path, method=method,
                                     data=json.dumps(body).encode() if body is not None else None,
                                     headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req) as r:
                return r.status, json.loads(r.read() or b"null")
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b"null")

    def test_flow(self):
        st, t = self.call("POST", "/api/trades", sample())
        self.assertEqual(st, 201)
        st, shot = self.call("POST", f"/api/trades/{t['id']}/screenshots",
                             {"data": "data:image/png;base64," + base64.b64encode(PNG_1PX).decode(), "kind": "entry"})
        self.assertEqual(st, 201)
        with urllib.request.urlopen(self.base + shot["url"]) as r:
            self.assertEqual(r.read(), PNG_1PX)
        st, data = self.call("GET", "/api/stats?date_from=2026-11-01")
        self.assertEqual(st, 200)
        self.assertGreaterEqual(data["summary"]["trades"], 1)
        st, err = self.call("POST", "/api/trades", sample(symbol=""))
        self.assertEqual(st, 400)
        self.assertIn("инструмент", err["error"])
        st, _ = self.call("GET", "/shots/..%2F..%2Fjournal.db")
        self.assertEqual(st, 404)
        st, _ = self.call("DELETE", f"/api/trades/{t['id']}")
        self.assertEqual(st, 200)
        st, _ = self.call("GET", f"/api/trades/{t['id']}")
        self.assertEqual(st, 404)

    def test_playbook_and_accounts_api(self):
        st, strat = self.call("POST", "/api/strategies", {"name": "API-стратегия", "rules": "a\nb"})
        self.assertEqual((st, strat["rules"]), (201, ["a", "b"]))
        st, _ = self.call("PUT", f"/api/strategies/{strat['id']}", {"name": "API-стратегия", "rules": "a"})
        self.assertEqual(st, 200)
        st, acc = self.call("POST", "/api/accounts", {"name": "Счёт API", "starting_balance": "500"})
        self.assertEqual((st, acc["balance"]), (201, 500.0))
        st, _ = self.call("DELETE", "/api/accounts/" + urllib.parse.quote("Счёт API"))
        self.assertEqual(st, 200)
        st, data = self.call("GET", "/api/stats?groups=rules")
        self.assertIn("rules", data["groups"])
        self.assertIn("daily", data["summary"]) if data["summary"]["trades"] else None

    def test_notes_api(self):
        st, n = self.call("POST", "/api/notes", {"title": "API", "body": "x", "category": "market"})
        self.assertEqual(st, 201)
        st, n2 = self.call("PUT", f"/api/notes/{n['id']}", {"body": "обновлено"})
        self.assertEqual((st, n2["body"], n2["title"]), (200, "обновлено", "API"))
        st, data = self.call("GET", "/api/notes?q=" + urllib.parse.quote("обнов"))
        self.assertEqual(len(data["notes"]), 1)
        png = "data:image/png;base64," + base64.b64encode(PNG_1PX).decode()
        st, up = self.call("POST", "/api/uploads", {"data": png})
        with urllib.request.urlopen(self.base + up["url"]) as r:
            self.assertEqual(r.read(), PNG_1PX)
        st, _ = self.call("DELETE", f"/api/notes/{n['id']}")
        self.assertEqual(st, 200)
        for path in ("/static/notes.js", "/static/pages.js"):
            with urllib.request.urlopen(self.base + path) as r:
                self.assertEqual(r.status, 200)

    def test_static(self):
        with urllib.request.urlopen(self.base + "/") as r:
            self.assertIn(b"Trading Journal", r.read())
        with urllib.request.urlopen(self.base + "/static/app.js") as r:
            self.assertIn("javascript", r.headers["Content-Type"])

    def test_forecast_api(self):
        count = self.call("GET", "/api/meta")[1]["count"]
        st, d = self.call("POST", "/api/forecast", {"symbol": "EUR/USD", "direction": "long", "detail": True})
        self.assertEqual(st, 200)
        self.assertIn("history", d)
        self.assertIn("record", d)
        self.assertEqual(self.call("GET", "/api/meta")[1]["count"], count)
        self.assertEqual(self.call("POST", "/api/forecast", {"symbol": ""})[0], 400)
        self.assertEqual(self.call("GET", "/api/trades/999999/forecast")[0], 404)


if __name__ == "__main__":
    unittest.main()
