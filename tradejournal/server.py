"""Локальный веб-сервер: JSON API + статический интерфейс.

Слушает только 127.0.0.1 — журнал доступен лишь с этого компьютера.
"""
from __future__ import annotations

import base64
import binascii
import csv
import io
import json
import mimetypes
import os
import re
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser
from datetime import datetime
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

from . import analytics, backtest, config, db, forecast, news, notes, repository as repo, settings, technical

_lock = threading.Lock()   # SQLite-соединение одно на процесс — пишем последовательно
_conn = None
_last_request = time.monotonic()   # для авто-остановки в режиме приложения
_httpd: ThreadingHTTPServer | None = None

EXPORT_COLUMNS = (
    "no", "id", "symbol", "market", "account", "direction", "status", "opened_at", "closed_at", "session",
    "exit_estimated",
    "entry_price", "exit_price", "quantity", "stop_loss", "take_profit", "fees", "pnl",
    "risk_amount", "r_multiple", "strategy", "timeframe", "rating", "followed_plan",
    "tags", "mistakes", "rules_checked", "rules_total", "setup", "exit_reason", "emotions", "lessons", "notes",
)


def conn():
    global _conn
    if _conn is None:
        _conn = db.connect()
    return _conn


class HttpError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status, self.message = status, message


ROUTES: list[tuple[str, re.Pattern, str]] = []


NO_LOCK: set[str] = set()


def route(method: str, pattern: str, lock: bool = True):
    def deco(fn):
        ROUTES.append((method, re.compile(f"^{pattern}$"), fn.__name__))
        if not lock:
            NO_LOCK.add(fn.__name__)
        return fn
    return deco


