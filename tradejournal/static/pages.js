"use strict";
/* Дополнительные страницы: календарь, плейбук стратегий, настройки. Использует хелперы из app.js. */

// ───────────────────────────── диалог-форма ─────────────────────────────
function openDialog({ title, fields, saveText = "Сохранить", onSave, onDelete, deleteText = "Удалить" }) {
  const dlg = document.createElement("dialog");
  dlg.className = "dialog";
  dlg.innerHTML = `
    <form method="dialog" class="dialog-body">
      <h3>${esc(title)}</h3>
      ${fields.map((f) => `<label class="field"><span>${esc(f.label)}</span>${
        f.type === "textarea"
          ? `<textarea name="${f.name}" rows="${f.rows || 4}" placeholder="${esc(f.placeholder || "")}">${esc(f.value ?? "")}</textarea>`
          : f.type === "select"
            ? `<select name="${f.name}">${f.options.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(f.value ?? "") ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>`
          : f.type === "checkbox"
            ? `<span class="check"><input type="checkbox" name="${f.name}" ${f.value ? "checked" : ""}> ${esc(f.hint || "")}</span>`
            : `<input name="${f.name}" value="${esc(f.value ?? "")}" placeholder="${esc(f.placeholder || "")}" ${f.attrs || ""}>`
      }${f.help ? `<small class="hint">${esc(f.help)}</small>` : ""}</label>`).join("")}
      <div class="dialog-actions">
        ${onDelete ? `<button type="button" class="btn btn-danger" data-act="delete">${esc(deleteText)}</button>` : ""}
        <span style="flex:1"></span>
        <button type="button" class="btn" data-act="cancel">Отмена</button>
        <button type="submit" class="btn btn-primary">${esc(saveText)}</button>
      </div>
    </form>`;
  document.body.appendChild(dlg);
  const form = $("form", dlg);
  const close = () => { dlg.close(); dlg.remove(); };
  $("[data-act=cancel]", dlg).onclick = close;
  dlg.addEventListener("cancel", () => dlg.remove());
  if (onDelete) $("[data-act=delete]", dlg).onclick = async () => {
    try { if (await onDelete()) close(); } catch (err) { toast(err.message, true); }
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const data = {};
    for (const f of fields) data[f.name] = f.type === "checkbox" ? form[f.name].checked : form[f.name].value;
    try { await onSave(data); close(); } catch (err) { toast(err.message, true); }
  };
  dlg.showModal();
  $("input, textarea", dlg)?.focus();
}

// ───────────────────────────── календарь ─────────────────────────────
const MONTHS = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];

