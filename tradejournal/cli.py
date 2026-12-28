"""Командная строка журнала.

Используется и человеком, и Claude для анализа:
    python tj.py report --from 2026-11-01 --to 2026-11-30
    python tj.py stats --strategy "Пробой" --group-by weekday,hour --json
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

from . import analytics, config, db, news, notes as notes_mod, repository as repo, settings as settings_mod
from .server import EXPORT_COLUMNS, serve, trades_to_csv


# --------------------------------------------------------------------------- #
# Форматирование
# --------------------------------------------------------------------------- #
def fmt(v, nd: int = 2, sign: bool = False) -> str:
    if v is None:
        return "—"
    if isinstance(v, float):
        s = f"{v:,.{nd}f}".replace(",", " ")
        return f"+{s}" if sign and v > 0 else s
    return str(v)


def fnum(v) -> str:
    if v is None:
        return "—"
    return f"{v:.8f}".rstrip("0").rstrip(".") if isinstance(v, float) else str(v)


def md_table(headers: list[str], rows: list[list], align: str | None = None) -> str:
    align = align or "l" * len(headers)
    sep = ["---:" if a == "r" else "---" for a in align]
    lines = ["| " + " | ".join(headers) + " |", "| " + " | ".join(sep) + " |"]
    for r in rows:
        lines.append("| " + " | ".join(str(c).replace("|", "\\|").replace("\n", " ") for c in r) + " |")
    return "\n".join(lines)


def text_table(headers: list[str], rows: list[list], align: str) -> str:
    cells = [[str(c) for c in r] for r in rows]
    widths = [max(len(h), *(len(r[i]) for r in cells)) if cells else len(h) for i, h in enumerate(headers)]
    def line(r):
        return "  ".join(c.rjust(w) if a == "r" else c.ljust(w) for c, w, a in zip(r, widths, align))
    return "\n".join([line(headers), line(["─" * w for w in widths])] + [line(r) for r in cells])


def duration(m) -> str:
    if m is None:
        return "—"
    if m < 60:
        return f"{m:.0f} мин"
    if m < 1440:
        return f"{m // 60:.0f} ч {m % 60:.0f} мин"
    return f"{m // 1440:.0f} д {(m % 1440) // 60:.0f} ч"


SUMMARY_LABELS = [
    ("trades", "Закрытых сделок", None), ("open_trades", "Открытых сделок", None),
    ("wins", "Прибыльных", None), ("losses", "Убыточных", None), ("breakeven", "В ноль", None),
    ("win_rate", "Win rate, %", 1), ("net_pnl", "Чистый PnL", 2), ("gross_profit", "Валовая прибыль", 2),
    ("gross_loss", "Валовой убыток", 2), ("fees", "Комиссии", 2), ("profit_factor", "Profit factor", 2),
    ("avg_win", "Средняя прибыль", 2), ("avg_loss", "Средний убыток", 2), ("payoff_ratio", "Payoff (ср.приб/ср.уб)", 2),
    ("expectancy", "Матожидание на сделку", 2), ("median_pnl", "Медиана PnL", 2),
    ("avg_r", "Средний R", 2), ("total_r", "Сумма R", 2), ("trades_with_r", "Сделок с известным риском", None),
    ("max_drawdown", "Макс. просадка", 2), ("max_drawdown_pct_of_peak", "Просадка от пика прибыли, %", 1),
    ("max_win_streak", "Макс. серия прибыльных", None), ("max_loss_streak", "Макс. серия убыточных", None),
    ("current_streak", "Текущая серия (+W / −L)", None), ("plan_followed_pct", "Следовал плану, %", 1),
    ("avg_rating", "Средняя оценка исполнения", 2),
    ("starting_balance", "Депозит на начало периода", 2), ("ending_balance", "Депозит на конец периода", 2),
    ("return_pct", "Доходность, % к депозиту", 2), ("max_drawdown_pct", "Макс. просадка, % от пика баланса", 2),
    ("avg_risk_pct", "Средний риск на сделку, % депозита", 2), ("max_risk_pct", "Макс. риск на сделку, % депозита", 2),
    ("rules_compliance_pct", "Выполнение правил чек-листа, %", 1), ("trades_with_checklist", "Сделок с чек-листом", None),
    ("trading_days", "Торговых дней", None), ("green_days_pct", "Дней в плюс, %", 1),
]


OPTIONAL_METRICS = {"starting_balance", "ending_balance", "return_pct", "max_drawdown_pct", "avg_risk_pct",
                    "max_risk_pct", "rules_compliance_pct", "plan_followed_pct", "avg_rating",
                    "max_drawdown_pct_of_peak", "payoff_ratio", "avg_win", "avg_loss", "avg_r", "total_r"}


R_LABELS = {"net_pnl": "Сумма R", "gross_profit": "Валовая прибыль, R", "gross_loss": "Валовой убыток, R",
            "avg_win": "Средняя прибыль, R", "avg_loss": "Средний убыток, R", "expectancy": "Матожидание на сделку, R",
            "median_pnl": "Медиана результата, R", "max_drawdown": "Макс. просадка, R"}
R_HIDDEN = {"fees", "avg_r", "total_r", "trades_with_r", "max_drawdown_pct_of_peak"}


def summary_rows(s: dict, unit: str = "money") -> list[list]:
    labels = [(k, R_LABELS.get(k, label) if unit == "r" else label, nd) for k, label, nd in SUMMARY_LABELS
              if not (unit == "r" and k in R_HIDDEN)]
    rows = [[label, fmt(s.get(k), nd) if nd is not None else fmt(s.get(k))] for k, label, nd in labels
            if k in s and not (s.get(k) is None and k in OPTIONAL_METRICS)]
    if "avg_holding_minutes" in s:
        rows.append(["Среднее время в сделке", duration(s["avg_holding_minutes"])])
    if unit == "r" and s.get("closed_without_r"):
        rows.append(["Не учтены (нет результата в R)", s["closed_without_r"]])
    for k, label in (("best_trade", "Лучшая сделка"), ("worst_trade", "Худшая сделка")):
        b = s.get(k)
        if b:
            rows.append([label, f"№{b.get('no')} (id {b['id']}) {b['symbol']} {fmt(b['pnl'], 2, True)} ({(b['date'] or '').replace('T', ' ')})"])
    return rows


def group_rows(rows: list[dict]) -> list[list]:
    return [[re.sub(r"^\d\) ", "", r["key"]), r["trades"], fmt(r["win_rate"], 1), fmt(r["net_pnl"], 2, True), fmt(r["expectancy"], 2, True),
             fmt(r["profit_factor"]) if r["profit_factor"] is not None else "∞", fmt(r["avg_r"], 2, True)] for r in rows]


GROUP_HEADERS = ["Значение", "Сделок", "WR %", "PnL", "Матож.", "PF", "Ср. R"]


def trade_row(t: dict) -> list:
    return [t.get("no") or "", t["id"], (t["closed_at"] or t["opened_at"]).replace("T", " "), t["symbol"], t["direction"],
            t["status"], t.get("strategy") or "—", fnum(t["entry_price"]), fnum(t["exit_price"]),
            fnum(t["quantity"]), fmt(t["pnl"], 2, True), fmt(t["r_multiple"], 2, True),
            t.get("rating") or "—", len(t["screenshots"])]


TRADE_HEADERS = ["№", "id", "Дата", "Инстр.", "Напр.", "Статус", "Стратегия", "Вход", "Выход", "Объём", "PnL", "R", "★", "🖼"]


_NEWS_CONN = None


def _news_around(t: dict) -> list[dict]:
    try:
        return news.events_near(_NEWS_CONN, t["opened_at"], 60, "High") if _NEWS_CONN else []
    except Exception:
        return []


def trade_details_md(t: dict) -> str:
    result = "ОТКРЫТА" if t["status"] == "open" else fmt(t["pnl"], 2, True)
    if t["r_multiple"] is not None:
        result += f" ({fmt(t['r_multiple'], 2, True)}R)"
    head = f"### Сделка №{t.get('no')} (id {t['id']}) · {t['symbol']} {t['direction'].upper()} · {result}"
    facts = [
        f"- Открыта: {t['opened_at'].replace('T', ' ')} → закрыта: {(t['closed_at'] or '—').replace('T', ' ')}"
        f" (в сделке {duration(t['holding_minutes'])}); сессия входа: {t.get('session') or '—'}",
        f"- Вход {fnum(t['entry_price'])}, выход {fnum(t['exit_price'])}, объём {fnum(t['quantity'])}, "
        f"SL {fnum(t['stop_loss'])}, TP {fnum(t['take_profit'])}, комиссии {fnum(t['fees'])}, риск {fmt(t['risk'])}"
        f"{' (PnL введён вручную)' if t['pnl_manual'] else ''}",
        f"- Стратегия: {t.get('strategy') or '—'}; ТФ: {t.get('timeframe') or '—'}; рынок: {t.get('market') or '—'}; "
        f"счёт: {t.get('account') or '—'}",
        f"- Оценка: {t.get('rating') or '—'}/5; следовал плану: {({1: 'да', 0: 'нет'}).get(t.get('followed_plan'), '—')}",
    ]
    if t["tags"]:
        facts.append(f"- Теги: {', '.join(t['tags'])}")
    if t["mistakes"]:
        facts.append(f"- Ошибки: {', '.join(t['mistakes'])}")
    if t.get("rules_total"):
        done = ", ".join(t["rules_checked"]) or "ни одного"
        facts.append(f"- Чек-лист стратегии: выполнено {len(t['rules_checked'])} из {t['rules_total']} ({done})")
    for key, label in (("setup", "Почему открыл"), ("exit_reason", "Причина выхода"), ("emotions", "Эмоции"),
                       ("lessons", "Уроки"), ("notes", "Заметки")):
        if t.get(key):
            body = t[key].strip().replace("\n", "\n  ")
            facts.append(f"- **{label}:** {body}")
    around = _news_around(t)
    if around:
        facts.append("- ⚠ Важные новости ±60 мин от входа: " + "; ".join(
            f"{e['event_time'][11:]} {e['country']} {e['title_ru'] or e['title']}" for e in around))
    for s in t["screenshots"]:
        facts.append(f"- Скриншот ({s['kind']}{': ' + s['caption'] if s['caption'] else ''}): `{s['path']}`")
    return head + "\n" + "\n".join(facts)


# --------------------------------------------------------------------------- #
# Команды
# --------------------------------------------------------------------------- #
def filters_from(args) -> repo.Filters:
    return repo.Filters.from_mapping({
        "date_from": args.date_from, "date_to": args.date_to, "date_field": args.date_field,
        "symbol": args.symbol, "strategy": args.strategy, "direction": args.direction,
        "market": args.market, "account": args.account, "timeframe": args.timeframe,
        "status": args.status, "tag": args.tag, "mistake": args.mistake, "result": args.result,
        "q": args.q, "ids": args.ids, "session": args.session,
    })


def dump_json(data) -> None:
    print(json.dumps(data, ensure_ascii=False, indent=2, default=str))


def cmd_list(args, conn):
    trades = repo.list_trades(conn, filters_from(args), order=args.order, limit=args.limit)
    if args.format == "json":
        return dump_json(trades)
    if args.format == "csv":
        return sys.stdout.write(trades_to_csv(trades))
    if not trades:
        return print("Сделок не найдено.")
    print(text_table(TRADE_HEADERS, [trade_row(t) for t in trades], "rrllllllrrrrrrr"))
    total = sum(t["pnl"] or 0 for t in trades)
    print(f"\nВсего: {len(trades)} · суммарный PnL: {fmt(float(total), 2, True)}")


def cmd_show(args, conn):
    t = repo.get_trade(conn, args.id)
    if t is None:
        sys.exit(f"Сделка #{args.id} не найдена")
    if args.json:
        return dump_json(t)
    print(trade_details_md(t))


def unit_of(args, conn) -> str:
    return "money" if getattr(args, "money", False) or settings_mod.get(conn, "show_money") else "r"


def group_headers(unit: str) -> list[str]:
    return ["Значение", "Сделок", "WR %", "Сумма R", "Матож. R", "PF", "Ср. R"] if unit == "r" else GROUP_HEADERS


def cmd_stats(args, conn):
    f = filters_from(args)
    trades = repo.list_trades(conn, f, order="asc")
    groups = [g.strip() for g in args.group_by.split(",") if g.strip()] if args.group_by else []
    unit = unit_of(args, conn)
    data = analytics.full_stats(trades, groups, repo.period_start_balance(conn, f)[0], unit)
    if not args.curve:
        data["summary"].pop("equity_curve", None)
    if args.json:
        return dump_json({"filters": filters_from(args).describe()} | data)
    print(f"Фильтр: {filters_from(args).describe()}\n")
    print(f"Единицы: {'R (результат относительно риска)' if unit == 'r' else 'деньги'}\n")
    print(text_table(["Метрика", "Значение"], summary_rows(data["summary"], unit), "lr"))
    for g in data["groups"].values():
        print(f"\n{g['title']}")
        print(text_table(group_headers(unit), group_rows(g["rows"]), "lrrrrrr"))


def cmd_report(args, conn):
    f = filters_from(args)
    trades = repo.list_trades(conn, f, order="asc")
    groups = [g.strip() for g in args.group_by.split(",")] if args.group_by else [
        "strategy", "symbol", "direction", "session", "weekday", "hour", "holding", "mistake", "tag", "plan", "rating", "rules"]
    unit = unit_of(args, conn)
    data = analytics.full_stats(trades, groups, repo.period_start_balance(conn, f)[0], unit)
    out = [f"# Отчёт по сделкам\n", f"**Фильтр:** {f.describe()}  ",
           f"**Единицы статистики:** {'R — результат относительно риска (по ценам входа, стопа и выхода)' if unit == 'r' else 'деньги'}  ",
           f"**Записей:** {len(trades)}\n"]
    if not trades:
        out.append("Сделок по фильтру нет.")
        return print("\n".join(out))
    out += ["## Сводка", md_table(["Метрика", "Значение"], summary_rows(data["summary"], unit), "lr"), ""]
    for g in data["groups"].values():
        if g["rows"]:
            out += [f"## По признаку: {g['title']}", md_table(group_headers(unit), group_rows(g["rows"]), "lrrrrrr"), ""]
    used = {(t.get("strategy") or "").casefold() for t in trades}
    playbook = [st for st in repo.list_strategies(conn) if st["name"].casefold() in used]
    if playbook:
        out.append("## Плейбук (правила стратегий из этих сделок)")
        for st in playbook:
            out.append(f"### {st['name']}")
            if st["description"]:
                out.append(st["description"])
            out += [f"{i}. {r}" for i, r in enumerate(st["rules"], 1)] + [""]
    out += ["## Список сделок", md_table(TRADE_HEADERS, [trade_row(t) for t in trades], "rrllllllrrrrrrr"), ""]
    if not args.no_details:
        out.append("## Журнал (описания сделок)")
        out += [trade_details_md(t) + "\n" for t in trades]
    if args.notes:
        period_notes = notes_mod.list_notes(conn, date_from=f.date_from, date_to=f.date_to)
        if period_notes:
            out.append("## Заметки трейдера за период")
            out += [note_md(n) + "\n" for n in period_notes]
    text = "\n".join(out)
    if args.output:
        Path(args.output).write_text(text, encoding="utf-8")
        print(f"Отчёт сохранён: {Path(args.output).resolve()}")
    else:
        print(text)


TRADE_ARGS = [
    ("symbol", "Инструмент"), ("direction", "long/short"), ("status", "open/closed"),
    ("market", "Рынок"), ("account", "Счёт/биржа"), ("opened_at", "Время открытия"),
    ("closed_at", "Время закрытия"), ("entry_price", "Цена входа"), ("exit_price", "Цена выхода"),
    ("quantity", "Объём"), ("stop_loss", "Стоп"), ("take_profit", "Тейк"), ("fees", "Комиссии"),
    ("pnl", "PnL вручную"), ("risk_amount", "Риск в деньгах"), ("strategy", "Стратегия"),
    ("timeframe", "Таймфрейм"), ("setup", "Почему открыл"), ("exit_reason", "Причина выхода"),
    ("emotions", "Эмоции"), ("lessons", "Уроки"), ("notes", "Заметки"), ("rating", "Оценка 1–5"),
    ("followed_plan", "да/нет"), ("tags", "Теги через запятую"), ("mistakes", "Ошибки через запятую"),
    ("rules_checked", "Выполненные правила через запятую"), ("rules_total", "Всего правил в чек-листе"),
]


def _trade_payload(args) -> dict:
    return {k: getattr(args, k) for k, _ in TRADE_ARGS if getattr(args, k) is not None}


def cmd_add(args, conn):
    trade_id = repo.create_trade(conn, _trade_payload(args))
    for path in args.screenshot or []:
        repo.add_screenshot_file(conn, trade_id, Path(path), "other")
    print(f"Сделка #{trade_id} записана.")
    print(trade_details_md(repo.get_trade(conn, trade_id)))


def cmd_edit(args, conn):
    payload = _trade_payload(args)
    if not payload:
        sys.exit("Нечего менять: укажите хотя бы одно поле, например --lessons \"...\"")
    repo.update_trade(conn, args.id, payload)
    print(f"Сделка #{args.id} обновлена.")
    print(trade_details_md(repo.get_trade(conn, args.id)))


def cmd_delete(args, conn):
    t = repo.get_trade(conn, args.id)
    if t is None:
        sys.exit(f"Сделка #{args.id} не найдена")
    if not args.yes:
        sys.exit(f"Удаление #{t['id']} {t['symbol']} необратимо. Повторите команду с флагом --yes.")
    db.backup(conn)
    repo.delete_trade(conn, args.id)
    print(f"Сделка #{args.id} удалена (перед удалением сделана резервная копия базы).")


def cmd_attach(args, conn):
    shot = repo.add_screenshot_file(conn, args.id, Path(args.path), args.kind, args.caption)
    print(f"Скриншот добавлен: {shot['path']}")


def cmd_export(args, conn):
    trades = repo.list_trades(conn, filters_from(args), order="asc")
    text = trades_to_csv(trades) if args.format == "csv" else json.dumps(trades, ensure_ascii=False, indent=2, default=str)
    if args.output:
        Path(args.output).write_text(text, encoding="utf-8-sig" if args.format == "csv" else "utf-8")
        print(f"Экспортировано {len(trades)} сделок: {Path(args.output).resolve()}")
    else:
        sys.stdout.write(text)


def cmd_meta(args, conn):
    dump_json(repo.meta(conn) | {"data_dir": str(config.DATA_DIR), "db": str(config.DB_PATH),
                                 "groupings": list(analytics.GROUPINGS), "csv_columns": EXPORT_COLUMNS})


def cmd_backup(args, conn):
    print(f"Резервная копия: {db.backup(conn)}")


def note_md(n: dict) -> str:
    meta = [n["category_title"], n["created_at"][:10]]
    if n.get("book_title"):
        meta.append(f"книга «{n['book_title']}»")
    if n["tags"]:
        meta.append("теги: " + ", ".join(n["tags"]))
    return f"### Заметка #{n['id']}: {n['title'] or 'Без названия'}\n*{' · '.join(meta)}*\n\n{n['body'].strip()}"


def cmd_notes(args, conn):
    if args.action == "show":
        if not args.id:
            sys.exit("Укажите номер заметки: tj notes show 5")
        n = notes_mod.get_note(conn, args.id)
        if n is None:
            sys.exit(f"Заметка #{args.id} не найдена")
        return dump_json(n) if args.json else print(note_md(n))
    if args.action == "add":
        n = notes_mod.create_note(conn, {"title": args.title, "body": args.body or "", "category": args.category or "idea",
                                         "tags": args.tags, "book_id": args.book})
        return print(f"Заметка #{n['id']} создана.")
    items = notes_mod.list_notes(conn, q=args.q, category=args.category, book_id=args.book,
                                 date_from=args.date_from, date_to=args.date_to)
    if args.json:
        return dump_json(items)
    if args.full:
        return print("\n\n".join(note_md(n) for n in items) or "Заметок нет.")
    if not items:
        return print("Заметок нет.")
    print(text_table(["#", "Изменена", "Категория", "Книга", "Название"],
                     [[n["id"], n["updated_at"][:16].replace("T", " "), n["category_title"], n.get("book_title") or "",
                       (n["title"] or "Без названия")[:60]] for n in items], "lllll"))


def cmd_books(args, conn):
    books = notes_mod.list_books(conn)
    if args.json:
        return dump_json(books)
    if not books:
        return print("Библиотека пуста.")
    for b in books:
        prog = f"{b['progress_pct']}%" if b["progress_pct"] is not None else "—"
        print(f"#{b['id']} «{b['title']}» — {b['author'] or 'автор не указан'} · {b['status_title']} · {prog}"
              f"{' · ' + '★' * b['rating'] if b['rating'] else ''} · заметок: {b['notes_count']}")
        if b["summary"]:
            print(f"    {b['summary']}")


def cmd_news(args, conn):
    if args.refresh:
        print(news.refresh_calendar(conn, force=True))
    a, b = news.week_bounds()
    events = news.events(conn, args.date_from or a, args.date_to or b, args.impact,
                         args.currencies.split(",") if args.currencies else None)
    if args.json and not args.feed:
        return dump_json(events)
    if not args.feed:
        if not events:
            return print("Событий нет (календарь хранит данные с момента первого открытия страницы «Новости»).")
        return print(text_table(["Время", "Вал.", "Важн.", "Событие", "Прогноз", "Пред."],
                                [[e["event_time"].replace("T", " "), e["country"], e["impact"] or "",
                                  (e["title_ru"] or e["title"])[:55], e["forecast"] or "—", e["previous"] or "—"]
                                 for e in events], "lllllr"))
    data = news.feed_items(conn, force=args.refresh)
    items = [i for i in data["items"] if i["important"]] if args.important else data["items"]
    if args.json:
        return dump_json(items[: args.limit])
    for it in items[: args.limit]:
        print(f"{(it['published'] or '')[:16].replace('T', ' ')}  [{it['source']}]{' !' if it['important'] else ''}  {it['title']}\n    {it['link']}")


def cmd_serve(args, conn):
    conn.close()
    serve(args.port, open_browser=args.open)


def cmd_app(args, conn):
    conn.close()
    serve(args.port, app_mode=True)


def cmd_install(args, conn):
    from .desktop import install
    for path in install(desktop=not args.no_desktop, start_menu=not args.no_start_menu):
        print(f"Ярлык создан: {path}")


def cmd_playbook(args, conn):
    strategies = repo.list_strategies(conn)
    groups = {r["key"].casefold(): r for r in analytics.group_by(repo.list_trades(conn), "strategy")}
    if args.json:
        return dump_json([st | {"stats": groups.get(st["name"].casefold())} for st in strategies])
    if not strategies:
        return print("Плейбук пуст. Стратегии добавляются на странице «Плейбук» в журнале.")
    for st in strategies:
        g = groups.get(st["name"].casefold())
        print(f"## {st['name']}{'' if st['active'] else ' (архив)'}")
        if st["description"]:
            print(st["description"])
        for i, r in enumerate(st["rules"], 1):
            print(f"  {i}. {r}")
        if g:
            print(f"  → {g['trades']} сд., WR {fmt(g['win_rate'], 1)}%, PnL {fmt(g['net_pnl'], 2, True)}, "
                  f"PF {fmt(g['profit_factor'])}, ср. R {fmt(g['avg_r'], 2, True)}")
        print()


def cmd_accounts(args, conn):
    if args.action == "set":
        if not args.name:
            sys.exit("Укажите название счёта: tj accounts set Bybit --balance 1000")
        acc = repo.save_account(conn, {"name": args.name, "starting_balance": args.balance, "currency": args.currency})
        print(f"Счёт сохранён: {acc['name']} — депозит {fmt(acc['starting_balance'])} {acc['currency']}")
        return
    accounts = repo.list_accounts(conn)
    if args.json:
        return dump_json(accounts)
    if not accounts:
        return print("Счетов нет. Добавьте: python tj.py accounts set Bybit --balance 1000")
    print(text_table(["Счёт", "Валюта", "Депозит", "PnL", "Баланс", "Сделок"],
                     [[a["name"], a["currency"], fmt(a["starting_balance"]), fmt(float(a["realized_pnl"]), 2, True),
                       fmt(a["balance"]), a["trades"]] for a in accounts], "llrrrr"))


# --------------------------------------------------------------------------- #
# Парсер
# --------------------------------------------------------------------------- #
def add_filter_args(p: argparse.ArgumentParser) -> None:
    g = p.add_argument_group("фильтры")
    g.add_argument("--from", dest="date_from", metavar="ГГГГ-ММ-ДД", help="с даты (включительно)")
    g.add_argument("--to", dest="date_to", metavar="ГГГГ-ММ-ДД", help="по дату (включительно)")
    g.add_argument("--date-field", default="trade", choices=["trade", "opened", "closed"],
                   help="по какой дате фильтровать: trade = закрытия (для открытых — открытия)")
    for name in ("symbol", "strategy", "market", "account", "timeframe", "tag", "mistake"):
        g.add_argument(f"--{name}")
    g.add_argument("--direction", choices=["long", "short"])
    g.add_argument("--status", choices=["open", "closed"])
    g.add_argument("--result", choices=["win", "loss", "breakeven"])
    g.add_argument("--q", help="поиск по тексту описаний")
    g.add_argument("--ids", help="конкретные сделки: 3,5,8")
    g.add_argument("--session", choices=["asia", "asia_london", "london", "london_newyork", "newyork", "off", "weekend"],
                   help="торговая сессия входа")


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="tj", description="Trading Journal — дневник трейдера")
    p.add_argument("--version", action="version", version=config.VERSION)
    p.add_argument("--data-dir", help="папка с данными (по умолчанию ./data)")
    sub = p.add_subparsers(dest="cmd", required=True, metavar="команда")

    s = sub.add_parser("serve", help="запустить веб-интерфейс")
    s.add_argument("--port", type=int, default=config.PORT)
    s.add_argument("--open", action="store_true", help="открыть браузер")
    s.set_defaults(fn=cmd_serve)

    s = sub.add_parser("list", help="список сделок")
    add_filter_args(s)
    s.add_argument("--format", choices=["table", "json", "csv"], default="table")
    s.add_argument("--order", choices=["asc", "desc"], default="desc")
    s.add_argument("--limit", type=int)
    s.set_defaults(fn=cmd_list)

    s = sub.add_parser("show", help="подробности сделки")
    s.add_argument("id", type=int)
    s.add_argument("--json", action="store_true")
    s.set_defaults(fn=cmd_show)

    s = sub.add_parser("stats", help="статистика")
    add_filter_args(s)
    s.add_argument("--group-by", default="strategy,symbol,direction",
                   help=f"разбивки через запятую: {', '.join(analytics.GROUPINGS)}")
    s.add_argument("--json", action="store_true")
    s.add_argument("--curve", action="store_true", help="включить кривую капитала")
    s.add_argument("--money", action="store_true", help="статистика в деньгах вместо R")
    s.set_defaults(fn=cmd_stats)

    s = sub.add_parser("report", help="полный Markdown-отчёт для анализа (статистика + описания сделок)")
    add_filter_args(s)
    s.add_argument("--group-by", help="свои разбивки через запятую")
    s.add_argument("--no-details", action="store_true", help="без текстовых описаний сделок")
    s.add_argument("--notes", action="store_true", help="добавить заметки трейдера, написанные за период")
    s.add_argument("--money", action="store_true", help="статистика в деньгах вместо R")
    s.add_argument("-o", "--output", help="сохранить в файл")
    s.set_defaults(fn=cmd_report)

    for name, fn, help_ in (("add", cmd_add, "записать сделку"), ("edit", cmd_edit, "изменить поля сделки")):
        s = sub.add_parser(name, help=help_)
        if name == "edit":
            s.add_argument("id", type=int)
        for key, h in TRADE_ARGS:
            s.add_argument(f"--{key.replace('_', '-')}", dest=key, help=h)
        if name == "add":
            s.add_argument("--screenshot", action="append", help="путь к изображению (можно несколько раз)")
        s.set_defaults(fn=fn)

    s = sub.add_parser("delete", help="удалить сделку")
    s.add_argument("id", type=int)
    s.add_argument("--yes", action="store_true", help="подтвердить удаление")
    s.set_defaults(fn=cmd_delete)

    s = sub.add_parser("attach", help="прикрепить скриншот к сделке")
    s.add_argument("id", type=int)
    s.add_argument("path")
    s.add_argument("--kind", choices=["entry", "exit", "other"], default="other")
    s.add_argument("--caption")
    s.set_defaults(fn=cmd_attach)

    s = sub.add_parser("export", help="экспорт в CSV/JSON")
    add_filter_args(s)
    s.add_argument("--format", choices=["csv", "json"], default="csv")
    s.add_argument("-o", "--output")
    s.set_defaults(fn=cmd_export)

    s = sub.add_parser("app", help="запустить как приложение: отдельное окно, без консоли")
    s.add_argument("--port", type=int, default=config.PORT)
    s.set_defaults(fn=cmd_app)

    s = sub.add_parser("install", help="создать ярлыки «Trading Journal» на рабочем столе и в меню «Пуск»")
    s.add_argument("--no-desktop", action="store_true")
    s.add_argument("--no-start-menu", action="store_true")
    s.set_defaults(fn=cmd_install)

    s = sub.add_parser("playbook", help="стратегии из плейбука: описание, правила, статистика")
    s.add_argument("--json", action="store_true")
    s.set_defaults(fn=cmd_playbook)

    s = sub.add_parser("accounts", help="счета и депозиты")
    s.add_argument("action", nargs="?", choices=["list", "set"], default="list")
    s.add_argument("name", nargs="?")
    s.add_argument("--balance", help="начальный депозит")
    s.add_argument("--currency", default="USD")
    s.add_argument("--json", action="store_true")
    s.set_defaults(fn=cmd_accounts)

    s = sub.add_parser("notes", help="заметки трейдера (рынок, идеи, конспекты книг)")
    s.add_argument("action", nargs="?", choices=["list", "show", "add"], default="list")
    s.add_argument("id", nargs="?", type=int)
    s.add_argument("--q", help="поиск по тексту")
    s.add_argument("--category", choices=list(notes_mod.CATEGORIES))
    s.add_argument("--book", type=int, help="id книги")
    s.add_argument("--from", dest="date_from")
    s.add_argument("--to", dest="date_to")
    s.add_argument("--title")
    s.add_argument("--body")
    s.add_argument("--tags")
    s.add_argument("--full", action="store_true", help="вывести полный текст всех найденных заметок")
    s.add_argument("--json", action="store_true")
    s.set_defaults(fn=cmd_notes)

    s = sub.add_parser("books", help="библиотека книг")
    s.add_argument("--json", action="store_true")
    s.set_defaults(fn=cmd_books)

    s = sub.add_parser("news", help="экономический календарь и лента новостей")
    s.add_argument("--from", dest="date_from")
    s.add_argument("--to", dest="date_to")
    s.add_argument("--impact", default="Medium", choices=["Low", "Medium", "High"])
    s.add_argument("--currencies", help="USD,EUR,...")
    s.add_argument("--feed", action="store_true", help="лента заголовков вместо календаря")
    s.add_argument("--important", action="store_true", help="только важные заголовки")
    s.add_argument("--limit", type=int, default=30)
    s.add_argument("--refresh", action="store_true", help="загрузить свежие данные из интернета")
    s.add_argument("--json", action="store_true")
    s.set_defaults(fn=cmd_news)

    sub.add_parser("meta", help="справочник: инструменты, стратегии, теги, пути").set_defaults(fn=cmd_meta)
    sub.add_parser("backup", help="резервная копия базы").set_defaults(fn=cmd_backup)
    sub.add_parser("recompute", help="пересчитать PnL и R всех сделок").set_defaults(
        fn=lambda a, c: print(f"Пересчитано сделок: {repo.recompute_all(c)}"))
    return p


def main(argv: list[str] | None = None) -> None:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")
        except (AttributeError, ValueError):
            pass
    args = build_parser().parse_args(argv)
    if args.data_dir:
        config.set_data_dir(args.data_dir)
    conn = db.connect()
    global _NEWS_CONN
    _NEWS_CONN = conn
    try:
        args.fn(args, conn)
    except repo.ValidationError as e:
        sys.exit(f"Ошибка: {e}")
    except KeyError as e:
        sys.exit(f"Не найдено: {e}")
    except ValueError as e:
        sys.exit(f"Ошибка: {e}")
