"use strict";
/* Trading Journal — клиентская часть (без сторонних библиотек). */

// ───────────────────────────── helpers ─────────────────────────────
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const app = $("#app");
const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* пустой ответ */ }
  if (!res.ok) throw new Error((data && data.error) || `Ошибка ${res.status}`);
  return data;
}

const nf2 = new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nfAny = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 8 });
const money = (v, sign = true) => v == null ? "—" : (sign && v > 0 ? "+" : "") + nf2.format(v);
const num = (v) => v == null ? "—" : nfAny.format(v);
const exitPrice = (t) => t.exit_estimated
  ? `<span title="Цена рассчитана по входу, стопу и исходному R">≈ ${num(t.exit_price)}</span>`
  : num(t.exit_price);
const pct = (v) => v == null ? "—" : `${nf2.format(v)}%`;
const rr = (v) => v == null ? "—" : `${v > 0 ? "+" : ""}${nf2.format(v)}R`;
/* Результат по умолчанию считается в R. В деньгах — только если включено в Настройках. */
const isR = () => !(state.meta && state.meta.show_money);
const res = (v) => (isR() ? rr(v) : money(v));          // значения статистики (сервер уже считает в нужных единицах)
const tval = (t) => (isR() ? t.r_multiple : t.pnl);    // результат одной сделки
const tradeResult = (t) => t.status === "open" ? "Открыта"
  : tval(t) != null ? res(tval(t)) : esc(t.imported_outcome || "—");
