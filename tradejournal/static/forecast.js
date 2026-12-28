"use strict";

const FC_FIELDS = ["symbol", "strategy", "timeframe", "opened_at", "entry_price", "stop_loss", "take_profit"];
const FC_FACTORS = { symbol: "Инструмент", direction: "Сторона", strategy: "Стратегия", timeframe: "Таймфрейм", session: "Сессия", rr: "План R:R" };
const FC_LABELS = { W: "Прибыль", L: "Убыток", D: "Безубыток" };
const fcPercent = (v) => (v * 100).toFixed(1).replace(".", ",") + "%";
const fcScore = (v) => v.toFixed(3).replace(".", ",");
const fcIcon = '<svg class="ico"><use href="#i-forecast"/></svg>';
let forecastDraft = null;

function takeForecastDraft() {
  const draft = forecastDraft || {};
  forecastDraft = null;
  return draft;
}

function readScenario(form, direction) {
  const values = Object.fromEntries(FC_FIELDS.map(k => [k, form.elements.namedItem(k).value.trim()]));
  return { ...values, direction };
}

function distribution(p) {
  return `<div class="fc-bar" aria-hidden="true">${Object.entries(p).map(([k, v]) =>
    `<i class="fc-${k}" style="width:${100 * v}%"></i>`).join("")}</div>`;
}

function outcomeNumbers(p) {
  // Распределяем остаток округления так, чтобы на экране было ровно 100,0%.
  const tenths = Object.keys(FC_LABELS).map(k => ({ k, x: p[k] * 1000, n: Math.floor(p[k] * 1000) }));
  const remainder = 1000 - tenths.reduce((sum, a) => sum + a.n, 0);
  tenths.sort((a, b) => (b.x - b.n) - (a.x - a.n)).slice(0, remainder).forEach(a => a.n++);
  const shown = Object.fromEntries(tenths.map(a => [a.k, fcPercent(a.n / 1000)]));
  return `<div class="fc-numbers">${Object.entries(FC_LABELS).map(([k, label]) =>
    `<div><span><i class="fc-dot fc-${k}"></i>${label}</span><b>${shown[k]}</b></div>`).join("")}</div>`;
}

function fcInsufficient(d) {
  return `<div class="fc-copy">Для прогноза нужно ${d.minimum} закрытых сделок с известным исходом. До выбранного входа доступно ${d.n}.</div>`;
}

function compactForecast(d, title, caption) {
  const p = d.probabilities;
  const header = $("#tf") ? `<span class="fc-link">${fcIcon} ${title}</span>`
    : `<a class="fc-link" href="#/forecast">${fcIcon} ${title} ↗</a>`;
  return `<section class="panel fc-mini">
    <div>${header}<div class="fc-copy">${caption}</div>
      ${p && d.exact < 10 ? `<small class="muted">Мало совпадений по всем признакам (${d.exact}). Оценка предварительная.</small>` : ""}</div>
    ${p ? `<div>${outcomeNumbers(p)}${distribution(p)}</div>` : fcInsufficient(d)}
  </section>`;
}

async function showTradeForecast(box, id) {
  try {
    const d = await api("GET", `/api/trades/${id}/forecast`);
    if (!box.isConnected) return;
    const time = dt((d.captured_at || d.cutoff).slice(0, 16));
    const label = d.captured_at ? "ИИ-прогноз при записи" : "ИИ-прогноз · пересчёт на дату входа";
    const caption = d.captured_at
      ? `Сохранён ${time} · Сделок в обучении — ${d.n}<br>${d.factors.map(f => esc(f.value)).join(" · ")}`
      : `До ${time} доступно сделок — ${d.n}. В проверку новых прогнозов эта оценка не входит.`;
    box.innerHTML = compactForecast(d, label, caption + (d.actual ? `<br>Факт — ${FC_LABELS[d.actual].toLowerCase()}` : ""));
    box.hidden = false;
  } catch {
    // Не блокируем работу с карточкой при недоступности прогноза.
    box.hidden = true;
  }
}