class Handler(BaseHTTPRequestHandler):
    server_version = f"TradingJournal/{config.VERSION}"

    # ------------------------------------------------------------------ utils
    def log_message(self, fmt, *args):  # тише стандартного вывода
        if not self.path.startswith(("/static", "/shots")):
            super().log_message(fmt, *args)

    def _send(self, status: int, body: bytes, ctype: str, extra: dict | None = None):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, data, status: int = 200):
        body = json.dumps(data, ensure_ascii=False, default=str).encode("utf-8")
        self._send(status, body, "application/json; charset=utf-8", {"Cache-Control": "no-store"})

    def _body(self) -> dict:
        length = int(self.headers.get("Content-Length") or 0)
        if length > config.MAX_UPLOAD_BYTES * 1.4:
            raise HttpError(413, "Слишком большой запрос")
        raw = self.rfile.read(length) if length else b""
        if not raw:
            return {}
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise HttpError(400, "Некорректный JSON") from None
        if not isinstance(data, dict):
            raise HttpError(400, "Ожидается JSON-объект")
        return data

    def _query(self) -> dict:
        return {k: v[0] for k, v in parse_qs(urlparse(self.path).query).items()}

    def _dispatch(self, method: str):
        global _last_request
        _last_request = time.monotonic()
        path = urlparse(self.path).path
        try:
            for m, rx, name in ROUTES:
                match = rx.match(path)
                if m == method and match:
                    if name in NO_LOCK:
                        return getattr(self, name)(*match.groups())
                    with _lock:
                        return getattr(self, name)(*match.groups())
            if method in ("GET", "HEAD"):
                return self.static(path)
            raise HttpError(404, "Не найдено")
        except HttpError as e:
            self._json({"error": e.message}, e.status)
        except repo.ValidationError as e:
            self._json({"error": str(e)}, 400)
        except KeyError:
            self._json({"error": "Запись не найдена"}, 404)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as e:  # pragma: no cover — последний рубеж
            self.log_error("Ошибка: %r", e)
            self._json({"error": f"Внутренняя ошибка: {e}"}, 500)

    def do_GET(self): self._dispatch("GET")
    def do_HEAD(self): self._dispatch("GET")
    def do_POST(self): self._dispatch("POST")
    def do_PUT(self): self._dispatch("PUT")
    def do_PATCH(self): self._dispatch("PATCH")
    def do_DELETE(self): self._dispatch("DELETE")

    # ----------------------------------------------------------------- static
    def static(self, path: str):
        if path in ("/", "/index.html"):
            target = config.STATIC_DIR / "index.html"
        elif path.startswith("/static/"):
            target = _safe_join(config.STATIC_DIR, path[len("/static/"):])
        elif path.startswith("/shots/"):
            target = _safe_join(config.SHOTS_DIR, path[len("/shots/"):])
        elif path.startswith("/files/"):
            target = _safe_join(config.DATA_DIR / "files", path[len("/files/"):])
        elif path == "/favicon.ico":
            return self._send(204, b"", "image/x-icon")
        else:
            raise HttpError(404, "Не найдено")
        if target is None or not target.is_file():
            raise HttpError(404, "Файл не найден")
        ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript",):
            ctype += "; charset=utf-8"
        cache = "no-cache" if path.startswith(("/static", "/index")) or path == "/" else "max-age=86400"
        self._send(200, target.read_bytes(), ctype, {"Cache-Control": cache})

    # -------------------------------------------------------------------- API
    @route("GET", r"/api/health")
    def health(self):
        self._json({"ok": True, "app": "TradingJournal", "version": config.VERSION})

    @route("GET", r"/api/meta")
    def get_meta(self):
        self._json(repo.meta(conn()) | {"data_dir": str(config.DATA_DIR), "version": config.VERSION,
                                        "show_money": bool(settings.get(conn(), "show_money"))})

    @route("GET", r"/api/technical", lock=False)
    def technical_sources(self):
        self._json(technical.sources())

    def _market_request(self, handler, maximum=512000):
        if (self.headers.get_content_type() != "application/json" or
                self.headers.get("Sec-Fetch-Site") not in (None, "same-origin", "none")):
            raise HttpError(403, "Запусти анализ из журнала.")
        if int(self.headers.get("Content-Length") or 0) > maximum:
            raise HttpError(413, "Слишком много свечей.")
        try:
            self._json(handler(self._body()))
        except ValueError as exc:
            raise HttpError(400, str(exc)) from None

    @route("POST", r"/api/technical", lock=False)
    def technical_analysis(self):
        self._market_request(technical.analyze)

    @route("POST", r"/api/market/cadjpy", lock=False)
    def market_cadjpy(self):
        self._market_request(backtest.cadjpy, 1024)

    @route("POST", r"/api/backtest", lock=False)
    def backtest_data(self):
        self._market_request(backtest.prepare, 1500000)

    @route("POST", r"/api/forecast")
    def preview_forecast(self):
        body = self._body()
        # Нормализация как при записи, без полей результата и без сохранения.
        fields = ("symbol", "direction", "strategy", "timeframe", "opened_at",
                  "entry_price", "stop_loss", "take_profit")
        draft = {k: body.get(k) for k in fields}
        draft["opened_at"] = draft["opened_at"] or datetime.now().isoformat(timespec="minutes")
        trade = repo.normalize(dict(draft, status="open"))
        detail = body.get("detail") is True
        data = forecast.forecast(conn(), trade, evaluate=detail)
        if detail:
            data["record"] = forecast.record(conn())
        self._json(data)

    @route("GET", r"/api/trades/(\d+)/forecast")
    def trade_forecast(self, trade_id):
        trade = repo.get_trade(conn(), int(trade_id))
        if trade is None:
            raise KeyError(trade_id)
        self._json(forecast.for_trade(conn(), trade))

    @route("GET", r"/api/trades")
    def get_trades(self):
        q = self._query()
        f = repo.Filters.from_mapping(q)
        self._json({"trades": repo.list_trades(conn(), f, order=q.get("order", "desc"))})

    @route("POST", r"/api/trades")
    def post_trade(self):
        trade_id = repo.create_trade(conn(), self._body())
        self._json(repo.get_trade(conn(), trade_id), 201)

    @route("GET", r"/api/trades/(\d+)")
    def get_one(self, trade_id):
        t = repo.get_trade(conn(), int(trade_id))
        if t is None:
            raise KeyError(trade_id)
        self._json(t)

    @route("PUT", r"/api/trades/(\d+)")
    def put_trade(self, trade_id):
        repo.update_trade(conn(), int(trade_id), self._body())
        self._json(repo.get_trade(conn(), int(trade_id)))

    @route("DELETE", r"/api/trades/(\d+)")
    def del_trade(self, trade_id):
        if not repo.delete_trade(conn(), int(trade_id)):
            raise KeyError(trade_id)
        self._json({"ok": True})

    @route("POST", r"/api/trades/(\d+)/screenshots")
    def post_shot(self, trade_id):
        body = self._body()
        data_url = body.get("data") or ""
        m = re.match(r"^data:([\w/+.-]+);base64,(.*)$", data_url, re.S)
        if not m:
            raise HttpError(400, "Ожидается изображение в формате data URL")
        try:
            raw = base64.b64decode(m.group(2), validate=False)
        except (binascii.Error, ValueError):
            raise HttpError(400, "Повреждённые данные изображения") from None
        shot = repo.add_screenshot(conn(), int(trade_id), raw, body.get("kind", "other"), body.get("caption"))
        self._json(shot, 201)

    @route("PATCH", r"/api/screenshots/(\d+)")
    def patch_shot(self, shot_id):
        body = self._body()
        repo.update_screenshot(conn(), int(shot_id), body.get("kind"), body.get("caption"))
        self._json({"ok": True})

    @route("DELETE", r"/api/screenshots/(\d+)")
    def del_shot(self, shot_id):
        if not repo.delete_screenshot(conn(), int(shot_id)):
            raise KeyError(shot_id)
        self._json({"ok": True})

    @route("GET", r"/api/stats")
    def get_stats(self):
        q = self._query()
        f = repo.Filters.from_mapping(q)
        trades = repo.list_trades(conn(), f, order="asc")
        groups = [g for g in (q.get("groups") or "strategy,symbol,direction,weekday,hour,session,mistake,tag,holding,rules")
                  .split(",") if g in analytics.GROUPINGS]
        unit = q.get("unit") or ("money" if settings.get(conn(), "show_money") else "r")
        start, currency = repo.period_start_balance(conn(), f)
        self._json(analytics.full_stats(trades, groups, start, unit) | {"currency": currency})

    @route("GET", r"/api/export\.csv")
    def export_csv(self):
        trades = repo.list_trades(conn(), repo.Filters.from_mapping(self._query()), order="asc")
        body = trades_to_csv(trades).encode("utf-8-sig")  # BOM — чтобы Excel открыл кириллицу
        self._send(200, body, "text/csv; charset=utf-8",
                   {"Content-Disposition": 'attachment; filename="trades.csv"'})

    @route("POST", r"/api/backup")
    def post_backup(self):
        path = db.backup(conn())
        self._json({"ok": True, "path": str(path)})

    # ---- счета
    @route("GET", r"/api/accounts")
    def get_accounts(self):
        self._json({"accounts": repo.list_accounts(conn())})

    @route("POST", r"/api/accounts")
    def post_account(self):
        self._json(repo.save_account(conn(), self._body()), 201)

    @route("PUT", r"/api/accounts/([^/]+)")
    def put_account(self, name):
        self._json(repo.save_account(conn(), self._body(), old_name=unquote(name)))

    @route("DELETE", r"/api/accounts/([^/]+)")
    def del_account(self, name):
        if not repo.delete_account(conn(), unquote(name)):
            raise KeyError(name)
        self._json({"ok": True})

    # ---- плейбук стратегий
    @route("GET", r"/api/strategies")
    def get_strategies(self):
        self._json({"strategies": repo.list_strategies(conn())})

    @route("POST", r"/api/strategies")
    def post_strategy(self):
        self._json(repo.save_strategy(conn(), self._body()), 201)

    @route("PUT", r"/api/strategies/(\d+)")
    def put_strategy(self, sid):
        self._json(repo.save_strategy(conn(), self._body(), int(sid)))

    @route("DELETE", r"/api/strategies/(\d+)")
    def del_strategy(self, sid):
        if not repo.delete_strategy(conn(), int(sid)):
            raise KeyError(sid)
        self._json({"ok": True})

    # ---- заметки и библиотека
    @route("GET", r"/api/notes")
    def get_notes(self):
        q = self._query()
        self._json({"notes": notes.list_notes(conn(), q=q.get("q"), category=q.get("category"),
                                              book_id=q.get("book_id"), tag=q.get("tag")),
                    "meta": notes.notes_meta(conn())})

    @route("POST", r"/api/notes")
    def post_note(self):
        self._json(notes.create_note(conn(), self._body()), 201)

    @route("GET", r"/api/notes/(\d+)")
    def get_note(self, nid):
        n = notes.get_note(conn(), int(nid))
        if n is None:
            raise KeyError(nid)
        self._json(n)

    @route("PUT", r"/api/notes/(\d+)")
    def put_note(self, nid):
        self._json(notes.update_note(conn(), int(nid), self._body()))

    @route("DELETE", r"/api/notes/(\d+)")
    def del_note(self, nid):
        if not notes.delete_note(conn(), int(nid)):
            raise KeyError(nid)
        self._json({"ok": True})

    @route("POST", r"/api/uploads")
    def post_upload(self):
        body = self._body()
        m = re.match(r"^data:([\w/+.-]+);base64,(.*)$", body.get("data") or "", re.S)
        if not m:
            raise HttpError(400, "Ожидается изображение в формате data URL")
        self._json(notes.save_upload(base64.b64decode(m.group(2))), 201)

    @route("GET", r"/api/books")
    def get_books(self):
        self._json({"books": notes.list_books(conn())})

    @route("POST", r"/api/books")
    def post_book(self):
        self._json(notes.save_book(conn(), self._body()), 201)

    @route("PUT", r"/api/books/(\d+)")
    def put_book(self, bid):
        self._json(notes.save_book(conn(), self._body(), int(bid)))

    @route("DELETE", r"/api/books/(\d+)")
    def del_book(self, bid):
        if not notes.delete_book(conn(), int(bid)):
            raise KeyError(bid)
        self._json({"ok": True})

    # ---- настройки
    @route("GET", r"/api/settings")
    def get_settings(self):
        self._json(settings.get_all(conn()))

    @route("PUT", r"/api/settings")
    def put_settings(self):
        self._json(settings.save(conn(), self._body()))

    # ---- новости (сеть — без глобальной блокировки, со своим соединением к базе)
    @route("GET", r"/api/news/calendar", lock=False)
    def get_calendar(self):
        q = self._query()
        c = db.connect()
        try:
            cfg = settings.get_all(c)
            status = (news.refresh_calendar(c, force=q.get("force") == "1") if cfg["news_enabled"]
                      else {"ok": False, "error": "Новости отключены в настройках"})
            a, b = news.week_bounds()
            date_from, date_to = q.get("date_from") or a, q.get("date_to") or b
            cur = q.get("currencies")
            currencies = cur.split(",") if cur else cfg["news_currencies"]
            events = news.events(c, date_from, date_to, q.get("min_impact") or "Low", currencies)
        finally:
            c.close()
        self._json({"events": events, "status": status, "date_from": date_from, "date_to": date_to,
                    "currencies": currencies})

    @route("GET", r"/api/news/feed", lock=False)
    def get_feed(self):
        c = db.connect()
        try:
            if not settings.get(c, "news_enabled"):
                return self._json({"items": [], "errors": [], "disabled": True})
            data = news.feed_items(c, force=self._query().get("force") == "1")
        finally:
            c.close()
        self._json(data)

    @route("GET", r"/api/news/events")
    def get_events(self):
        q = self._query()
        if q.get("around"):
            return self._json({"events": news.events_near(conn(), q["around"], int(q.get("minutes") or 60),
                                                          q.get("min_impact") or "High")})
        a, b = news.week_bounds()
        self._json({"events": news.events(conn(), q.get("date_from") or a, q.get("date_to") or b,
                                          q.get("min_impact") or "Medium", None)})

    @route("DELETE", r"/api/demo")
    def del_demo(self):
        self._json({"deleted": repo.delete_by_tag(conn(), "демо")})

    # ---- управление
    @route("POST", r"/api/shutdown")
    def post_shutdown(self):
        self._json({"ok": True})
        if _httpd is not None:
            threading.Thread(target=_httpd.shutdown, daemon=True).start()