const RES_WORD = () => (isR() ? "R" : "PnL");
const cls = (v) => v > 0 ? "pos" : v < 0 ? "neg" : "";
const dt = (s) => s ? s.replace("T", " ") : "—";
const stars = (n) => n ? `<span class="stars" title="Оценка ${n} из 5">${[1, 2, 3, 4, 5].map((i) => `<i class="${i <= n ? "on" : ""}">★</i>`).join("")}</span>` : "—";
const ratingPill = (n) => n ? `<span class="rate-pill r${n}" title="Оценка исполнения: ${n} из 5">★ ${n}<small>/5</small></span>` : `<span class="faint">—</span>`;
const AV_COLORS = ["#f59e0b", "#3b82f6", "#8b5cf6", "#ec4899", "#10b981", "#ef4444", "#14b8a6", "#6366f1", "#f97316", "#0ea5e9"];
const avatar = (sym, big = false) => {
  const h = [...String(sym)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 3);
  return `<span class="sym-av ${big ? "big" : ""}" style="--c:${AV_COLORS[h % AV_COLORS.length]}">${esc(String(sym).slice(0, 3))}</span>`;
};
const dirPill = (d) => `<span class="dir-pill ${d}">${d === "long" ? "↗ Long" : "↘ Short"}</span>`;
const tradeNo = (t) => `№${t.no ?? t.id}`;
const MONTHS_SHORT = ["янв", "фев", "мар", "апр", "мая", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
const shortDate = (iso) => iso ? `${+iso.slice(8, 10)} ${MONTHS_SHORT[+iso.slice(5, 7) - 1]}${iso.slice(0, 4) !== String(new Date().getFullYear()) ? " " + iso.slice(0, 4) : ""}` : "—";
const dirBadge = (d) => `<span class="badge badge-${d}">${d === "long" ? "LONG" : "SHORT"}</span>`;
const chips = (arr, kind = "") => (arr || []).map((x) => `<span class="chip ${kind}">${esc(x)}</span>`).join("");
function duration(min) {
  if (min == null) return "—";
  if (min < 60) return `${Math.round(min)} мин`;
  if (min < 1440) return `${Math.floor(min / 60)} ч ${Math.round(min % 60)} мин`;
  return `${Math.floor(min / 1440)} д ${Math.round((min % 1440) / 60)} ч`;
}
function toast(msg, isError = false) {
  const el = $("#toast");
  el.textContent = msg;
  el.className = `toast show${isError ? " error" : ""}`;
  clearTimeout(el._t);
  el._t = setTimeout(() => (el.className = "toast"), isError ? 5000 : 2500);
}
const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const nowLocal = () => { const d = new Date(); return `${ymd(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };

// ───────────────────────────── диалог подтверждения ─────────────────────────────
/* Вместо системного окна подтверждения браузера, которое в окне-приложении всплывает вверху экрана.
   Первая строка сообщения — заголовок, остальное — пояснение. Возвращает Promise<boolean>. */
function confirmDialog(message, { ok = "Удалить", cancel = "Отмена", danger = true, icon = "i-trash" } = {}) {
  const [title, ...rest] = String(message).split("\n");
  const body = rest.join("\n").trim();
  return new Promise((resolve) => {
    const dlg = document.createElement("dialog");
    dlg.className = "dialog confirm-dialog";
    dlg.innerHTML = `<form method="dialog" class="confirm-body">
      <div class="confirm-icon ${danger ? "danger" : ""}"><svg class="ico"><use href="#${icon}"/></svg></div>
      <h3>${esc(title)}</h3>${body ? `<p>${esc(body).replace(/\n/g, "<br>")}</p>` : ""}
      <div class="confirm-actions">
        <button type="button" class="btn" data-act="no">${esc(cancel)}</button>
        <button type="submit" class="btn ${danger ? "btn-danger-solid" : "btn-primary"}" data-act="yes">${esc(ok)}</button>
      </div></form>`;
    document.body.appendChild(dlg);
    let result = false;
    const done = () => { dlg.close(); };
    $("[data-act=no]", dlg).onclick = () => { result = false; done(); };
    $("form", dlg).onsubmit = (e) => { e.preventDefault(); result = true; done(); };
    dlg.addEventListener("click", (e) => { if (e.target === dlg) { result = false; done(); } });  // клик по затемнению
    dlg.addEventListener("close", () => { dlg.remove(); resolve(result); });
    dlg.showModal();
    $("[data-act=no]", dlg).focus();
  });
}

// ───────────────────────────── выпадающий список с подсказками ─────────────────────────────
/* Заменяет стандартный <datalist>: тот после выбора значения фильтрует список по нему и
   «не раскрывается». Здесь по клику/фокусу всегда показываются все варианты, при вводе — отфильтрованные. */
function enhanceCombos(root) {
  $$("input[list]", root).forEach((input) => {
    const dl = document.getElementById(input.getAttribute("list"));
    const all = dl ? [...new Set([...dl.options].map((o) => o.value.trim()).filter(Boolean))] : [];
    input.removeAttribute("list");
    input.setAttribute("autocomplete", "off");
    const wrap = document.createElement("div");
    wrap.className = "combo";
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(input);
    const arrow = document.createElement("button");
    arrow.type = "button"; arrow.className = "combo-arrow"; arrow.tabIndex = -1; arrow.title = "Показать варианты";
    arrow.innerHTML = `<svg class="ico" viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>`;
    const menu = document.createElement("div");
    menu.className = "combo-menu"; menu.hidden = true;
    wrap.append(arrow, menu);
    let items = [], sel = -1, filtering = false, picking = false;
    const draw = () => {
      const q = input.value.trim().toLowerCase();
      items = filtering && q ? all.filter((x) => x.toLowerCase().includes(q)) : all;
      if (!items.length) { menu.hidden = true; return; }
      menu.innerHTML = items.map((x, i) => `<div class="combo-item ${i === sel ? "sel" : ""} ${x.toLowerCase() === q ? "cur" : ""}" data-i="${i}">${esc(x)}</div>`).join("");
      menu.hidden = false;
      $(".combo-item.sel", menu)?.scrollIntoView({ block: "nearest" });
    };
    const open = () => { filtering = false; sel = all.findIndex((x) => x.toLowerCase() === input.value.trim().toLowerCase()); draw(); };
    const close = () => { menu.hidden = true; sel = -1; };
    const pick = (x) => {
      picking = true;
      input.value = x;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      picking = false; close();
    };
    input.addEventListener("focus", open);
    input.addEventListener("click", () => { if (menu.hidden) open(); });
    input.addEventListener("input", () => { if (picking) return; filtering = true; sel = -1; draw(); });
    input.addEventListener("blur", () => setTimeout(close, 150));
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (menu.hidden) { open(); return; }
        sel = e.key === "ArrowDown" ? Math.min(items.length - 1, sel + 1) : Math.max(0, sel - 1); draw();
      } else if (e.key === "Enter" && !menu.hidden && sel >= 0) { e.preventDefault(); pick(items[sel]); }
      else if (e.key === "Escape" && !menu.hidden) { e.stopPropagation(); close(); }
    });
    arrow.addEventListener("mousedown", (e) => { e.preventDefault(); if (menu.hidden) { input.focus(); open(); } else close(); });
    menu.addEventListener("mousedown", (e) => {
      e.preventDefault();
      const it = e.target.closest(".combo-item"); if (it) pick(items[+it.dataset.i]);
    });
  });
}

// ───────────────────────────── торговые сессии ─────────────────────────────
const SESSION_NAMES = {
  asia: "Азия (Токио / Сидней)", asia_london: "Азия + Лондон", london: "Лондон (Европа)",
  london_newyork: "Лондон + Нью-Йорк", newyork: "Нью-Йорк (Америка)", newyork_asia: "Нью-Йорк + Азия", off: "Между сессиями", weekend: "Выходные",
};
const SESSION_SHORT = {
  asia: "Азия", asia_london: "Азия+Лондон", london: "Лондон", london_newyork: "Лондон+NY",
  newyork: "Нью-Йорк", newyork_asia: "NY+Азия", off: "Между", weekend: "Выходные",
};
const SESSION_HOURS = { sydney: ["Australia/Sydney", 7, 16], tokyo: ["Asia/Tokyo", 9, 18], london: ["Europe/London", 8, 17], newyork: ["America/New_York", 8, 17] };
function zoneParts(date, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", hour: "numeric", hourCycle: "h23" })
    .formatToParts(date).map((x) => [x.type, x.value]));
  return { wd: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(p.weekday), h: +p.hour };
}
function sessionOf(localIso) {
  if (!localIso) return null;
  const d = new Date(localIso);
  if (isNaN(d)) return null;
  const open = new Set(Object.entries(SESSION_HOURS).filter(([, [tz, a, b]]) => { const z = zoneParts(d, tz); return z.wd < 5 && z.h >= a && z.h < b; }).map(([k]) => k));
  let key;
  if (open.has("london") && open.has("newyork")) key = "london_newyork";
  else if (open.has("newyork")) key = "newyork";
  else if (open.has("london") && (open.has("tokyo") || open.has("sydney"))) key = "asia_london";
  else if (open.has("london")) key = "london";
  else if (open.has("tokyo") || open.has("sydney")) key = "asia";
  else { const ny = zoneParts(d, "America/New_York"); key = ny.wd === 5 || (ny.wd === 4 && ny.h >= 17) || (ny.wd === 6 && ny.h < 17) ? "weekend" : "off"; }
  return key;
}
const sessionBadge = (key) => key ? `<span class="badge badge-session s-${key}">${SESSION_SHORT[key]}</span>` : "";

// ───────────────────────────── state ─────────────────────────────
const state = {
  meta: null,
  filters: Object.assign(
    { period: "all", date_from: "", date_to: "", symbol: "", strategy: "", direction: "", account: "", session: "", q: "" },
    JSON.parse(localStorage.getItem("tj.filters") || "{}"),
  ),
};
const saveFilters = () => localStorage.setItem("tj.filters", JSON.stringify(state.filters));

async function loadMeta() { state.meta = await api("GET", "/api/meta"); }

const PERIODS = {
  all: "Всё время", today: "Сегодня", week: "Эта неделя", month: "Этот месяц",
  d30: "30 дней", d90: "90 дней", year: "Этот год", custom: "Свой период",
};
function periodRange(p) {
  const t = new Date(); const d = new Date(t);
  switch (p) {
    case "today": return [ymd(t), ymd(t)];
    case "week": d.setDate(t.getDate() - ((t.getDay() + 6) % 7)); return [ymd(d), ymd(t)];
    case "month": return [`${t.getFullYear()}-${pad(t.getMonth() + 1)}-01`, ymd(t)];
    case "d30": d.setDate(t.getDate() - 29); return [ymd(d), ymd(t)];
    case "d90": d.setDate(t.getDate() - 89); return [ymd(d), ymd(t)];
    case "year": return [`${t.getFullYear()}-01-01`, ymd(t)];
    default: return ["", ""];
  }
}
function filterQuery(extra = {}) {
  const f = state.filters;
  const [from, to] = f.period === "custom" ? [f.date_from, f.date_to] : periodRange(f.period);
  const q = new URLSearchParams();
  const put = (k, v) => v && q.set(k, v);
  put("date_from", from); put("date_to", to);
  put("symbol", f.symbol); put("strategy", f.strategy); put("direction", f.direction); put("account", f.account); put("session", f.session);
  if (extra.withSearch) put("q", f.q);
  return q.toString();
}

// Плашка «часть сделок скрыта фильтрами» — чтобы сделки не «пропадали» незаметно
const FILTER_DEFAULTS = { period: "all", date_from: "", date_to: "", symbol: "", strategy: "", direction: "", account: "", session: "", q: "" };
function activeFilters({ withSearch = false } = {}) {
  const f = state.filters, out = [];
  if (f.period && f.period !== "all") out.push(f.period === "custom" ? `период ${f.date_from || "…"} — ${f.date_to || "…"}` : `период «${PERIODS[f.period]}»`);
  if (f.symbol) out.push(`инструмент ${f.symbol}`);
  if (f.strategy) out.push(`стратегия «${f.strategy}»`);
  if (f.direction) out.push(f.direction === "long" ? "только Long" : "только Short");
  if (f.session) out.push(`сессия «${SESSION_NAMES[f.session] || f.session}»`);
  if (f.account) out.push(`счёт ${f.account}`);
  if (withSearch && f.q) out.push(`поиск «${f.q}»`);
  return out;
}
function filterNotice(shown, opts = {}) {
  const total = state.meta?.count || 0, act = activeFilters(opts);
  if (!act.length || shown >= total) return "";
  return `<div class="filter-notice"><svg class="ico"><use href="#i-search"/></svg>
    <span>Показано <b>${shown}</b> из <b>${total}</b> сделок — остальные скрыты фильтрами: ${esc(act.join(", "))}.</span>
    <button class="btn btn-sm" onclick="resetFilters()">Сбросить фильтры</button></div>`;
}
function resetFilters() { Object.assign(state.filters, FILTER_DEFAULTS); saveFilters(); route(); }

function filterBar({ withSearch = false } = {}) {
  const f = state.filters, m = state.meta;
  const opts = (list, cur) => list.map((x) => `<option ${x === cur ? "selected" : ""}>${esc(x)}</option>`).join("");
  return `
  <form class="filters" id="filters" onsubmit="return false">
    <label>Период
      <select name="period">${Object.entries(PERIODS).map(([k, v]) =>
        `<option value="${k}" ${k === f.period ? "selected" : ""}>${v}</option>`).join("")}</select></label>
    <label class="custom-range" ${f.period === "custom" ? "" : "hidden"}>С
      <input type="date" name="date_from" value="${esc(f.date_from)}"></label>
    <label class="custom-range" ${f.period === "custom" ? "" : "hidden"}>По
      <input type="date" name="date_to" value="${esc(f.date_to)}"></label>
    <label>Инструмент<select name="symbol"><option value="">Все</option>${opts(m.symbols, f.symbol)}</select></label>
    <label>Стратегия<select name="strategy"><option value="">Все</option>${opts(m.strategies, f.strategy)}</select></label>
    <label>Направление<select name="direction">
      <option value="">Все</option>
      <option value="long" ${f.direction === "long" ? "selected" : ""}>Long</option>
      <option value="short" ${f.direction === "short" ? "selected" : ""}>Short</option></select></label>
    <label>Сессия<select name="session"><option value="">Все</option>${Object.entries(SESSION_NAMES).map(([k, v]) =>
      `<option value="${k}" ${f.session === k ? "selected" : ""}>${v}</option>`).join("")}</select></label>
    ${m.accounts.length ? `<label>Счёт<select name="account"><option value="">Все</option>${opts(m.accounts, f.account)}</select></label>` : ""}
    ${withSearch ? `<label style="flex:1;min-width:200px">Поиск по тексту<input type="search" name="q" value="${esc(f.q)}" placeholder="причина входа, урок, тег…"></label>` : ""}
    <button type="button" class="btn" id="reset-filters">Сбросить</button>
  </form>`;
}
function bindFilterBar(onChange) {
  const form = $("#filters");
  let timer;
  const apply = () => {
    const fd = new FormData(form);
    for (const [k, v] of fd.entries()) state.filters[k] = v;
    $$(".custom-range", form).forEach((el) => (el.hidden = state.filters.period !== "custom"));
    saveFilters(); onChange();
  };
  form.addEventListener("change", apply);
  form.addEventListener("input", (e) => { if (e.target.name === "q") { clearTimeout(timer); timer = setTimeout(apply, 250); } });
  $("#reset-filters").onclick = () => {
    resetFilters();
  };
}

// ───────────────────────────── router ─────────────────────────────
const PAGES = {}; // дополнительные страницы (pages.js)
window.addEventListener("hashchange", route);
document.addEventListener("paste", (e) => currentPasteHandler && currentPasteHandler(e));
let currentPasteHandler = null;

async function route() {
  const hash = location.hash.replace(/^#\/?/, "") || "dashboard";
  const [page, id, sub] = hash.split("/");
  currentPasteHandler = null;
  $("#quotes").hidden = page !== "quotes";
  app.hidden = page === "quotes";
  const navKey = { trade: "trades", new: "trades", book: "library" }[page] || page;
  $$("[data-nav]").forEach((a) => a.classList.toggle("active", a.dataset.nav === navKey));
  syncSidebar();
  const slow = setTimeout(() => { app.innerHTML = `<div class="loading"><div class="spinner"></div></div>`; }, 150);
  try {
    if (page === "quotes") {
      clearTimeout(slow);
      app.replaceChildren();
      PAGES.quotes();
      window.scrollTo(0, 0);
      return;
    }
    await loadMeta();
    if (page === "dashboard") await renderDashboard();
    else if (page === "trades") await renderTrades();
    else if (page === "new") await renderForm(null, takeForecastDraft());
    else if (page === "trade" && sub === "edit") await renderForm(+id);
    else if (page === "trade") await renderTrade(+id);
    else if (PAGES[page]) await PAGES[page](id);
    else location.hash = "#/dashboard";
    clearTimeout(slow);
  } catch (err) {
    clearTimeout(slow);
    $("#quotes").hidden = true;
    app.hidden = false;
    app.innerHTML = `<div class="panel empty"><div class="big">Не удалось загрузить</div>${esc(err.message)}</div>`;
  }
  window.scrollTo(0, 0);
}

// ───────────────────────────── dashboard ─────────────────────────────
async function renderDashboard() {
  const hour = new Date().getHours();
  const hello = hour < 5 ? "Доброй ночи" : hour < 12 ? "Доброе утро" : hour < 18 ? "Добрый день" : "Добрый вечер";
  app.innerHTML = `
    <div class="page-head"><div><h1>${hello}</h1>
      <div class="page-sub">${new Date().toLocaleDateString("ru-RU", { weekday: "long", day: "numeric", month: "long" })} · обзор вашей торговли</div></div>
      <div class="actions"><a class="btn" href="/api/export.csv?${filterQuery()}" id="export-link">Экспорт CSV</a></div></div>
    <div id="today-strip"></div>
    ${filterBar()}<div id="dash"></div>`;
  loadTodayStrip();
  bindFilterBar(loadDash);
  await loadDash();
}

async function loadTodayStrip() {
  const box = $("#today-strip");
  const t = ymd(new Date());
  const monday = new Date(); monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const q = (from) => api("GET", `/api/stats?date_from=${from}&date_to=${t}&groups=none`);
  try {
    const [d, w, all] = await Promise.all([q(t), q(ymd(monday)), api("GET", "/api/stats?groups=none")]);
    const a = all.summary;
    const streak = a.current_streak || 0;
    box.innerHTML = `<div class="today">
      <div><div class="t-label">Сегодня</div><div class="t-value ${cls(d.summary.net_pnl)}">${d.summary.trades ? res(d.summary.net_pnl) : "—"}</div>
        <div class="t-sub">${d.summary.trades ? `${d.summary.trades} сд. · WR ${pct(d.summary.win_rate)}` : "сделок ещё нет"}</div></div>
      <div><div class="t-label">Эта неделя</div><div class="t-value ${cls(w.summary.net_pnl)}">${w.summary.trades ? res(w.summary.net_pnl) : "—"}</div>
        <div class="t-sub">${w.summary.trades ? `${w.summary.trades} сд.${w.summary.return_pct != null ? ` · ${w.summary.return_pct > 0 ? "+" : ""}${pct(w.summary.return_pct)}` : ""}` : "сделок нет"}</div></div>
      <div><div class="t-label">Текущая серия</div><div class="t-value ${cls(streak)}">${streak ? `${streak > 0 ? "+" : "−"}${Math.abs(streak)} ${streak > 0 ? "в плюс" : "в минус"}` : "—"}</div>
        <div class="t-sub">${streak <= -3 ? "Сделайте паузу и перечитайте плейбук" : `рекорд: +${a.max_win_streak || 0} / −${a.max_loss_streak || 0}`}</div></div>
      <div><div class="t-label">Открытые позиции</div><div class="t-value">${a.open_trades || 0}</div>
        <div class="t-sub">${a.open_trades ? `<a href="#/trades" onclick="state.filters.q='';">закройте и опишите их</a>` : "всё закрыто"}</div></div>
    </div>`;
  } catch { box.innerHTML = ""; }
}

async function loadDash() {
  $("#export-link").href = `/api/export.csv?${filterQuery()}`;
  const box = $("#dash");
  const data = await api("GET", `/api/stats?${filterQuery()}`);
  const s = data.summary, g = data.groups;
  const notice = () => box.insertAdjacentHTML("afterbegin", filterNotice(s.total_records || 0));
  if (!s.trades) {
    const emptyText = s.total_records > s.open_trades
      ? `У закрытых сделок нет числового результата в ${RES_WORD()}`
      : "Нет закрытых сделок за выбранный период";
    box.innerHTML = `<div class="panel empty"><div class="ico-big"><svg class="ico"><use href="#i-trades"/></svg></div><div class="big">${emptyText}</div>
      ${s.open_trades ? `Открытых сделок: ${s.open_trades}. ` : ""}<a class="btn btn-primary" href="#/new" style="margin-top:12px">+ Записать сделку</a></div>`;
    notice();
    return;
  }
  const KPI_ICONS = { "Чистый PnL": "i-trades", "Результат": "i-trades", "Доходность": "i-bolt", "Сделок": "i-dashboard", "Win rate": "i-playbook",
    "Profit factor": "i-scale", "Матожидание": "i-target", "Средний R": "i-target", "Ср. прибыль / убыток": "i-scale",
    "Макс. просадка": "i-down", "Риск на сделку": "i-shield", "Дисциплина": "i-check", "По плану": "i-check" };
  const kpi = (label, value, sub = "", c = "") =>
    `<div class="kpi ${c ? "kpi-" + c : ""}">${KPI_ICONS[label] ? `<span class="kpi-ico"><svg class="ico"><use href="#${KPI_ICONS[label]}"/></svg></span>` : ""}<div class="label">${label}</div><div class="value ${c}">${value}</div><div class="sub">${sub}</div></div>`;
  box.innerHTML = `
    <div class="kpis">
      ${isR() ? kpi("Результат", res(s.net_pnl), `сумма R за ${s.trades} сд.`, cls(s.net_pnl))
        : kpi("Чистый PnL", money(s.net_pnl), `комиссии ${money(s.fees, false)}`, cls(s.net_pnl))}
      ${s.starting_balance ? kpi("Доходность", `${s.return_pct > 0 ? "+" : ""}${pct(s.return_pct)}`,
        `баланс ${nf2.format(s.ending_balance)}${data.currency ? " " + esc(data.currency) : ""}`, cls(s.return_pct)) : ""}
      ${kpi("Сделок", s.trades, `<span class="pos">${s.wins} W</span> · <span class="neg">${s.losses} L</span> · ${s.breakeven} BE${s.open_trades ? ` · ${s.open_trades} откр.` : ""}`)}
      ${kpi("Win rate", pct(s.win_rate), `серии: +${s.max_win_streak} / −${s.max_loss_streak}`)}
      ${kpi("Profit factor", s.profit_factor == null ? "∞" : nf2.format(s.profit_factor), `payoff ${s.payoff_ratio == null ? "—" : nf2.format(s.payoff_ratio)}`, s.profit_factor >= 1 || s.profit_factor == null ? "pos" : "neg")}
      ${kpi("Матожидание", res(s.expectancy), "в среднем на сделку", cls(s.expectancy))}
      ${isR() ? "" : kpi("Средний R", rr(s.avg_r), `итого ${rr(s.total_r)} · ${s.trades_with_r} сд.`, cls(s.avg_r))}
      ${kpi("Ср. прибыль / убыток", `<span class="pos">${res(s.avg_win)}</span>`, `<span class="neg">${res(s.avg_loss)}</span>`)}
      ${kpi("Макс. просадка", s.max_drawdown_pct != null ? `−${pct(s.max_drawdown_pct)}` : res(-s.max_drawdown),
        s.max_drawdown_pct != null ? `${money(-s.max_drawdown)} от пика баланса` : (isR() ? "от пика суммы R" : s.max_drawdown_pct_of_peak != null ? `${pct(s.max_drawdown_pct_of_peak)} от пика прибыли` : ""), s.max_drawdown ? "neg" : "")}
      ${s.avg_risk_pct != null ? kpi("Риск на сделку", pct(s.avg_risk_pct), `макс. ${pct(s.max_risk_pct)} депозита`, s.max_risk_pct > 2 ? "neg" : "") : ""}
      ${s.rules_compliance_pct != null ? kpi("Дисциплина", pct(s.rules_compliance_pct), `правил выполнено · ${s.trades_with_checklist} сд. с чек-листом`, s.rules_compliance_pct >= 80 ? "pos" : "neg") : ""}
      ${kpi("По плану", pct(s.plan_followed_pct), `дней в плюс ${s.green_days}/${s.trading_days} · ср. время ${duration(s.avg_holding_minutes)}`)}
    </div>
    ${isR() && s.closed_without_r ? `<div class="filter-notice"><svg class="ico"><use href="#i-target"/></svg>
      <span>В статистику не вошли закрытые сделки без результата в R (${s.closed_without_r}).</span></div>` : ""}
    <div class="grid-main mb">
      <div class="panel"><div class="panel-head"><h2>${isR() ? "Кривая результата (сумма R)" : "Кривая капитала"}</h2>
        <span class="muted">${s.starting_balance ? `${nf2.format(s.starting_balance)} → <b class="${cls(s.net_pnl)}">${nf2.format(s.ending_balance)}</b>` : `${s.trades} сделок`}</span></div>
        <div data-chart="equity"></div></div>
      <div class="panel" id="dash-news"><div class="panel-head"><h2>Важные события</h2><a class="btn btn-sm btn-ghost" href="#/news">Все →</a></div>
        <div class="muted">Загрузка…</div></div>
    </div>
    <div class="grid grid-2" style="margin-bottom:16px">
      <div class="panel"><h2>${RES_WORD() === "R" ? "Результат (R)" : "PnL"} по дням недели</h2><div data-chart="weekday"></div></div>
      <div class="panel"><h2>${RES_WORD() === "R" ? "Результат (R)" : "PnL"} по часу открытия</h2><div data-chart="hour"></div></div>
      <div class="panel"><h2>${RES_WORD() === "R" ? "Результат (R)" : "PnL"} по торговой сессии</h2><div data-chart="session"></div></div>
      ${groupPanel(g.session)}
      <div class="panel"><h2>Распределение результата в R</h2><div data-chart="rdist"></div></div>
      ${groupPanel(g.rules)}
    </div>
    <div class="grid grid-2">
      ${groupPanel(g.strategy)}${groupPanel(g.symbol)}${groupPanel(g.mistake)}${groupPanel(g.tag)}
      ${groupPanel(g.direction)}${groupPanel(g.holding)}
    </div>
    <p class="muted" style="margin-top:16px">Лучшая сделка: <a href="#/trade/${s.best_trade.id}" class="pos">№${s.best_trade.no} ${esc(s.best_trade.symbol)} ${res(s.best_trade.pnl)}</a> ·
      худшая: <a href="#/trade/${s.worst_trade.id}" class="neg">№${s.worst_trade.no} ${esc(s.worst_trade.symbol)} ${res(s.worst_trade.pnl)}</a></p>`;
  const charts = { equity: (w) => equityChart(s.equity_curve, w), weekday: (w) => barChart(g.weekday.rows, w), hour: (w) => barChart(g.hour.rows, w),
    session: (w) => barChart((g.session?.rows || []).map((r) => ({ ...r, key: SESSION_SHORT[Object.keys(SESSION_NAMES).find((k) => SESSION_NAMES[k] === r.key)] || r.key })), w), rdist: (w) => histChart(s.r_distribution, w) };
  const draw = () => {
    $$("[data-chart]", box).forEach((host) => (host.innerHTML = charts[host.dataset.chart](Math.max(320, host.clientWidth))));
    bindChartTips(box);
  };
  draw();
  notice();
  if (window.loadDashNews) loadDashNews($("#dash-news"));
  window.onresize = () => { clearTimeout(window._rt); window._rt = setTimeout(() => document.body.contains(box) && draw(), 120); };
}

function groupPanel(group) {
  if (!group) return "";
  const rows = group.rows.map((r) => `
    <tr><td>${esc(r.key.replace(/^\d\) /, ""))}</td><td class="num">${r.trades}</td><td class="num">${pct(r.win_rate)}</td>
    <td class="num ${cls(r.net_pnl)}">${res(r.net_pnl)}</td><td class="num">${r.profit_factor == null ? "∞" : nf2.format(r.profit_factor)}</td>
    <td class="num ${cls(r.avg_r)}">${rr(r.avg_r)}</td></tr>`).join("");
  return `<div class="panel"><h2>${esc(group.title)}</h2><div class="table-wrap"><table>
    <thead><tr><th></th><th class="num">Сделок</th><th class="num">WR</th><th class="num">${isR() ? "Сумма R" : "PnL"}</th><th class="num">PF</th><th class="num">Ср. R</th></tr></thead>
    <tbody>${rows || `<tr><td colspan="6" class="muted">нет данных</td></tr>`}</tbody></table></div></div>`;
}

// ───────────────────────────── charts (SVG) ─────────────────────────────
function niceTicks(min, max, count = 5) {
  if (min === max) { min -= 1; max += 1; }
  const step0 = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0);
  const out = [];
  const top = Math.ceil(max / step - 1e-9) * step;
  for (let v = Math.floor(min / step + 1e-9) * step; v <= top + step * 0.001; v += step) out.push(+v.toFixed(10));
  return out;
}
const shortNum = (v) => Math.abs(v) >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : Math.abs(v) >= 1e3 ? `${(v / 1e3).toFixed(1)}k` : nfAny.format(+v.toFixed(2));

function equityChart(curve, W) {
  const H = 260, L = 64, R = 16, T = 12, B = 26;
  const pts = [{ equity: 0, date: "", symbol: "", pnl: 0 }, ...curve];
  const ys = pts.map((p) => p.equity);
  const ticks = niceTicks(Math.min(0, ...ys), Math.max(0, ...ys));
  const y0 = ticks[0], y1 = ticks[ticks.length - 1];
  const X = (i) => L + (i / Math.max(1, pts.length - 1)) * (W - L - R);
  const Y = (v) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
  const line = pts.map((p, i) => `${i ? "L" : "M"}${X(i).toFixed(1)},${Y(p.equity).toFixed(1)}`).join("");
  const last = pts[pts.length - 1].equity;
  const color = last >= 0 ? "var(--pos)" : "var(--neg)";
  const area = `${line}L${X(pts.length - 1).toFixed(1)},${Y(0).toFixed(1)}L${X(0)},${Y(0).toFixed(1)}Z`;
  const step = Math.ceil(curve.length / 8);
  return `<svg class="chart" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    <defs><linearGradient id="eqg" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity=".28"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>
    ${ticks.map((t) => `<line class="grid-line" x1="${L}" x2="${W - R}" y1="${Y(t)}" y2="${Y(t)}"/><text x="${L - 8}" y="${Y(t) + 4}" text-anchor="end">${shortNum(t)}</text>`).join("")}
    <line class="zero" x1="${L}" x2="${W - R}" y1="${Y(0)}" y2="${Y(0)}"/>
    <path d="${area}" fill="url(#eqg)"/>
    <path d="${line}" fill="none" stroke="${color}" stroke-width="2" vector-effect="non-scaling-stroke"/>
    ${curve.map((p, i) => (i % step === 0 || i === curve.length - 1) ? `<text x="${X(i + 1)}" y="${H - 6}" text-anchor="middle">${esc(p.date.slice(5, 10))}</text>` : "").join("")}
    ${curve.map((p, i) => `<circle cx="${X(i + 1)}" cy="${Y(p.equity)}" r="${curve.length > 150 ? 2 : 3.5}" fill="${p.pnl >= 0 ? "var(--pos)" : "var(--neg)"}" data-tip="№${p.no} ${esc(p.symbol)} · ${esc(dt(p.date))}&#10;сделка ${res(p.pnl)} · итого ${res(p.equity)}" data-href="#/trade/${p.id}" style="cursor:pointer"/>`).join("")}
  </svg>`;
}

function histChart(rows, W) {
  const total = rows.reduce((a, r) => a + r.count, 0);
  if (!total) return `<div class="muted">Нет сделок с известным риском (укажите стоп-лосс или риск).</div>`;
  const H = 220, L = 36, R = 8, T = 10, B = 26;
  const max = Math.max(...rows.map((r) => r.count));
  const ticks = niceTicks(0, max, 4).filter((t) => Number.isInteger(t));
  const top = ticks[ticks.length - 1] || 1;
  const Y = (v) => T + (1 - v / top) * (H - T - B);
  const bw = (W - L - R) / rows.length;
  return `<svg class="chart" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    ${ticks.map((t) => `<line class="grid-line" x1="${L}" x2="${W - R}" y1="${Y(t)}" y2="${Y(t)}"/><text x="${L - 6}" y="${Y(t) + 4}" text-anchor="end">${t}</text>`).join("")}
    ${rows.map((r, i) => {
      const x = L + i * bw + bw * 0.15, w = bw * 0.7, y = Y(r.count), h = Math.max(0, Y(0) - y);
      const neg = r.key.startsWith("<") || r.key.startsWith("−");
      return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="3" fill="${neg ? "var(--neg)" : "var(--pos)"}" opacity=".85"
        data-tip="${esc(r.key)}: ${r.count} сд. (${nf2.format(r.count / total * 100)}%)"/>
        <text x="${x + w / 2}" y="${H - 8}" text-anchor="middle">${esc(r.key)}</text>`;
    }).join("")}
  </svg>`;
}

function barChart(rows, W) {
  if (!rows.length) return `<div class="muted">нет данных</div>`;
  const H = 220, L = 56, R = 8, T = 10, B = 26;
  const vals = rows.map((r) => r.net_pnl);
  const ticks = niceTicks(Math.min(0, ...vals), Math.max(0, ...vals), 4);
  const y0 = ticks[0], y1 = ticks[ticks.length - 1];
  const Y = (v) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
  const bw = (W - L - R) / rows.length;
  return `<svg class="chart" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    ${ticks.map((t) => `<line class="grid-line" x1="${L}" x2="${W - R}" y1="${Y(t)}" y2="${Y(t)}"/><text x="${L - 6}" y="${Y(t) + 4}" text-anchor="end">${shortNum(t)}</text>`).join("")}
    ${rows.map((r, i) => {
      const x = L + i * bw + bw * 0.18, w = bw * 0.64, y = Math.min(Y(0), Y(r.net_pnl)), h = Math.max(1, Math.abs(Y(r.net_pnl) - Y(0)));
      const label = r.key.replace(/^\d /, "");
      return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="3" fill="${r.net_pnl >= 0 ? "var(--pos)" : "var(--neg)"}" opacity=".85"
        data-tip="${esc(label)}: ${res(r.net_pnl)}&#10;${r.trades} сд. · WR ${pct(r.win_rate)}"/>
        <text x="${x + w / 2}" y="${H - 8}" text-anchor="middle">${esc(label)}</text>`;
    }).join("")}
    <line class="zero" x1="${L}" x2="${W - R}" y1="${Y(0)}" y2="${Y(0)}"/>
  </svg>`;
}

function bindChartTips(root) {
  let tip = $(".chart-tip");
  if (!tip) { tip = document.createElement("div"); tip.className = "chart-tip"; document.body.appendChild(tip); }
  $$("[data-tip]", root).forEach((el) => {
    el.addEventListener("mousemove", (e) => {
      tip.style.display = "block"; tip.style.whiteSpace = "pre";
      tip.textContent = el.dataset.tip;
      tip.style.left = `${e.clientX + 14}px`; tip.style.top = `${e.clientY + 14}px`;
    });
    el.addEventListener("mouseleave", () => (tip.style.display = "none"));
    if (el.dataset.href) el.addEventListener("click", () => { tip.style.display = "none"; location.hash = el.dataset.href; });
  });
}

// ───────────────────────────── trades list ─────────────────────────────
async function renderTrades() {
  app.innerHTML = `
    <div class="page-head"><h1>Сделки</h1>
      <div class="actions"><a class="btn" id="export-link" href="#">Экспорт CSV</a><a class="btn btn-primary" href="#/new">+ Новая сделка</a></div></div>
    ${filterBar({ withSearch: true })}<div id="list"></div>`;
  bindFilterBar(loadList);
  await loadList();
}

const list = { trades: [], sort: JSON.parse(localStorage.getItem("tj.sort") || '{"key":"date","dir":-1}'), shown: 100 };
const SORTS = {
  id: (t) => t.id, date: (t) => t.closed_at || t.opened_at, session: (t) => Object.keys(SESSION_NAMES).indexOf(t.session_key), symbol: (t) => t.symbol, direction: (t) => t.direction,
  strategy: (t) => (t.strategy || "").toLowerCase(), entry_price: (t) => t.entry_price, exit_price: (t) => t.exit_price,
  quantity: (t) => t.quantity, stop_loss: (t) => t.stop_loss, pnl: (t) => tval(t), r_multiple: (t) => t.r_multiple, rating: (t) => t.rating,
};

async function loadList() {
  $("#export-link").href = `/api/export.csv?${filterQuery({ withSearch: true })}`;
  list.trades = (await api("GET", `/api/trades?${filterQuery({ withSearch: true })}`)).trades;
  list.shown = 100;
  drawList();
}

function drawList() {
  const box = $("#list"), trades = list.trades;
  if (!trades.length) {
    box.innerHTML = `<div class="panel empty"><div class="ico-big"><svg class="ico"><use href="#i-trades"/></svg></div>
      <div class="big">${state.meta.count ? "Ничего не найдено" : "Журнал пока пуст"}</div>
      ${state.meta.count ? "Измените фильтры." : "Запишите первую сделку — после закрытия позиции нажмите «Сделка» (или клавишу N)."}</div>`;
    box.insertAdjacentHTML("afterbegin", filterNotice(0, { withSearch: true }));
    return;
  }
  const { key, dir } = list.sort, get = SORTS[key] || SORTS.date;
  const sorted = [...trades].sort((a, b) => {
    const x = get(a), y = get(b);
    if (x == null && y == null) return b.id - a.id;
    if (x == null) return 1;
    if (y == null) return -1;
    return (x < y ? -1 : x > y ? 1 : 0) * dir || (b.id - a.id);
  });
  const closed = trades.filter((t) => tval(t) != null);
  const total = closed.reduce((a, t) => a + tval(t), 0);
  const wins = closed.filter((t) => tval(t) > 0).length;
  const rs = closed.filter((t) => t.r_multiple != null);
  const avgR = rs.length ? rs.reduce((a, t) => a + t.r_multiple, 0) / rs.length : null;
  const view = localStorage.getItem("tj.view") || "table";
  const shown = sorted.slice(0, list.shown);

  const summary = `<div class="list-summary">
    <div class="ls-item"><span>Сделок</span><b>${trades.length}</b></div>
    <div class="ls-item"><span>Win rate${closed.length < trades.length ? ` (по ${closed.length} из ${trades.length})` : ""}</span><b>${closed.length ? pct(wins / closed.length * 100) : "—"}</b></div>
    <div class="ls-item"><span>${isR() ? "Сумма R" : "Итого PnL"}</span><b class="${cls(total)}">${closed.length ? res(total) : "—"}</b></div>
    <div class="ls-item"><span>${isR() ? "Матожидание" : "Средний R"}</span><b class="${cls(avgR)}">${rr(avgR)}</b></div>
    <div class="seg" id="view-seg" style="margin-left:auto">
      <button type="button" data-v="table" class="${view === "table" ? "on" : ""}">Таблица</button>
      <button type="button" data-v="cards" class="${view === "cards" ? "on" : ""}">Карточки</button></div>
  </div>`;

  const details = (t) => {
    const hasText = t.setup || t.exit_reason || t.lessons || t.emotions;
    return `<div class="det" data-pv="${t.id}">
      ${hasText ? `<span class="det-i" title="Описание"><svg class="ico"><use href="#i-notes"/></svg></span>` : ""}
      ${t.screenshots.length ? `<span class="det-i"><svg class="ico"><use href="#i-image"/></svg>${t.screenshots.length}</span>` : ""}
      ${t.rules_pct != null ? `<span class="rules-pill ${t.rules_pct >= 100 ? "ok" : "bad"}" title="Правил чек-листа выполнено">${t.rules_checked.length}/${t.rules_total}</span>` : ""}
      ${!hasText && !t.screenshots.length && t.rules_pct == null ? `<span class="faint">—</span>` : ""}
    </div>`;
  };
  const pnlCell = (t) => t.status === "open" ? `<span class="badge badge-open">открыта</span>`
    : tval(t) == null ? `<span class="faint" title="Нет числового результата в ${RES_WORD()}">${tradeResult(t)}</span>`
    : `<span class="pnl-pill ${cls(tval(t)) || "zero"}">${res(tval(t))}</span>`;

  const th = (k, label, num = false) => `<th class="sortable ${num ? "num" : ""} ${k === key ? "sorted" : ""}" data-sort="${k}">${label}<span class="sort-ar">${k === key ? (dir > 0 ? "↑" : "↓") : ""}</span></th>`;
  const table = `<div class="panel table-wrap trades-panel"><table class="trades-table">
    <thead><tr>${th("id", "№")}${th("date", "Дата")}${th("symbol", "Инструмент")}${th("direction", "Направление")}${th("session", "Сессия")}
      ${th("entry_price", "Вход → выход", true)}${isR() ? th("stop_loss", "Стоп", true) : th("quantity", "Объём", true)}${th("pnl", isR() ? "Результат" : "PnL", true)}${isR() ? "" : th("r_multiple", "R", true)}
      ${th("rating", "Оценка")}<th>Детали</th></tr></thead>
    <tbody>${shown.map((t) => `
      <tr class="clickable" data-id="${t.id}">
        <td class="t-no">${t.no ?? ""}</td>
        <td><div class="d1">${shortDate(t.closed_at || t.opened_at)}</div><div class="d2">${(t.closed_at || t.opened_at || "").slice(11, 16)}</div></td>
        <td><div class="sym">${avatar(t.symbol)}<div><b>${esc(t.symbol)}</b><div class="d2">${esc(t.strategy || "без стратегии")}</div></div></div></td>
        <td>${dirPill(t.direction)}</td>
        <td>${sessionBadge(t.session_key)}</td>
        <td class="num"><div>${num(t.entry_price)}</div><div class="d2">→ ${exitPrice(t)}</div></td>
        <td class="num">${isR() ? num(t.stop_loss) : num(t.quantity)}</td>
        <td class="num">${pnlCell(t)}</td>
        ${isR() ? "" : `<td class="num ${cls(t.r_multiple)}"><b>${rr(t.r_multiple)}</b></td>`}
        <td>${ratingPill(t.rating)}</td>
        <td>${details(t)}</td>
      </tr>`).join("")}</tbody>
  </table></div>`;

  const cards = `<div class="tcards">${shown.map((t) => {
    const shot = t.screenshots[0];
    return `<div class="tcard" data-id="${t.id}">
      <div class="tc-thumb">${shot ? `<img src="${esc(shot.url)}" alt="" loading="lazy">` : `<div class="tc-ph">${avatar(t.symbol, true)}</div>`}
        <span class="tc-no">${tradeNo(t)}</span>${t.screenshots.length > 1 ? `<span class="tc-cnt"><svg class="ico"><use href="#i-image"/></svg>${t.screenshots.length}</span>` : ""}</div>
      <div class="tc-body">
        <div class="tc-top"><div class="sym">${avatar(t.symbol)}<div><b>${esc(t.symbol)}</b><div class="d2">${shortDate(t.closed_at || t.opened_at)} · ${(t.closed_at || t.opened_at || "").slice(11, 16)}</div></div></div>${dirPill(t.direction)}</div>
        <div class="tc-res"><div class="tc-pnl ${cls(tval(t))}">${tradeResult(t)}</div>
          ${isR() ? `<div class="tc-r muted">${t.take_profit != null && t.stop_loss != null && t.entry_price !== t.stop_loss ? `план 1:${nf2.format(Math.abs(t.take_profit - t.entry_price) / Math.abs(t.entry_price - t.stop_loss))}` : ""}</div>`
            : `<div class="tc-r ${cls(t.r_multiple)}">${rr(t.r_multiple)}</div>`}</div>
        <div class="tc-meta">${esc(t.strategy || "без стратегии")} ${sessionBadge(t.session_key)} ${ratingPill(t.rating)}</div>
        ${t.setup ? `<div class="tc-text">${esc(t.setup)}</div>` : ""}
      </div></div>`;
  }).join("")}</div>`;

  box.innerHTML = filterNotice(trades.length, { withSearch: true }) + summary + (view === "cards" ? cards : table) +
    (sorted.length > list.shown ? `<div style="text-align:center;padding-top:14px"><button class="btn" id="more">Показать ещё (${sorted.length - list.shown})</button></div>` : "");
  $$("tr.clickable, .tcard", box).forEach((el) => (el.onclick = () => (location.hash = `#/trade/${el.dataset.id}`)));
  $$("th[data-sort]", box).forEach((h) => (h.onclick = () => {
    const k = h.dataset.sort;
    list.sort = { key: k, dir: k === key ? -dir : (["symbol", "strategy", "direction"].includes(k) ? 1 : -1) };
    localStorage.setItem("tj.sort", JSON.stringify(list.sort)); drawList();
  }));
  $("#view-seg").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; localStorage.setItem("tj.view", b.dataset.v); drawList(); };
  $("#more", box)?.addEventListener("click", () => { list.shown += 200; drawList(); });
  bindTradePreview(box);
}