PAGES.calendar = async () => {
  if (!state.calMonth) { const d = new Date(); state.calMonth = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; }
  const [y, m] = state.calMonth.split("-").map(Number);
  const first = new Date(y, m - 1, 1), last = new Date(y, m, 0);
  const f = state.filters;
  const q = new URLSearchParams({ date_from: ymd(first), date_to: ymd(last), groups: "none" });
  for (const k of ["symbol", "strategy", "direction", "account"]) if (f[k]) q.set(k, f[k]);
  const { summary: s } = await api("GET", `/api/stats?${q}`);
  const byDay = Object.fromEntries((s.daily || []).map((d) => [d.date, d]));
  const maxAbs = Math.max(1, ...(s.daily || []).map((d) => Math.abs(d.pnl)));
  const active = ["symbol", "strategy", "direction", "account"].filter((k) => f[k]).map((k) => esc(f[k]));

  const cells = [];
  const lead = (first.getDay() + 6) % 7;
  for (let i = 0; i < lead; i++) cells.push(null);
  for (let d = 1; d <= last.getDate(); d++) cells.push(new Date(y, m - 1, d));
  while (cells.length % 7) cells.push(null);
  const today = ymd(new Date());
  const weeks = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));

  const dayCell = (d) => {
    if (!d) return `<div class="cal-cell empty"></div>`;
    const key = ymd(d), info = byDay[key];
    const alpha = info ? (0.12 + 0.55 * Math.abs(info.pnl) / maxAbs).toFixed(2) : 0;
    const bg = info ? (info.pnl >= 0 ? `rgba(34,197,94,${alpha})` : `rgba(244,63,94,${alpha})`) : "";
    return `<div class="cal-cell ${info ? "has" : ""} ${key === today ? "today" : ""}" ${info ? `data-day="${key}"` : ""} style="${bg ? `background:${bg}` : ""}">
      <div class="cal-day">${d.getDate()}</div>
      ${info ? `<div class="cal-pnl">${res(info.pnl)}</div><div class="cal-sub">${info.trades} сд. · ${info.wins}W</div>` : ""}
    </div>`;
  };
  const weekTotal = (w) => {
    const days = w.filter(Boolean).map((d) => byDay[ymd(d)]).filter(Boolean);
    const pnl = days.reduce((a, d) => a + d.pnl, 0), n = days.reduce((a, d) => a + d.trades, 0);
    return `<div class="cal-week">${n ? `<div class="cal-pnl ${cls(pnl)}">${res(pnl)}</div><div class="cal-sub">${n} сд.</div>` : `<div class="cal-sub">—</div>`}</div>`;
  };

  app.innerHTML = `
    <div class="page-head"><h1>Календарь</h1>
      <div class="actions">
        <button class="btn" id="prev">‹</button>
        <div class="cal-title">${MONTHS[m - 1]} ${y}</div>
        <button class="btn" id="next">›</button>
        <button class="btn" id="today">Сегодня</button>
      </div></div>
    ${active.length ? `<p class="muted">Применены фильтры: ${active.join(", ")} — их можно сбросить на странице «Аналитика».</p>` : ""}
    <div class="kpis">
      <div class="kpi"><div class="label">${isR() ? "Результат за месяц" : "PnL за месяц"}</div><div class="value ${cls(s.net_pnl)}">${res(s.net_pnl)}</div>
        <div class="sub">${s.return_pct != null ? `${s.return_pct > 0 ? "+" : ""}${pct(s.return_pct)} к депозиту` : "&nbsp;"}</div></div>
      <div class="kpi"><div class="label">Сделок</div><div class="value">${s.trades}</div><div class="sub">WR ${pct(s.win_rate)}</div></div>
      <div class="kpi"><div class="label">Торговых дней</div><div class="value">${s.trading_days || 0}</div>
        <div class="sub">в плюс: ${s.green_days || 0} (${pct(s.green_days_pct)})</div></div>
      <div class="kpi"><div class="label">Лучший / худший день</div>
        <div class="value pos" style="font-size:18px">${s.best_day ? res(s.best_day.pnl) : "—"}</div>
        <div class="sub neg">${s.worst_day ? res(s.worst_day.pnl) : ""}</div></div>
    </div>
    <div class="panel cal">
      <div class="cal-grid">
        ${["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс", "Неделя"].map((d) => `<div class="cal-head">${d}</div>`).join("")}
        ${weeks.map((w) => w.map(dayCell).join("") + weekTotal(w)).join("")}
      </div>
    </div>`;
  const shift = (k) => { const d = new Date(y, m - 1 + k, 1); state.calMonth = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; PAGES.calendar(); };
  $("#prev").onclick = () => shift(-1);
  $("#next").onclick = () => shift(1);
  $("#today").onclick = () => { state.calMonth = null; PAGES.calendar(); };
  $$("[data-day]").forEach((el) => (el.onclick = () => {
    Object.assign(state.filters, { period: "custom", date_from: el.dataset.day, date_to: el.dataset.day, q: "" });
    saveFilters(); location.hash = "#/trades";
  }));
};