def trades_to_csv(trades: list[dict]) -> str:
    buf = io.StringIO()
    w = csv.writer(buf, delimiter=";")
    w.writerow(EXPORT_COLUMNS)
    for t in trades:
        row = []
        for c in EXPORT_COLUMNS:
            v = t.get(c)
            if isinstance(v, list):
                v = ", ".join(v)
            row.append("" if v is None else v)
        w.writerow(row)
    return buf.getvalue()


def _safe_join(base: Path, rel: str) -> Path | None:
    rel = urllib.request.url2pathname(rel)
    target = (base / rel).resolve()
    try:
        target.relative_to(base.resolve())
    except ValueError:
        return None
    return target


def running_version(port: int) -> str | None:
    """Версия уже запущенного журнала на этом порту (None — не запущен)."""
    try:
        with urllib.request.urlopen(f"http://{config.HOST}:{port}/api/health", timeout=1) as r:
            data = json.loads(r.read())
            return str(data.get("version") or "?") if data.get("app") == "TradingJournal" else None
    except Exception:
        return None


def already_running(port: int) -> bool:
    return running_version(port) is not None


def stop_running(port: int, timeout: float = 8.0) -> bool:
    """Попросить запущенный журнал выключиться и дождаться освобождения порта."""
    try:
        req = urllib.request.Request(f"http://{config.HOST}:{port}/api/shutdown", method="POST", data=b"")
        urllib.request.urlopen(req, timeout=2).close()
    except Exception:
        pass
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if not already_running(port):
            time.sleep(0.3)
            return True
        time.sleep(0.2)
    return False