// Карточка-превью описания сделки при наведении на «Детали»
function bindTradePreview(root) {
  let card = $(".trade-preview");
  if (!card) { card = document.createElement("div"); card.className = "trade-preview"; document.body.appendChild(card); }
  const hide = () => (card.style.display = "none");
  $$("[data-pv]", root).forEach((el) => {
    const t = list.trades.find((x) => x.id === +el.dataset.pv);
    if (!t) return;
    const parts = [["Почему вошёл", t.setup], ["Причина выхода", t.exit_reason], ["Эмоции", t.emotions], ["Урок", t.lessons]].filter(([, v]) => v);
    if (!parts.length && !t.screenshots.length) return;
    el.onmouseenter = () => {
      const shot = t.screenshots[0];
      card.innerHTML = `<div class="tp-head">${avatar(t.symbol)}<b>${tradeNo(t)} · ${esc(t.symbol)}</b>${dirPill(t.direction)}<span class="pnl-pill ${cls(tval(t)) || "zero"}" style="margin-left:auto">${res(tval(t))}</span></div>
        ${shot ? `<img src="${esc(shot.url)}" alt="">` : ""}
        ${parts.map(([k, v]) => `<div class="tp-k">${k}</div><div class="tp-v">${esc(v.length > 320 ? v.slice(0, 320) + "…" : v)}</div>`).join("")}
        ${t.mistakes.length ? `<div class="tp-k">Ошибки</div><div>${chips(t.mistakes, "chip-mistake")}</div>` : ""}`;
      card.style.display = "block";
      const r = el.getBoundingClientRect(), w = card.offsetWidth, h = card.offsetHeight;
      let left = r.left - w - 14;
      if (left < 8) left = Math.min(window.innerWidth - w - 8, r.right + 14);
      card.style.left = `${left}px`;
      card.style.top = `${Math.max(8, Math.min(window.innerHeight - h - 8, r.top + r.height / 2 - h / 2))}px`;
    };
    el.onmouseleave = hide;
  });
  window.addEventListener("hashchange", hide, { once: true });
}