// ───────────────────────────── плейбук ─────────────────────────────
function strategyDialog(st) {
  openDialog({
    title: st?.id ? `Стратегия «${st.name}»` : "Новая стратегия",
    fields: [
      { name: "name", label: "Название", value: st?.name, placeholder: "Пробой уровня", attrs: "required" },
      { name: "description", label: "Описание: идея, рынок, таймфрейм, когда НЕ торговать", type: "textarea", value: st?.description, rows: 4 },
      { name: "rules", label: "Правила входа — по одному на строку", type: "textarea", rows: 7,
        value: (st?.rules || []).join("\n"), placeholder: "Цена выше EMA200 на H4\nПробой уровня закрытием свечи\nРиск не больше 1% депозита\nR:R не меньше 1:2",
        help: "Эти правила станут чек-листом в форме сделки — по ним считается дисциплина." },
      { name: "active", label: "Статус", type: "checkbox", value: st ? st.active : true, hint: "Активная (показывать в форме сделки)" },
    ],
    onSave: async (d) => {
      const saved = st?.id ? await api("PUT", `/api/strategies/${st.id}`, d) : await api("POST", "/api/strategies", d);
      toast(`Стратегия «${saved.name}» сохранена`); route();
    },
    onDelete: st?.id ? async () => {
      if (!(await confirmDialog(`Удалить «${st.name}» из плейбука?\nСделки останутся — у них сохранится название стратегии.`))) return false;
      await api("DELETE", `/api/strategies/${st.id}`); toast("Стратегия удалена"); route(); return true;
    } : null,
  });
}

PAGES.playbook = async () => {
  const [{ strategies }, stats] = await Promise.all([
    api("GET", "/api/strategies"), api("GET", "/api/stats?groups=strategy,rules"),
  ]);
  const byName = Object.fromEntries((stats.groups.strategy?.rows || []).map((r) => [r.key.toLowerCase(), r]));
  const known = new Set(strategies.map((s) => s.name.toLowerCase()));
  const orphans = (stats.groups.strategy?.rows || []).filter((r) => !known.has(r.key.toLowerCase()) && !r.key.startsWith("—"));
  const statLine = (r) => r ? `
    <div class="pb-stats">
      <div><span class="muted">Сделок</span><b>${r.trades}</b></div>
      <div><span class="muted">WR</span><b>${pct(r.win_rate)}</b></div>
      <div><span class="muted">${isR() ? "Сумма R" : "PnL"}</span><b class="${cls(r.net_pnl)}">${res(r.net_pnl)}</b></div>
      <div><span class="muted">PF</span><b>${r.profit_factor == null ? "∞" : nf2.format(r.profit_factor)}</b></div>
      <div><span class="muted">Ср. R</span><b class="${cls(r.avg_r)}">${rr(r.avg_r)}</b></div>
    </div>` : `<div class="muted pb-stats">Сделок по стратегии пока нет</div>`;
  app.innerHTML = `
    <div class="page-head"><div><h1>Плейбук</h1>
      <div class="muted">Ваши стратегии и правила входа. Правила становятся чек-листом при записи сделки.</div></div>
      <div class="actions"><button class="btn btn-primary" id="add">+ Новая стратегия</button></div></div>
    ${!strategies.length ? `<div class="panel empty"><div class="big">Плейбук пуст</div>
       Опишите свои стратегии и их правила — тогда в каждой сделке можно отмечать, какие правила выполнены,
       а аналитика покажет, сколько стоит их нарушение.</div>` : ""}
    <div class="pb-grid">
      ${strategies.map((st) => `
        <div class="panel pb-card ${st.active ? "" : "inactive"}">
          <div class="pb-head"><h3>${esc(st.name)}</h3>${st.active ? "" : `<span class="badge">архив</span>`}</div>
          ${st.description ? `<div class="note-block muted">${esc(st.description)}</div>` : ""}
          ${st.rules.length ? `<ol class="pb-rules">${st.rules.map((r) => `<li>${esc(r)}</li>`).join("")}</ol>` : `<div class="muted">Правила не заданы</div>`}
          ${statLine(byName[st.name.toLowerCase()])}
          <div class="pb-actions">
            <button class="btn btn-sm" data-edit="${st.id}">Редактировать</button>
            <button class="btn btn-sm" data-trades="${esc(st.name)}">Сделки →</button>
            <button class="btn btn-sm btn-danger" data-del-strategy="${st.id}" style="margin-left:auto" title="Удалить стратегию из плейбука">
              <svg class="ico"><use href="#i-trash"/></svg>Удалить</button>
          </div>
        </div>`).join("")}
    </div>
    ${orphans.length ? `<div class="panel" style="margin-top:16px"><h2>Стратегии из сделок, которых нет в плейбуке</h2>
      ${orphans.map((r) => `<div class="pb-orphan"><b>${esc(r.key)}</b> <span class="muted">${r.trades} сд. · ${res(r.net_pnl)}</span>
        <button class="btn btn-sm" data-adopt="${esc(r.key)}">Добавить в плейбук</button></div>`).join("")}</div>` : ""}`;
  $("#add").onclick = () => strategyDialog(null);
  $$("[data-edit]").forEach((b) => (b.onclick = () => strategyDialog(strategies.find((s) => s.id === +b.dataset.edit))));
  $$("[data-adopt]").forEach((b) => (b.onclick = () => strategyDialog({ name: b.dataset.adopt, active: true, rules: [] })));
  $$("[data-del-strategy]").forEach((b) => (b.onclick = async () => {
    const st = strategies.find((s) => s.id === +b.dataset.delStrategy);
    if (!(await confirmDialog(`Удалить «${st.name}» из плейбука?\nСделки останутся — у них сохранится название стратегии, а сама стратегия появится в списке «Стратегии из сделок, которых нет в плейбуке».`))) return;
    try { await api("DELETE", `/api/strategies/${st.id}`); toast(`Стратегия «${st.name}» удалена`); route(); }
    catch (err) { toast(err.message, true); }
  }));
  $$("[data-trades]").forEach((b) => (b.onclick = () => {
    Object.assign(state.filters, { strategy: b.dataset.trades, period: "all" }); saveFilters(); location.hash = "#/trades";
  }));
};