APP_IDLE_TIMEOUT = 180  # сек. без запросов — окно закрыто, сервер выключается


def _browser_candidates() -> list[str]:
    roots = [os.environ.get(k) for k in ("ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA")]
    rels = [r"Microsoft\Edge\Application\msedge.exe", r"Google\Chrome\Application\chrome.exe"]
    return [str(Path(r) / rel) for rel in rels for r in roots if r]


def open_window(url: str, app_mode: bool, wait: bool = False) -> None:
    """В режиме приложения — отдельное окно Edge/Chrome без вкладок и адресной строки, на весь экран.

    wait=True — дождаться окна и развернуть его в этом же потоке (нужно, когда процесс сразу завершается).
    """
    if app_mode:
        for exe in _browser_candidates():
            if Path(exe).is_file():
                from .desktop import existing_windows, maximize_new_window
                before = existing_windows()
                flags = getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
                subprocess.Popen([exe, f"--app={url}", "--start-maximized"], creationflags=flags,
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True)
                # Edge восстанавливает прошлый размер окна-приложения — разворачиваем сами
                if wait:
                    maximize_new_window(before)
                else:
                    threading.Thread(target=maximize_new_window, args=(before,), daemon=True).start()
                return
    webbrowser.open(url)


def _redirect_output_if_windowless() -> None:
    """pythonw.exe не имеет консоли — пишем журнал работы в data/journal.log."""
    if sys.stdout is None or sys.stderr is None:
        config.ensure_dirs()
        log = open(config.DATA_DIR / "journal.log", "a", encoding="utf-8", buffering=1)
        sys.stdout = sys.stdout or log
        sys.stderr = sys.stderr or log