// Один и тот же расчёт в форме сделки и в отдельном сценарии. Просмотр не пишет в журнал.
function bindForecast(form, direction, page = false) {
  const box = $(page ? "#fc-result" : "#form-forecast");
  const history = $("#fc-history"), record = $("#fc-record");
  let timer, seq = 0;
  function refresh() {
    clearTimeout(timer);
    const current = ++seq;
    const draft = readScenario(form, direction());
    const inputsReady = draft.symbol && draft.opened_at;
    box.hidden = !page && !inputsReady;
    if (!inputsReady) {
      box.innerHTML = '<div class="fc-copy">Укажи инструмент и время входа для расчёта.</div>';
      if (page) {
        $("#fc-count").textContent = "";
        history.innerHTML = record.innerHTML = "";
      }
      box.removeAttribute("aria-busy");
      return;
    }
    box.setAttribute("aria-busy", "true");
    timer = setTimeout(async () => {
      if (!box.isConnected) return;
      try {
        const d = await api("POST", "/api/forecast", { ...draft, detail: page });
        if (current !== seq || !box.isConnected) return;
        if (page) {
          box.innerHTML = scenarioResult(d, draft);
          history.innerHTML = historyPanel(d);
          record.innerHTML = recordPanel(d.record);
          $("#fc-count").textContent = `Сделок в обучении — ${d.n}`;
        } else {
          const open = $("[data-name=status] .on", form)?.dataset.v === "open";
          const demo = form.elements.namedItem("tags").value.split(/[,;]+/).some(s => s.trim().toLowerCase() === "демо");
          const caption = demo ? "Демо-сделка не участвует в обучении и проверке." : open
            ? "Прогноз сохранится вместе с открытой сделкой."
            : "Пересчёт по истории до входа. Для фиксации прогноза запиши сделку открытой.";
          box.innerHTML = compactForecast(d, "ИИ-прогноз", `${d.n} сделок · ${caption}`);
        }
      } catch (err) {
        if (current !== seq || !box.isConnected) return;
        box.innerHTML = `<div class="fc-copy">Прогноз недоступен. ${esc(err.message)}</div>`;
        if (page) {
          $("#fc-count").textContent = "";
          history.innerHTML = record.innerHTML = "";
        }
      } finally {
        if (current === seq) box.removeAttribute("aria-busy");
      }
    }, 180);
  }
  form.addEventListener("input", (e) => { if (FC_FIELDS.includes(e.target.name) || e.target.name === "tags") refresh(); });
  return refresh;
}

function scenarioResult(d, draft) {
  const p = d.probabilities;
  const title = `<div class="fc-title">${avatar(draft.symbol.toUpperCase())}<b>${esc(draft.symbol.toUpperCase())}</b>${dirPill(draft.direction)}
    <small>${shortDate(draft.opened_at)} · ${esc(draft.opened_at.slice(11, 16))}</small></div>`;
  if (!p) return title + fcInsufficient(d);
  const sparse = d.exact < 10;
  const match = `Совпадений по всем признакам — ${d.exact} из ${d.n}.`;
  const planned = ["entry_price", "stop_loss", "take_profit"].every(k => draft[k]);
  return `${title}
    ${outcomeNumbers(p)}${distribution(p)}
    <div class="fc-base">Доля прибыльных сделок в истории <b>${fcPercent(d.counts.W / d.n)}</b>
      <span>${d.counts.W} из ${d.n}</span></div>
    <div class="fc-match ${sparse ? "fc-sparse" : ""}">${match} ${sparse ? "Мало похожих сделок. Оценка предварительная." : ""}
      ${d.history.n && d.history.model > d.history.base ? "На истории прогноз по общей доле прибыльных сделок точнее модели." : ""}</div>
    <div class="fc-factors">
      <div class="fc-row fc-labels"><span>Признаки</span><span>В плюсе</span><span>Доля</span></div>
      ${d.factors.map(f => `<div class="fc-row"><div><small>${FC_FACTORS[f.key]}</small>${esc(f.value)}</div>
        <span>${f.n ? `${f.wins} из ${f.n}` : "нет данных"}</span>
        <div class="fc-share">${f.n ? `<span><i style="width:${100 * f.wins / f.n}%"></i></span>${fcPercent(f.wins / f.n)}` : "—"}</div></div>`).join("")}
    </div>
    <div class="fc-copy">${planned && !d.factors.some(f => f.key === "rr")
      ? "План R:R пропущен. Проверь расположение стопа и цели относительно входа."
      : "В каждой строке показана история по одному признаку. Модель учитывает их вместе и снижает вес редких значений."}</div>`;
}