// ───────────────────────────── настройки ─────────────────────────────
function accountDialog(acc) {
  const existing = acc && !acc.isNew;
  openDialog({
    title: existing ? `Счёт «${acc.name}»` : "Новый счёт",
    fields: [
      { name: "name", label: "Название (как в поле «Счёт / биржа» у сделок)", value: acc?.name, placeholder: "Bybit", attrs: "required" },
      { name: "currency", label: "Валюта", value: acc?.currency || "USD", placeholder: "USD" },
      { name: "starting_balance", label: "Начальный депозит", value: acc?.starting_balance ?? "", attrs: 'inputmode="decimal" class="mono"',
        help: "Нужен для доходности в %, просадки в % и риска на сделку в % от депозита." },
      { name: "notes", label: "Заметки", type: "textarea", rows: 2, value: acc?.notes },
    ],
    onSave: async (d) => {
      if (existing) await api("PUT", `/api/accounts/${encodeURIComponent(acc.name)}`, d);
      else await api("POST", "/api/accounts", d);
      toast("Счёт сохранён"); route();
    },
    onDelete: existing ? async () => {
      if (!(await confirmDialog(`Удалить счёт «${acc.name}»?\nСделки останутся, удалится только депозит счёта.`))) return false;
      await api("DELETE", `/api/accounts/${encodeURIComponent(acc.name)}`); toast("Счёт удалён"); route(); return true;
    } : null,
  });
}