// ───────────────────────────── trade view ─────────────────────────────
async function renderTrade(id) {
  const t = await api("GET", `/api/trades/${id}`);
  const item = (k, v) => `<div><div class="k">${k}</div><div class="v">${v}</div></div>`;
  const note = (title, text) => text ? `<div class="panel"><p class="note-title">${title}</p><div class="note-block">${esc(text)}</div></div>` : "";
  const plan = { 1: "да", 0: "нет" }[t.followed_plan] ?? "—";
  app.innerHTML = `
    <div class="page-head">
      <div><a class="muted" href="#/trades">← Сделки</a>
        <h1 style="margin-top:4px;display:flex;align-items:center;gap:12px">${avatar(t.symbol, true)} <span>Сделка ${tradeNo(t)} · ${esc(t.symbol)}</span> ${dirPill(t.direction)} ${t.status === "open" ? `<span class="badge badge-open">ОТКРЫТА</span>` : ""}</h1></div>
      <div class="actions"><button class="btn" id="trade-chart" title="Открыть текущий график инструмента"><svg class="ico"><use href="#i-quotes"/></svg>График</button><a class="btn" href="#/trade/${t.id}/edit">Редактировать</a><button class="btn btn-danger" id="del">Удалить</button></div>
    </div>
    <div class="stack">
      <div class="panel">
        <div style="display:flex;gap:32px;align-items:center;flex-wrap:wrap;margin-bottom:18px">
          <div><div class="muted">Результат</div><div class="result-big ${cls(tval(t))}">${tradeResult(t)}</div></div>
          ${isR() ? (t.take_profit != null && t.stop_loss != null && t.entry_price !== t.stop_loss
              ? `<div><div class="muted">План R:R</div><div class="result-big">1:${nf2.format(Math.abs(t.take_profit - t.entry_price) / Math.abs(t.entry_price - t.stop_loss))}</div></div>` : "")
            : `<div><div class="muted">R</div><div class="result-big ${cls(t.r_multiple)}">${rr(t.r_multiple)}</div></div>`}
          <div><div class="muted">Оценка</div><div style="font-size:22px">${stars(t.rating)}</div></div>
        </div>
        <div class="detail-grid">
          ${item("Открыта", esc(dt(t.opened_at)))}${item("Сессия входа", t.session ? esc(t.session) : "—")}${item("Закрыта", esc(dt(t.closed_at)))}${item("В сделке", duration(t.holding_minutes))}
          ${item("Вход", num(t.entry_price))}${item(t.exit_estimated ? "Выход по R" : "Выход", exitPrice(t))}${isR() ? "" : item("Объём", num(t.quantity))}
          ${item("Стоп-лосс", num(t.stop_loss))}${item("Тейк-профит", num(t.take_profit))}${isR() ? "" : item("Комиссии", num(t.fees))}
          ${isR() ? item("Стоп в пунктах цены", t.entry_price != null && t.stop_loss != null ? num(+Math.abs(t.entry_price - t.stop_loss).toFixed(8)) : "—") : item("Риск", t.risk == null ? "—" : nf2.format(t.risk) + (t.risk_amount ? "" : " <span class='muted'>(по стопу)</span>"))}${item("Стратегия", esc(t.strategy || "—"))}${item("Таймфрейм", esc(t.timeframe || "—"))}
          ${item("Рынок", esc(t.market || "—"))}${item("Счёт", esc(t.account || "—"))}${item("По плану", plan)}
          ${t.pnl_manual ? item("PnL", "введён вручную") : ""}
        </div>
        ${(t.tags.length || t.mistakes.length) ? `<div style="margin-top:16px">${chips(t.tags)}${chips(t.mistakes, "chip-mistake")}</div>` : ""}
      </div>
      <div id="trade-forecast" hidden></div>
      <div class="grid grid-2">
        ${note("Почему открыл сделку", t.setup)}${note("Причина выхода", t.exit_reason)}
        ${note("Эмоции и состояние", t.emotions)}${note("Уроки / выводы", t.lessons)}
      </div>
      ${note("Заметки", t.notes)}
      <div id="trade-news"></div>
      ${t.rules_total ? `<div class="panel"><p class="note-title">Чек-лист стратегии · выполнено ${t.rules_checked.length} из ${t.rules_total}</p>
        <ul class="checklist-view">${t.rules_checked.map((r) => `<li class="ok">✓ ${esc(r)}</li>`).join("")}${
          t.rules_checked.length < t.rules_total ? `<li class="bad">✗ не выполнено правил: ${t.rules_total - t.rules_checked.length}</li>` : ""}</ul></div>` : ""}
      <div class="panel"><h2>Скриншоты</h2>
        ${t.screenshots.length ? `<div class="gallery">${t.screenshots.map(shotCard).join("")}</div>` : `<p class="muted">Скриншотов нет.</p>`}
        <div class="dropzone" id="dz" style="margin-top:12px">Перетащите изображение сюда, нажмите <b>Ctrl+V</b> или кликните, чтобы выбрать файл
          <input type="file" accept="image/*" multiple hidden id="file"></div>
      </div>
    </div>`;
  bindLightbox(app);
  showTradeForecast($("#trade-forecast"), t.id);
  $("#trade-chart").onclick = () => openTradeChart(t.symbol, t.timeframe);
  api("GET", `/api/news/events?around=${encodeURIComponent(t.opened_at)}&minutes=120&min_impact=Medium`).then(({ events }) => {
    if (!events.length || !$("#trade-news")) return;
    $("#trade-news").innerHTML = `<div class="panel"><p class="note-title">Экономические события ±2 ч от входа</p>
      ${events.map((e) => `<div class="ev" style="grid-template-columns:110px 46px 14px minmax(0,1fr)"><span class="time">${esc(dt(e.event_time))}</span>
        <span class="cur">${esc(e.country)}</span><span class="impact impact-${esc(e.impact)}"></span>
        <span class="ttl"><b>${esc(e.title_ru || e.title)}</b>${e.title_ru ? `<small>${esc(e.title)}</small>` : ""}</span></div>`).join("")}</div>`;
  }).catch(() => {});
  $("#del").onclick = async () => {
    if (!(await confirmDialog(`Удалить сделку ${tradeNo(t)} ${t.symbol}?\nСделка будет удалена вместе со скриншотами. Это действие нельзя отменить.`))) return;
    await api("DELETE", `/api/trades/${t.id}`);
    toast("Сделка удалена"); location.hash = "#/trades";
  };
  setupDropzone($("#dz"), $("#file"), async (files) => {
    for (const f of files) await uploadShot(t.id, await readAsDataURL(f), "other", "");
    toast(`Добавлено скриншотов: ${files.length}`); renderTrade(t.id);
  });
}
const KINDS = { entry: "Вход", exit: "Выход", other: "Другое" };
const shotCard = (s) => `<div class="shot"><img src="${esc(s.url)}" alt="" data-caption="${esc(`${KINDS[s.kind]}${s.caption ? " — " + s.caption : ""}`)}" loading="lazy">
  <div class="shot-caption">${KINDS[s.kind]}${s.caption ? ` — ${esc(s.caption)}` : ""}</div></div>`;

