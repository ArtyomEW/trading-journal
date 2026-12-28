"""Проверка экрана котировок без доступа к сети и к данным пользователя."""
import json
import sys
import tempfile
import threading
import time
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit
from unittest.mock import patch

from tradejournal import config, db, server

try:
    from playwright.sync_api import sync_playwright
except ImportError:
    sync_playwright = None


@unittest.skipUnless(sync_playwright and sys.platform == "win32", "Для теста интерфейса нужны Playwright и Edge")
class QuotesTest(unittest.TestCase):
    def test_workspace(self):
        if not any(Path(path).is_file() and "msedge" in path for path in server._browser_candidates()):
            self.skipTest("Нет Edge")
        with tempfile.TemporaryDirectory() as tmp:
            original = config.DATA_DIR
            try:
                config.set_data_dir(tmp)
                with patch.object(server, "_conn", db.connect()) as conn:
                    try:
                        self.run_browser(conn)
                    finally:
                        conn.close()
            finally:
                config.set_data_dir(original)

    def run_browser(self, conn):
        with ThreadingHTTPServer(("127.0.0.1", 0), server.Handler) as httpd, sync_playwright() as pw:
            worker = threading.Thread(target=httpd.serve_forever, daemon=True)
            worker.start()
            try:
                base = f"http://127.0.0.1:{httpd.server_port}/"
                browser = pw.chromium.launch(channel="msedge", headless=True)
                page = browser.new_page()
                page.set_default_timeout(5000)

                def offline(route):
                    url = route.request.url
                    if url.startswith(base) and "/api/news" not in url:
                        route.continue_()
                    elif url.startswith("https://api.exchange.coinbase.com/"):
                        end = int(time.time()) // 900 * 900
                        rows = [[end-i*900, 98, 102, 99, 99+i%3, 10] for i in range(260)]
                        route.fulfill(json=rows, headers={"Access-Control-Allow-Origin": "*"})
                    else:
                        route.fulfill(status=200, content_type="text/html", body="<p>Offline</p>")

                def options(slot="main"):
                    src = page.locator(f"#qt-{slot} .qt-view:not([hidden]) iframe").get_attribute("src")
                    url = urlsplit(src)
                    self.assertEqual((url.scheme, url.netloc), ("https", "www.tradingview-widget.com"))
                    return json.loads(unquote(url.fragment))

                page.route("**/*", offline)
                page.goto(base + "#/quotes")
                self.assertEqual(options()["symbol"], "OANDA:XAUUSD")
                self.assertTrue(options()["hide_top_toolbar"])
                self.assertFalse(options()["hide_side_toolbar"])
                self.assertFalse(options()["allow_symbol_change"])
                self.assertFalse(page.is_visible("#qt-times"))
                self.assertEqual(page.locator("#qt-intervals button").all_text_contents(),
                                 "1м 3м 5м 15м 30м 1ч 2ч 4ч Д Н М".split())
                self.assertEqual(page.input_value("#qt-session"), "metal")
                page.click("#qt-clock-toggle")
                page.select_option("#qt-session", "utc")
                self.assertEqual(page.locator("#qt-timers time[datetime]").count(), 11)
                countdown = "#qt-timers [data-tf=M1] strong"
                before = page.inner_text(countdown)
                page.wait_for_function("s => document.querySelector(s[0]).textContent !== s[1]", arg=[countdown, before])
                page.click("#qt-clock-toggle")
                self.assertFalse(page.is_visible("#qt-times"))
                self.assertTrue(page.is_visible("#qt-clock-toggle [role=timer]"))
                initial = page.locator("#qt-main iframe").element_handle().content_frame()
                page.click("#qt-intervals [data-tf=H1]")
                self.assertEqual(options()["interval"], "60")
                self.assertEqual(page.get_attribute("#qt-intervals [data-tf=H1]", "aria-pressed"), "true")
                page.click("#qt-intervals [data-tf=MN1]")
                self.assertEqual(options()["interval"], "M")
                page.click("#qt-intervals [data-tf=M5]")
                self.assertFalse(initial.is_detached())
                page.click('#qt-list [title="OANDA:AUDUSD"]')
                self.assertEqual(options()["symbol"], "OANDA:AUDUSD")
                self.assertEqual(options()["interval"], "5")
                self.assertEqual(page.locator("#qt-main iframe").count(), 3)
                page.click('#qt-list [title="OANDA:XAUUSD"]')
                width = page.locator("#qt-main").bounding_box()["width"]
                page.click("#menu-btn")
                self.assertFalse(page.is_visible("#sidebar"))
                self.assertGreater(page.locator("#qt-main").bounding_box()["width"], width)
                self.assertFalse(initial.is_detached())
                page.reload()
                self.assertEqual(page.get_attribute("#menu-btn", "aria-expanded"), "false")
                self.assertFalse(page.is_visible("#sidebar"))
                page.set_viewport_size({"width":390, "height":840})
                self.assertTrue(page.evaluate("document.body.scrollWidth <= innerWidth"))
                self.assertFalse(page.is_visible("#qt-watch"))
                page.click("#qt-watch-toggle")
                self.assertTrue(page.is_visible("#qt-watch"))
                page.click('#qt-list [title="COINBASE:BTCUSD"]')
                self.assertEqual(page.input_value("#qt-session"), "utc")
                self.assertFalse(page.is_visible("#qt-watch"))
                page.click("#qt-symbol")
                page.fill("#qt-picker input", "XAUUSD")
                page.press("#qt-picker input", "Enter")
                self.assertEqual(options()["symbol"], "OANDA:XAUUSD")
                page.set_viewport_size({"width":320, "height":700})
                self.assertTrue(page.evaluate("""['#qt-intervals','.qt-actions'].every(s=>{
                    const row=document.querySelector(s); return row.scrollWidth <= row.clientWidth;
                })"""))
                page.click("#menu-btn")
                page.wait_for_selector("#sidebar.open")
                page.keyboard.press("Escape")
                self.assertEqual(page.get_attribute("#menu-btn", "aria-expanded"), "false")
                page.click("#menu-btn")
                page.click("#menu-close")
                page.set_viewport_size({"width":1280, "height":720})
                self.assertFalse(page.is_visible("#sidebar"))
                page.click("#menu-btn")
                self.assertTrue(page.is_visible("#sidebar"))
                expected = ("XAUUSD USDCAD GBPUSD USDJPY NZDUSD AUDJPY AUDUSD US30USD EURJPY CADJPY "
                            "AUDCHF GBPAUD BTCUSD EURAUD GBPCAD EURCAD EURGBP AUDCAD EURCHF EURUSD")
                self.assertEqual(page.locator("#qt-list button").all_text_contents()[:20],
                                 expected.replace("US30USD", "US30").split())
                page.click("#qt-native")
                self.assertFalse(options()["hide_top_toolbar"])
                self.assertEqual([v.split(":")[1] for v in options()["watchlist"][:20]], expected.split())
                self.assertIn("OANDA:US30USD", options()["watchlist"])
                page.evaluate("""localStorage.setItem("tj.quotes.v1", JSON.stringify({
                    symbols:["NASDAQ:AAPL","OANDA:AUDUSD"],first:"M15",second:"H1"
                }))""")
                page.reload()
                self.assertEqual(options()["symbol"], "NASDAQ:AAPL")
                self.assertTrue(page.locator('#qt-list [title="OANDA:CADJPY"]').count())
                page.click("#qt-split")
                self.assertEqual(options("second")["interval"], "60")
                frame = page.locator("#qt-main iframe").element_handle().content_frame()
                page.click("#qt-review")
                page.fill("#qt-text", "Мой разбор")
                page.click("#qt-save")
                page.click("#qt-result a")
                page.wait_for_selector("#editor")
                self.assertEqual(conn.execute("SELECT body FROM notes").fetchone()[0], "Мой разбор")
                page.click("[data-nav=quotes]")
                self.assertFalse(frame.is_detached())
                page.click("#qt-config")
                page.fill(".qt-prefs textarea", "XAUUSD, EUR/USD")
                page.select_option(".qt-prefs [name=first]", "M15")
                page.click(".qt-prefs button[type=submit]")
                page.reload()
                self.assertEqual(options()["symbol"], "OANDA:XAUUSD")
                self.assertEqual(options()["interval"], "15")
                self.assertEqual(page.locator("#qt-list button").all_text_contents(), ["XAUUSD", "EURUSD"])
                page.click("#qt-ai")
                page.wait_for_selector("#ta-symbol option[value=BTCUSD]", state="attached")
                self.assertEqual(page.input_value("#ta-symbol"), "XAUUSD")
                self.assertEqual(page.input_value("#ta-tf"), "M15")
                page.click("#qt-intervals [data-tf=H4]")
                self.assertEqual(page.input_value("#ta-tf"), "H4")
                page.click("#qt-intervals [data-tf=M15]")
                self.assertEqual(page.input_value("#ta-tf"), "M15")
                self.assertFalse((config.DATA_DIR / "market.db").exists())
                page.select_option("#ta-symbol", "BTCUSD")
                page.click("#ta-start")
                page.wait_for_selector(".ta-chances")
                self.assertEqual(page.locator(".ta-chances b").count(), 3)
                self.assertIn("BTCUSD", page.inner_text("#ta-result"))
                page.click("#ta-copy")
                self.assertIn("BTCUSD", page.input_value("#qt-text"))
                page.click("#qt-ai")
                page.click('a[href="#/forecast/BTCUSD-M15"]')
                self.assertEqual(page.input_value("#fc-form [name=symbol]"), "BTCUSD")
                self.assertEqual(page.input_value("#fc-form [name=timeframe]"), "M15")
                page.goto(base + "#/backtest/BTCUSD-M15")
                page.wait_for_selector("#bt-chart canvas")
                self.assertIn("закрытие", page.inner_text("#bt-ohlc"))
                self.assertIn("ИИ", page.inner_text("#bt-label"))
                page.select_option("#bt-form [name=strategy]", "manual")
                page.click("#bt-run")
                page.wait_for_selector("#bt-controls")
                page.click("#bt-long")
                self.assertTrue(page.inner_text("#bt-progress").startswith("1 /"))
                self.assertEqual(page.inner_text("#bt-countdown b"), "15:00")
                page.click("#bt-play")
                page.wait_for_function("document.querySelector('#bt-countdown b').textContent !== '15:00'")
                page.wait_for_function("document.querySelector('#bt-progress').textContent.startsWith('2 /')")
                page.click("#bt-play")
                self.assertIn("Пуск", page.inner_text("#bt-play"))
                page.click("#bt-prev")
                self.assertEqual(page.inner_text("#bt-countdown b"), "15:00")
                page.click("#bt-save")
                page.wait_for_selector("#toast.show")
                page.click("#bt-step")
                page.click("#bt-archive")
                page.click(".bt-history [data-open]")
                self.assertTrue(page.inner_text("#bt-progress").startswith("1 /"))
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM trades").fetchone()[0], 0)
                browser.close()
            finally:
                httpd.shutdown()
                worker.join()