function scoreChart(score) {
  if (score.n < 2) return "";
  const points = score.curve;
  const ys = points.flatMap(a => a.slice(1));
  const low = Math.max(0, Math.min(...ys) - 0.008), high = Math.max(...ys) + 0.008;
  const line = (column, color, dash) => `<polyline points="${points.map(a =>
    `${(a[0] - 1) / (score.n - 1) * 480},${(high - a[column]) / (high - low) * 84 + 4}`).join(" ")}"
    vector-effect="non-scaling-stroke" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-dasharray="${dash}"/>`;
  return `<div class="fc-chart"><svg viewBox="0 0 480 92" preserveAspectRatio="none" role="img" aria-label="Средняя ошибка по мере проверки прогнозов">
    ${line(2, "var(--muted)", "5 4")}${line(1, "var(--accent)", "none")}</svg>
    <div><span>Первый прогноз</span><span>Проверено · ${score.n}</span></div></div>`;
}

function errorPair(score) {
  return `<div class="fc-errors"><span><i class="fc-dot fc-W"></i>Модель <b>${fcScore(score.model)}</b></span>
    <span><i class="fc-dot fc-D"></i>База <b>${fcScore(score.base)}</b></span></div>`;
}

function historyPanel(d) {
  const s = d.history;
  const verdict = !s.n ? "Пока нет прогнозов для проверки."
    : Math.abs(s.model - s.base) < 0.001 ? "На истории ошибки модели и базы почти равны."
    : s.model > s.base ? "На истории обычная доля прибыльных сделок точнее модели."
    : "На этой истории у модели ошибка ниже, чем у базы.";
  return `<h2>Проверка на истории</h2>
    <strong>${verdict}</strong>
    ${s.n ? errorPair(s) + scoreChart(s) : ""}
    <div class="fc-copy">Ошибка Брайера для вероятности прибыли. Чем ближе к нулю, тем лучше. База использует общую долю прибыльных сделок со сглаживанием.</div>
    <div class="fc-copy">Для каждой проверки доступны только более ранние результаты. ${d.unknown_close ?
      `У ${d.unknown_close} сделок время выхода неизвестно. Для расчёта считаем их исход известным со следующего дня. Часть признаков восстановлена по скриншотам.` : ""}</div>`;
}

function recordPanel(r) {
  return `<h2>Прогнозы до закрытия · ${r.n}</h2>
    ${r.n ? `<strong>Проверено по факту · ${r.score.n} из ${r.n}</strong>
      ${r.score.n ? errorPair(r.score) : ""}
      ${r.recent.map(a => `<a class="fc-saved" href="#/trade/${a.id}">
        <div><b>${esc(a.symbol)}</b> ${esc(a.direction)}<small>${esc(dt(a.captured_at.slice(0,16)))}</small></div>
        <b>${fcPercent(a.probability)}</b>
        <span>${a.actual ? FC_LABELS[a.actual] : a.status === "open" ? "Открыта" : "Нет итога"}</span></a>`).join("")}
      <div class="fc-copy">Последние записи · вероятность прибыли и факт. Учитываются сделки с известным итогом, закрытые позже минуты сохранения прогноза.</div>`
    : `<div class="fc-empty">${fcIcon}<strong>Первый прогноз появится после записи открытой сделки</strong>
        <div class="fc-copy">Заполни параметры и сохрани сделку со статусом «Открыта». После закрытия здесь появится её результат рядом с исходной вероятностью.</div></div>`}`;
}