function bindLightbox(root) {
  const lb = $("#lightbox");
  $$(".shot img", root).forEach((img) => (img.onclick = () => {
    $("img", lb).src = img.src; $(".lightbox-caption", lb).textContent = img.dataset.caption || ""; lb.hidden = false;
  }));
  lb.onclick = () => (lb.hidden = true);
}
document.addEventListener("keydown", (e) => { if (e.key === "Escape") $("#lightbox").hidden = true; });

// ───────────────────────────── screenshots I/O ─────────────────────────────
const readAsDataURL = (file) => new Promise((ok, fail) => {
  const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = fail; r.readAsDataURL(file);
});
const uploadShot = (tradeId, data, kind, caption) => api("POST", `/api/trades/${tradeId}/screenshots`, { data, kind, caption });

function setupDropzone(zone, input, onFiles) {
  const images = (list) => [...list].filter((f) => f.type.startsWith("image/"));
  zone.onclick = () => input.click();
  input.onchange = () => { const f = images(input.files); if (f.length) onFiles(f); input.value = ""; };
  zone.ondragover = (e) => { e.preventDefault(); zone.classList.add("drag"); };
  zone.ondragleave = () => zone.classList.remove("drag");
  zone.ondrop = (e) => { e.preventDefault(); zone.classList.remove("drag"); const f = images(e.dataTransfer.files); if (f.length) onFiles(f); };
  currentPasteHandler = (e) => {
    const f = [...(e.clipboardData?.items || [])].filter((i) => i.type.startsWith("image/")).map((i) => i.getAsFile());
    if (f.length) { e.preventDefault(); onFiles(f); }
  };
}