PAGES.settings = async () => {
  const { accounts } = await api("GET", "/api/accounts");
  const known = new Set(accounts.map((a) => a.name.toLowerCase()));
  const unregistered = state.meta.accounts.filter((a) => !known.has(a.toLowerCase()));
  app.innerHTML = `
    <div class="page-head"><h1>Настройки</h1></div>
    <div class="stack">
      <div class="panel" ${isR() ? "hidden" : ""}>
        <div class="page-head" style="margin-bottom:8px"><h2 style="margin:0">Счета и депозит</h2>
          <button class="btn btn-sm btn-primary" id="add-acc">+ Счёт</button></div>
        ${accounts.length ? `<div class="table-wrap"><table>
          <thead><tr><th>Счёт</th><th>Валюта</th><th class="num">Начальный депозит</th><th class="num">Реализованный PnL</th>
            <th class="num">Баланс</th><th class="num">Сделок</th><th></th></tr></thead>
          <tbody>${accounts.map((a) => `<tr><td><b>${esc(a.name)}</b>${a.notes ? `<div class="muted">${esc(a.notes)}</div>` : ""}</td>
            <td>${esc(a.currency)}</td><td class="num">${nf2.format(a.starting_balance)}</td>
            <td class="num ${cls(a.realized_pnl)}">${money(a.realized_pnl)}</td><td class="num"><b>${nf2.format(a.balance)}</b></td>
            <td class="num">${a.trades}</td><td><button class="btn btn-sm" data-acc="${esc(a.name)}">Изменить</button></td></tr>`).join("")}</tbody>
        </table></div>` : `<p class="muted">Добавьте счёт с начальным депозитом — аналитика начнёт показывать доходность и риск в процентах.</p>`}
        ${unregistered.length ? `<p class="muted" style="margin-top:12px">В сделках встречаются счета без депозита:
          ${unregistered.map((a) => `<button class="btn btn-sm" data-new-acc="${esc(a)}">${esc(a)} +</button>`).join(" ")}</p>` : ""}
      </div>
      <div class="panel"><h2>Данные</h2>
        <p>Папка с базой и скриншотами: <code class="mono">${esc(state.meta.data_dir)}</code></p>
        <p class="muted">Резервная копия создаётся автоматически раз в день при запуске (хранятся 30 последних).</p>
        <div class="actions" style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn" id="backup">Сделать резервную копию сейчас</button>
          <a class="btn" href="/api/export.csv">Экспорт всех сделок в CSV</a>
        </div>
      </div>
      <div class="panel"><div class="panel-head"><div><h2 style="margin:0 0 4px">Единицы результата</h2>
        <div class="muted">По умолчанию всё считается в <b>R</b> — результат относительно риска: (выход − вход) ÷ (вход − стоп).
          Деньги, объём, комиссии и % депозита скрыты.</div></div>
        <label class="switch"><input type="checkbox" id="show-money" ${state.meta.show_money ? "checked" : ""}><span></span> Показывать в деньгах</label></div></div>
      <div class="panel"><h2>Приложение</h2>
        <p class="muted">Trading Journal ${esc(state.meta.version || "")}. Горячие клавиши: <b>Ctrl+K</b> — поиск и команды, <b>N</b> — новая сделка, <b>Ctrl+Enter</b> — сохранить,
          <b>Ctrl+V</b> — вставить скриншот, <b>Esc</b> — закрыть просмотр.</p>
        <button class="btn btn-danger" id="shutdown">Выключить журнал</button>
      </div>
    </div>`;
  $("#add-acc").onclick = () => accountDialog(null);
  $$("[data-acc]").forEach((b) => (b.onclick = () => accountDialog(accounts.find((a) => a.name === b.dataset.acc))));
  $$("[data-new-acc]").forEach((b) => (b.onclick = () => accountDialog({ name: b.dataset.newAcc, currency: "USD", starting_balance: "" , isNew: true })));
  $("#backup").onclick = async () => { const r = await api("POST", "/api/backup"); toast(`Копия сохранена: ${r.path.split(/[\\/]/).pop()}`); };
  $("#shutdown").onclick = shutdownApp;
  $("#show-money").onchange = async (e) => {
    await api("PUT", "/api/settings", { show_money: e.target.checked });
    toast(e.target.checked ? "Результат показывается в деньгах" : "Результат показывается в R"); route();
  };
};