PAGES.forecast = async (preset) => {
  const m = state.meta;
  const [symbol, tf] = /^([A-Z0-9]{2,20})-(M1|M3|M5|M15|M30|H1|H2|H4|D1)$/.exec(preset || "")?.slice(1) || [];
  const combo = (name, title, options, value = "") => `<label class="field"><span>${title}</span>
    <input name="${name}" list="fc-${name}" value="${esc(value)}" placeholder="${name === "symbol" ? "Например, AUDUSD" : "Не указано"}" ${name === "symbol" ? "required" : ""}>
    <datalist id="fc-${name}">${options.map(o => `<option value="${esc(o)}"></option>`).join("")}</datalist></label>`;
  const price = (name, title) => `<label class="field"><span>${title}</span><input name="${name}" inputmode="decimal" placeholder="—"></label>`;
  app.innerHTML = `<div class="page-head"><div><h1>ИИ-прогноз</h1>
    <div class="page-sub">Вероятности исходов по твоим сделкам. Без подключения к бирже.</div></div>
    <div class="fc-status"><i class="fc-dot fc-W"></i>Локальная модель <span id="fc-count"></span></div></div>
    <div class="fc-grid">
      <form class="panel fc-form" id="fc-form">
        <h2>Параметры входа</h2>
        <div class="fc-inputs">
          ${combo("symbol", "Инструмент", m.symbols, symbol || m.symbols[0])}
          <div class="field"><span>Направление</span><div class="seg">
            <button type="button" class="on" data-v="long" aria-pressed="true">Long</button>
            <button type="button" data-v="short" aria-pressed="false">Short</button></div></div>
          ${combo("strategy", "Стратегия", m.strategies)}
          ${combo("timeframe", "Таймфрейм", m.timeframes, tf || (symbol ? "" : m.timeframes[0]))}
          <label class="field wide"><span>Время входа · местное</span><input type="datetime-local" name="opened_at" value="${nowLocal()}" required></label>
        </div>
        <div class="fc-levels">${price("entry_price","Вход")}${price("stop_loss","Стоп")}${price("take_profit","Цель")}</div>
        <div class="fc-copy">Цены необязательны. По ним модель определит плановое отношение прибыли к риску.</div>
        <button type="submit" class="btn btn-primary">Перенести в новую сделку →</button>
        <div class="fc-copy">Проверка сценария не создаёт запись. Обучение обновляется после закрытия, исправления или удаления сделки.</div>
      </form>
      <section class="panel fc-result" id="fc-result" aria-live="polite"><div class="fc-copy">Считаю вероятности…</div></section>
      <section class="panel" id="fc-history"></section>
      <section class="panel" id="fc-record"></section>
    </div>
    <details class="panel fc-method"><summary>Как работает прогноз</summary>
      <p>Локальная байесовская модель учится на закрытых сделках с известным исходом. Сначала используется денежный результат, затем R, затем отметка W, L или D. Демо-сделки с тегом «демо» исключены.</p>
      <p>Для оценки нужны минимум 20 предыдущих результатов. Модель учитывает инструмент, направление, сессию, стратегию, таймфрейм и план R:R. Данные о выходе, заметки, оценки и ошибки в признаки не входят.</p>
      <p>Проверка на истории воспроизводит сделки по порядку. Новые прогнозы сохраняются отдельно при первой записи открытой позиции. Изменения в журнале влияют на следующие оценки. Модель не видит текущих котировок и не оценивает размер прибыли.</p>
    </details>`;
  const form = $("#fc-form");
  enhanceCombos(form);
  const direction = () => $(".seg .on", form).dataset.v;
  const refresh = bindForecast(form, direction, true);
  $$(".seg button", form).forEach(btn => btn.onclick = () => {
    $$(".seg button", form).forEach(el => {
      el.classList.toggle("on", el === btn);
      el.setAttribute("aria-pressed", String(el === btn));
    });
    refresh();
  });
  form.onsubmit = (e) => {
    e.preventDefault();
    const draft = readScenario(form, direction());
    if (!draft.symbol) return toast("Укажи инструмент", true);
    forecastDraft = { ...draft, status: "open", closed_at: "" };
    location.hash = "#/new";
  };
  refresh();
};