// ───────────────────────────── form ─────────────────────────────
async function renderForm(id, draft = {}) {
  const t = id ? await api("GET", `/api/trades/${id}`) : {
    direction: "long", status: "closed", opened_at: "", closed_at: nowLocal(), fees: "", tags: [], mistakes: [], screenshots: [],
    ...draft,
  };
  if (id && !t.pnl_manual) t.pnl = null; // авто-PnL не подставляем в поле «вручную», иначе он «замёрзнет»
  const m = state.meta;
  const { strategies: playbook } = await api("GET", "/api/strategies");
  const pending = []; // новые скриншоты: {data, kind, caption}
  const dl = (name, list) => `<datalist id="${name}">${list.map((x) => `<option value="${esc(x)}">`).join("")}</datalist>`;
  const v = (k) => esc(t[k] ?? "");
  const field = (key, label, attrs = "", wide = false) =>
    `<label class="field ${wide ? "wide" : ""}"><span>${label}</span><input name="${key}" value="${v(key)}" ${attrs}></label>`;
  const nfield = (key, label, ph = "") => field(key, label, `type="text" inputmode="decimal" class="mono" placeholder="${ph}"`);
  const area = (key, label, ph, rows = 3) =>
    `<label class="field wide"><span>${label}</span><textarea name="${key}" rows="${rows}" placeholder="${ph}">${v(key)}</textarea></label>`;
  const seg = (name, options, cur) => `<div class="seg" data-name="${name}">${options.map(([val, lab]) =>
    `<button type="button" data-v="${val}" class="${String(cur ?? "") === val ? "on" : ""}">${lab}</button>`).join("")}</div>`;

  app.innerHTML = `
    <div class="page-head"><div><a class="muted" href="${id ? `#/trade/${id}` : "#/trades"}">← Назад</a>
      <h1 style="margin-top:4px">${id ? `Редактирование #${id}` : "Новая сделка"}</h1></div></div>
    ${dl("dl-symbols", m.symbols)}${dl("dl-strategies", m.strategies)}${dl("dl-markets", ["Крипто", "Форекс", "Акции", "Фьючерсы", "Опционы", ...m.markets])}
    ${dl("dl-accounts", m.accounts)}${dl("dl-tf", ["M1", "M5", "M15", "M30", "H1", "H4", "D1", "W1", ...m.timeframes])}
    <form id="tf" class="form" autocomplete="off">
      <div class="panel"><h2>Основное</h2><div class="fields">
        ${field("symbol", 'Инструмент <span class="req">*</span>', 'list="dl-symbols" required placeholder="BTCUSDT" style="text-transform:uppercase"')}
        <div class="field"><span>Направление</span>${seg("direction", [["long", "Long"], ["short", "Short"]], t.direction)}</div>
        <div class="field"><span>Статус</span>${seg("status", [["closed", "Закрыта"], ["open", "Открыта"]], t.status)}</div>
        ${field("market", "Рынок", 'list="dl-markets" placeholder="Крипто"')}
        ${field("account", "Счёт / биржа", 'list="dl-accounts" placeholder="Bybit"')}
        <label class="field"><span>Открыта <span class="req">*</span></span><input name="opened_at" value="${v("opened_at")}" type="datetime-local" required>
          <small class="hint" id="session-hint"></small></label>
        ${field("closed_at", "Закрыта", 'type="datetime-local"')}
      </div></div>
      <div class="panel"><h2>Цены и риск</h2><div class="fields">
        ${nfield("entry_price", "Цена входа")}${nfield("exit_price", t.exit_estimated ? "Цена выхода (расчёт по R)" : "Цена выхода")}
        ${nfield("stop_loss", 'Стоп-лосс <span class="req">*</span>')}${nfield("take_profit", "Тейк-профит")}
        <div class="money-fields fields field wide" ${isR() ? "hidden" : ""}>
          ${nfield("quantity", "Объём (кол-во)")}${nfield("fees", "Комиссии", "0")}
          ${nfield("risk_amount", "Риск, $", "авто по стопу")}${nfield("pnl", "PnL вручную", "авто")}</div>
        <div class="field wide"><div class="preview-calc" id="calc"></div>
          <span class="hint">${isR() ? "Результат считается в R: (выход − вход) ÷ (вход − стоп). +2R — прибыль в 2 раза больше риска, −1R — сработал стоп. Объём не нужен."
            : "PnL считается как (выход − вход) × объём − комиссии. Для фьючерсов/форекса с множителем контракта введите PnL вручную."}</span></div>
      </div></div>
      <div id="form-forecast" class="full" aria-live="polite" hidden></div>
      <div class="panel full"><h2>Стратегия и анализ</h2><div class="fields">
        ${field("strategy", "Стратегия", 'list="dl-strategies" placeholder="Пробой уровня"')}
        <div class="field wide" id="checklist" hidden></div>
        ${field("timeframe", "Таймфрейм", 'list="dl-tf" placeholder="H1"')}
        <label class="field"><span>Теги (через запятую)</span><input name="tags" value="${esc(t.tags.join(", "))}" placeholder="тренд, новости"></label>
        <label class="field"><span>Ошибки (через запятую)</span><input name="mistakes" value="${esc(t.mistakes.join(", "))}" placeholder="ранний вход, FOMO"></label>
        <div class="field"><span>Оценка исполнения</span><div class="rating-input" id="rating">${[1, 2, 3, 4, 5].map((n) =>
          `<button type="button" data-n="${n}" class="${n <= (t.rating || 0) ? "on" : ""}">★</button>`).join("")}</div></div>
        <div class="field"><span>Следовал плану?</span>${seg("followed_plan", [["1", "Да"], ["0", "Нет"], ["", "—"]], t.followed_plan)}</div>
        ${area("setup", "Почему открыл сделку (сетап, аргументы за вход)", "Что увидел на графике, какие условия стратегии выполнились…", 4)}
        ${area("exit_reason", "Причина выхода", "Сработал стоп / тейк, вышел вручную потому что…")}
        ${area("emotions", "Эмоции и состояние", "Спокоен, торопился, после серии убытков…")}
        ${area("lessons", "Уроки / выводы", "Что сделаю иначе в следующий раз")}
        ${area("notes", "Заметки", "Новости, контекст рынка, ссылки", 2)}
      </div></div>
      <div class="panel full"><h2>Скриншоты</h2>
        <div class="dropzone" id="dz">Перетащите изображения сюда, нажмите <b>Ctrl+V</b> (скриншот из буфера) или кликните, чтобы выбрать файлы
          <input type="file" accept="image/*" multiple hidden id="file"></div>
        <div class="shots" id="shots"></div>
      </div>
      <div class="full sticky-actions">
        <a class="btn" href="${id ? `#/trade/${id}` : "#/trades"}">Отмена</a>
        <button class="btn btn-primary" type="submit" id="save">${id ? "Сохранить" : "Записать сделку"}</button>
      </div>
    </form>`;

  const form = $("#tf");
  enhanceCombos(form);
  // чек-лист: правила выбранной стратегии из плейбука
  let checklistRules = [];
  const prevChecked = new Set(t.rules_checked || []);
  function drawChecklist() {
    const st = playbook.find((x) => x.name.toLowerCase() === form.strategy.value.trim().toLowerCase());
    const box = $("#checklist");
    const keep = new Set($$("input[data-rule]:checked", box).map((x) => x.dataset.rule));
    checklistRules = st ? st.rules : [];
    box.hidden = !checklistRules.length;
    box.innerHTML = checklistRules.length ? `<span>Чек-лист «${esc(st.name)}» — отметьте выполненные правила</span>
      <div class="checklist">${checklistRules.map((r) => `<label class="check-item"><input type="checkbox" data-rule="${esc(r)}"
        ${keep.has(r) || prevChecked.has(r) ? "checked" : ""}><span>${esc(r)}</span></label>`).join("")}</div>` : "";
  }
  const segVal = {};
  const refreshForecast = id ? () => {} : bindForecast(form, () => segVal.direction);
  if (id) showTradeForecast($("#form-forecast"), id);
  $$(".seg", form).forEach((s) => {
    segVal[s.dataset.name] = $(".on", s)?.dataset.v ?? "";
    s.onclick = (e) => {
      const b = e.target.closest("button"); if (!b) return;
      $$("button", s).forEach((x) => x.classList.toggle("on", x === b));
      segVal[s.dataset.name] = b.dataset.v; updateCalc();
      refreshForecast();
    };
  });
  let rating = t.rating || null;
  $("#rating").onclick = (e) => {
    const b = e.target.closest("button"); if (!b) return;
    rating = rating === +b.dataset.n ? null : +b.dataset.n;
    $$("#rating button").forEach((x) => x.classList.toggle("on", +x.dataset.n <= (rating || 0)));
  };
  if (!t.symbol) form.symbol.focus();
  refreshForecast();

  const parse = (s) => { const x = String(s ?? "").replace(/\s/g, "").replace(",", "."); return x === "" || isNaN(+x) ? null : +x; };
  const drawSession = () => {
    const k = t.imported_session || sessionOf(form.opened_at.value);
    $("#session-hint").innerHTML = k ? `Сессия: <b>${SESSION_NAMES[k]}</b>` : "Сессия определится по времени входа";
  };
  form.opened_at.addEventListener("input", drawSession);
  drawSession();
  function updateCalc() {
    const g = (k) => parse(form[k].value);
    const e = g("entry_price"), x = g("exit_price"), q = g("quantity"), sl = g("stop_loss"), fees = g("fees") || 0;
    const sign = segVal.direction === "short" ? -1 : 1;
    let pnl = g("pnl"); const manual = pnl != null;
    if (!manual && e != null && x != null && q != null) pnl = (x - e) * q * sign - fees;
    const risk = g("risk_amount") || (e != null && sl != null && q ? Math.abs(e - sl) * q : null);
    let r = pnl != null && risk ? pnl / risk : null;
    if (r == null && e != null && x != null && sl != null && e !== sl) r = (x - e) * sign / Math.abs(e - sl);
    if (t.exit_estimated && x === t.exit_price) {
      r = t.imported_r;
      if (!manual) pnl = null;
    }
    if (r == null) r = t.imported_r ?? null;
    const tp = g("take_profit");
    const plannedRR = e != null && sl != null && tp != null && e !== sl ? Math.abs(tp - e) / Math.abs(e - sl) : null;
    $("#calc").innerHTML = isR() ? `
      <span>Результат: <b class="${cls(r)}">${segVal.status === "open" ? "— (открыта)" : rr(r)}</b></span>
      <span>Стоп: <b>${e != null && sl != null ? num(+Math.abs(e - sl).toFixed(8)) : "—"}</b> <span class="muted">в цене</span></span>
      <span>План R:R: <b>${plannedRR ? "1:" + nf2.format(plannedRR) : "—"}</b></span>` : `
      <span>PnL: <b class="${cls(pnl)}">${segVal.status === "open" ? "— (открыта)" : money(pnl)}</b>${manual ? " <span class='muted'>(вручную)</span>" : ""}</span>
      <span>Риск: <b>${risk ? nf2.format(risk) : "—"}</b></span>
      <span>R: <b class="${cls(r)}">${segVal.status === "open" ? "—" : rr(r)}</b></span>
      <span>План R:R: <b>${plannedRR ? "1:" + nf2.format(plannedRR) : "—"}</b></span>`;
  }
  form.addEventListener("input", updateCalc);
  form.strategy.addEventListener("input", drawChecklist);
  drawChecklist();
  updateCalc();

  // скриншоты
  const shotsBox = $("#shots");
  const kindSelect = (cur) => `<select data-role="kind">${Object.entries(KINDS).map(([k, l]) => `<option value="${k}" ${k === cur ? "selected" : ""}>${l}</option>`).join("")}</select>`;
  function drawShots() {
    shotsBox.innerHTML =
      t.screenshots.map((s) => `<div class="shot" data-id="${s.id}"><img src="${esc(s.url)}" alt="">
        <div class="shot-meta">${kindSelect(s.kind)}<input data-role="caption" value="${esc(s.caption || "")}" placeholder="подпись">
        <button type="button" class="btn btn-sm btn-danger" data-role="del" title="Удалить">✕</button></div></div>`).join("") +
      pending.map((p, i) => `<div class="shot" data-pending="${i}"><img src="${p.data}" alt="">
        <div class="shot-meta">${kindSelect(p.kind)}<input data-role="caption" value="${esc(p.caption)}" placeholder="подпись">
        <button type="button" class="btn btn-sm btn-danger" data-role="del" title="Убрать">✕</button></div></div>`).join("");
    $$(".shot", shotsBox).forEach((card) => {
      const pi = card.dataset.pending, sid = card.dataset.id;
      $("img", card).onclick = () => { $("#lightbox img").src = $("img", card).src; $("#lightbox .lightbox-caption").textContent = ""; $("#lightbox").hidden = false; };
      $("#lightbox").onclick = () => ($("#lightbox").hidden = true);
      const kindEl = $("[data-role=kind]", card), capEl = $("[data-role=caption]", card);
      const sync = async () => {
        if (pi != null) { pending[pi].kind = kindEl.value; pending[pi].caption = capEl.value; return; }
        try { await api("PATCH", `/api/screenshots/${sid}`, { kind: kindEl.value, caption: capEl.value }); }
        catch (err) { toast(err.message, true); }
      };
      kindEl.onchange = sync; capEl.onchange = sync;
      $("[data-role=del]", card).onclick = async () => {
        if (pi != null) { pending.splice(+pi, 1); return drawShots(); }
        if (!(await confirmDialog("Удалить этот скриншот?\nИзображение будет удалено без возможности восстановления."))) return;
        await api("DELETE", `/api/screenshots/${sid}`);
        t.screenshots = t.screenshots.filter((s) => String(s.id) !== sid); drawShots();
      };
    });
  }
  setupDropzone($("#dz"), $("#file"), async (files) => {
    const firstKind = t.screenshots.length + pending.length === 0 ? "entry" : "other";
    for (const [i, f] of files.entries()) pending.push({ data: await readAsDataURL(f), kind: i === 0 ? firstKind : "other", caption: "" });
    drawShots();
  });
  drawShots();

  form.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.ctrlKey) { e.preventDefault(); form.requestSubmit(); } });
  form.onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const body = Object.fromEntries([...fd.entries()].filter(([k]) => k !== "file"));
    Object.assign(body, segVal, { rating });
    body.tags = body.tags.split(","); body.mistakes = body.mistakes.split(",");
    if (checklistRules.length) {
      body.rules_checked = $$("#checklist input[data-rule]:checked").map((x) => x.dataset.rule);
      body.rules_total = checklistRules.length;
    } else if (!t.rules_total) { body.rules_checked = null; body.rules_total = null; }
    if (body.status === "open") { body.closed_at = ""; body.exit_price = ""; body.pnl = ""; }
    const btn = $("#save"); btn.disabled = true;
    try {
      const saved = id ? await api("PUT", `/api/trades/${id}`, body) : await api("POST", "/api/trades", body);
      for (const p of pending) await uploadShot(saved.id, p.data, p.kind, p.caption);
      toast(id ? "Сохранено" : `Сделка #${saved.id} записана`);
      location.hash = `#/trade/${saved.id}`;
    } catch (err) {
      toast(err.message, true); btn.disabled = false;
    }
  };
}