def _idle_watchdog(httpd: ThreadingHTTPServer) -> None:
    while True:
        time.sleep(15)
        if time.monotonic() - _last_request > APP_IDLE_TIMEOUT:
            print("Окно журнала закрыто — сервер остановлен.")
            httpd.shutdown()
            return


def serve(port: int = config.PORT, open_browser: bool = False, app_mode: bool = False) -> None:
    global _httpd
    _redirect_output_if_windowless()
    url = f"http://{config.HOST}:{port}/"
    running = running_version(port)
    if running == config.VERSION:
        print(f"Журнал уже запущен: {url}")
        if open_browser or app_mode:
            open_window(url, app_mode, wait=True)
        return
    if running is not None:
        # запущена другая (старая) версия — перезапускаем, чтобы обновление сразу заработало
        print(f"Запущена версия {running}, перезапуск на {config.VERSION}…")
        if not stop_running(port):
            print("Не удалось остановить старую версию — открываю окно к ней.")
            if open_browser or app_mode:
                open_window(url, app_mode, wait=True)
            return
    made = db.daily_backup(conn())
    if made:
        print(f"Резервная копия: {made}")
    fixed = repo.recompute_all(conn())  # формулы PnL/R могли измениться в новой версии
    if fixed:
        print(f"Пересчитано сделок: {fixed}")
    mimetypes.add_type("application/javascript", ".js")
    mimetypes.add_type("image/webp", ".webp")
    httpd = _httpd = ThreadingHTTPServer((config.HOST, port), Handler)
    httpd.daemon_threads = True
    print(f"Trading Journal {config.VERSION} работает: {url}  ({time.strftime('%Y-%m-%d %H:%M')})")
    print(f"Данные: {config.DATA_DIR}")
    if app_mode:
        threading.Thread(target=_idle_watchdog, args=(httpd,), daemon=True).start()
    else:
        print("Остановить — Ctrl+C или закрыть это окно.")
    if open_browser or app_mode:
        threading.Timer(0.4, lambda: open_window(url, app_mode)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nОстановлено.")
    finally:
        httpd.server_close()