// ───────────────────────────── приложение ─────────────────────────────
async function shutdownApp() {
  if (!(await confirmDialog("Выключить журнал?\nВсе данные уже сохранены. Открыть журнал снова можно ярлыком «Trading Journal».", { ok: "Выключить", icon: "i-power" }))) return;
  try { await api("POST", "/api/shutdown"); } catch { /* сервер уже остановлен */ }
  document.body.innerHTML = `<div class="container"><div class="panel empty"><div class="big">Журнал выключен</div>
    Это окно можно закрыть. Чтобы снова открыть журнал — ярлык «Trading Journal» на рабочем столе или в меню «Пуск».</div></div>`;
  setTimeout(() => window.close(), 400);
}
// пульс: пока окно открыто, сервер в режиме приложения не выключается
setInterval(() => fetch("/api/health").catch(() => {}), 30000);
document.addEventListener("keydown", (e) => {
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) || document.querySelector("dialog[open]");
  if (!typing && !e.ctrlKey && !e.altKey && !e.metaKey && (e.key === "n" || e.key === "т")) { e.preventDefault(); location.hash = "#/new"; }
});
const compactNav = window.matchMedia("(max-width: 980px)");
function syncSidebar(openDrawer = false) {
  const drawer = compactNav.matches && openDrawer;
  const visible = compactNav.matches ? drawer : !document.documentElement.classList.contains("nav-collapsed");
  const sidebar = $("#sidebar"), button = $("#menu-btn");
  sidebar.classList.toggle("open", drawer);
  $("#sidebar-backdrop").classList.toggle("open", drawer);
  sidebar.inert = !visible;
  button.title = visible ? "Скрыть меню" : "Показать меню";
  button.setAttribute("aria-label", button.title);
  button.setAttribute("aria-expanded", String(visible));
}
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  localStorage.setItem("tj.theme", t);
  const use = $("#theme-toggle use");
  if (use) use.setAttribute("href", t === "dark" ? "#i-sun" : "#i-moon");
}
window.addEventListener("DOMContentLoaded", () => {
  applyTheme(localStorage.getItem("tj.theme") || "dark");
  $("#theme-toggle").onclick = () => {
    applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
    if (location.hash.startsWith("#/dashboard") || location.hash === "") route();
  };
  $("#menu-btn").onclick = () => {
    if (compactNav.matches) {
      syncSidebar(true);
      $("#menu-close").focus();
    } else {
      const collapsed = document.documentElement.classList.toggle("nav-collapsed");
      syncSidebar();
      localStorage.setItem("tj.nav.collapsed", collapsed ? "1" : "0");
    }
  };
  const closeDrawer = () => {
    syncSidebar();
    $("#menu-btn").focus({preventScroll:true});
  };
  $("#menu-close").onclick = $("#sidebar-backdrop").onclick = closeDrawer;
  $("#sidebar").addEventListener("click", e => {
    if (compactNav.matches && e.target.closest("a")) closeDrawer();
  });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && $("#sidebar.open") && !document.querySelector("dialog[open]")) closeDrawer();
  });
  compactNav.addEventListener("change", () => syncSidebar());
  route();
});
