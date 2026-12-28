"use strict";

(() => {
  const panel = $("#ta-panel"), symbol = $("#ta-symbol"), tf = $("#ta-tf");
  const button = $("#ta-start"), status = $("#ta-status"), result = $("#ta-result"), auto = $("#ta-auto");
  const labels = ["Рост", "Боковик", "Снижение"], colors = ["pos", "muted", "neg"];
  let sources, sequence = 0, timer, expiry, incoming;
  const stamp = t => new Date(t * 1000).toLocaleString("ru-RU", {
    day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit"
  });
  const price = n => new Intl.NumberFormat("ru-RU", { maximumSignificantDigits: Math.abs(n) < 0.1 ? 4 : 7 }).format(n);
  function percentages(p) {
    // Сумма показанных долей после округления должна оставаться равной 100%.
    const tenths = p.map(v => Math.floor(1000 * v));
    const order = [0, 1, 2].sort((a, b) => (1000*p[b] - tenths[b]) - (1000*p[a] - tenths[a]));
    const remainder = 1000 - tenths.reduce((s, v) => s + v, 0);
    for (const k of order.slice(0, remainder)) tenths[k]++;
    return tenths.map(n => (n/10).toFixed(1).replace(".", ",") + "%");
  }
  const option = v => `<option value="${esc(v)}">${esc(v)}</option>`;

  function cancel() {
    sequence++;
    clearTimeout(timer);
    incoming?.abort();
    incoming = null;
    button.disabled = false;
  }
  function stop() {
    cancel();
    panel.hidden = true;
    $("#qt-ai").setAttribute("aria-expanded", "false");
    auto.checked = false;
  }
  function reset() {
    cancel();
    result.replaceChildren();
    auto.checked = false;
    button.textContent = "Анализировать";
    status.textContent = sources ? `Источник — ${MarketData.provider(sources, symbol.value)}. Обучение и расчёты выполняются на компьютере.` : "";
  }
  function defaults() {
    if (!sources) return;
    const slot = $("#qt-main"), start = slot.dataset.start?.split(":").pop();
    const instrument = start === "US30USD" ? "US30" : start;
    const valid = MarketData.list(sources).includes(instrument);
    symbol.value = valid ? instrument : "";
    tf.value = sources.intervals[slot.dataset.period] ? slot.dataset.period : "";
    reset();
    if (!symbol.value) status.textContent = "Для этого инструмента нет источника данных. Выбери другой тикер для анализа.";
    else if (!tf.value) status.textContent = "Для ИИ-анализа выбери интервал от 1 минуты до 1 дня.";
  }
  $("#quotes").addEventListener("chartstart", defaults);
  $("#qt-ai").onclick = async () => {
    if (!panel.hidden) return stop();
    if (!$("#qt-pad").hidden) $("#qt-hide").click();
    panel.hidden = false;
    $("#qt-ai").setAttribute("aria-expanded", "true");
    if (sources) {
      if (result.childElementCount) status.textContent = "Последний расчёт. Для новых данных повтори анализ.";
      return;
    }
    button.disabled = true;
    try {
      sources = await api("GET", "/api/technical");
      const list = MarketData.list(sources);
      symbol.innerHTML = '<option value="">Выбери тикер</option>' + list.map(option).join("");
      tf.innerHTML = '<option value="">—</option>' + Object.keys(sources.intervals).map(option).join("");
      defaults();
    } catch { status.textContent = "Не удалось подключиться к журналу. Перезапусти приложение и открой панель снова."; }
  };
  $("#ta-hide").onclick = stop;
  symbol.onchange = tf.onchange = reset;
  window.addEventListener("hashchange", () => { if ($("#quotes").hidden) stop(); });

  function schedule() {
    clearTimeout(timer);
    if (!auto.checked || panel.hidden || !sources || !tf.value || !symbol.value) return;
    const ms = sources.intervals[tf.value] * 1000;
    timer = setTimeout(() => {
      if (document.hidden || button.disabled) schedule();
      else analyze(true);
    }, ms - Date.now() % ms + 5000);
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && auto.checked && !panel.hidden && !button.disabled) analyze(false);
  });
  auto.onchange = () => {
    if (auto.checked && (!symbol.value || !tf.value)) {
      auto.checked = false;
      $("#ta-select").reportValidity();
      return;
    }
    if (auto.checked && !result.childElementCount && !button.disabled) analyze(false);
    else schedule();
  };
  $("#ta-select").onsubmit = e => { e.preventDefault(); analyze(false); };
  async function analyze(update) {
    if (!sources || button.disabled || panel.hidden) return;
    cancel();
    const id = sequence, ticker = symbol.value, interval = tf.value;
    const controller = incoming = new AbortController();
    const timeout = setTimeout(() => controller.abort(), sources.gmo[ticker] ? 55000 : 18000);
    button.disabled = true;
    status.textContent = "Загружаю закрытые свечи и обновляю модель…";
    if (!update) result.replaceChildren();
    try {
      let bars = [];
      try {
        bars = await MarketData.load(sources, ticker, interval, controller.signal, {update});
      } catch {
        if (sequence !== id) return;
      }
      if (sequence !== id) return;
      const data = await api("POST", "/api/technical", { symbol: ticker, interval, bars, cache: !bars.length });
      if (sequence !== id) return;
      display(data);
      status.textContent = data.cache ? "Источник недоступен. Показаны данные из локальной истории." : "";
      button.textContent = "Обновить анализ";
    } catch (error) {
      if (sequence !== id) return;
      result.replaceChildren();
      status.textContent = "Анализ недоступен. " + (error.message.includes("Получено 0 из") ?
        "Нет данных от поставщика или в локальной истории. Проверь интернет и повтори запрос." : error.message);
    } finally {
      clearTimeout(timeout);
      if (sequence === id) { button.disabled = false; incoming = null; schedule(); }
    }
  }

  function spark(bars) {
    const values = bars.flatMap(b => [b[2], b[3], b[5], b[6]]);
    const low = Math.min(...values), high = Math.max(...values);
    const y = v => (7 + 94 * (high - v) / (high - low || 1)).toFixed(2);
    const x = i => 4 + 312 * i / Math.max(1, bars.length - 1);
    const line = (k, color) => `<polyline stroke="${color}" fill="none" stroke-width="1.5" points="${bars.map((b, i) => x(i) + "," + y(b[k])).join(" ")}"/>`;
    return `<svg class="ta-chart" viewBox="0 0 320 108" role="img" aria-label="Последние закрытые свечи и средние за 20 и 50 периодов">
      ${bars.map(([, o, h, l, c], i) => `<g stroke="var(--${c >= o ? "accent" : "neg"})">
        <line x1="${x(i)}" x2="${x(i)}" y1="${y(h)}" y2="${y(l)}"/>
        <line x1="${x(i)}" x2="${x(i)}" y1="${y(o)}" y2="${y(c)}" stroke-width="3.8" stroke-linecap="square"/></g>`).join("")}
      ${line(5, "var(--info)")}${line(6, "var(--warn)")}</svg>`;
  }
  function score(s) {
    if (!s.n) return "Пока нет проверенных прогнозов.";
    const fmt = v => v.toFixed(3).replace(".", ",");
    const verdict = s.model >= s.base ? "Модель пока не точнее частоты исходов." : "Ошибка модели на этой выборке ниже.";
    return `Проверено — ${s.n}. Ошибка модели — ${fmt(s.model)}, по частотам — ${fmt(s.base)}. ${verdict}`;
  }
  function describe(d) {
    const i = d.indicators, c = d.price;
    const trend = c > i.ema20 && i.ema20 > i.ema50 ? "Восходящий тренд"
      : c < i.ema20 && i.ema20 < i.ema50 ? "Нисходящий тренд" : "Смешанная картина";
    const direction = c > i.ema20 ? "выше" : c < i.ema20 ? "ниже" : "на уровне";
    const range = c > i.resistance ? "Закрытие выше максимума предыдущих 20 свечей."
      : c < i.support ? "Закрытие ниже минимума предыдущих 20 свечей."
      : "Закрытие внутри диапазона предыдущих 20 свечей.";
    const momentum = i.hist > 0 ? "выше сигнальной линии" : i.hist < 0 ? "ниже сигнальной линии" : "на сигнальной линии";
    const rsi = i.rsi > 70 ? "RSI выше 70." : i.rsi < 30 ? "RSI ниже 30." : "RSI в диапазоне 30–70.";
    return { trend, narrative: `Цена ${direction} EMA 20. ${range} ${rsi} MACD ${momentum}.` };
  }
  function display(d) {
    clearTimeout(expiry);
    const i = d.indicators, {trend, narrative} = describe(d);
    const pair = `${d.symbol} · ${d.interval}`;
    const chance = d.p ? percentages(d.p) : null;
    const mark = d.stale ? "Историческая оценка. Нет свежих данных для нового прогноза." :
      d.saved ? "Прогноз сохранён. Итог проверю при обновлении." : "Идёт накопление истории.";
    const stats = [
      ["Минимум 20", price(i.support)], ["Максимум 20", price(i.resistance)],
      ["EMA 20", price(i.ema20)], ["EMA 50", price(i.ema50)],
      ["RSI 14", i.rsi.toFixed(1).replace(".", ",")], ["ATR 14", price(i.atr)],
      ["MACD", price(i.macd)], ["Сигнал", price(i.signal)]
    ];
    const quality = score(d.history);
    result.innerHTML = `
      <div class="ta-price"><strong>${pair}</strong><b>${price(d.price)}</b></div>
      <div class="qt-copy">${d.source} · Закрытие ${stamp(d.close_time)} · местное время</div>
      <div id="ta-state" class="${d.stale ? "ta-warn" : "qt-copy"}">${mark}</div>
      ${spark(d.chart)}
      <div class="ta-legend qt-copy"><span>EMA 20</span><span>EMA 50</span><span>Свечей — ${d.chart.length}</span></div>
      <h3>${trend}</h3>
      <div class="ta-reading">${narrative}</div>
      <h3>Изменение цены за ${d.horizon} свечи</h3>
      ${chance ? `<div class="ta-chances">${chance.map((v,k) => `<div>${labels[k]}<b class="${colors[k]}">${v}</b></div>`).join("")}</div>
        <div class="qt-copy">На ${stamp(d.due)} · боковик от ${price(d.price - d.band)} до ${price(d.price + d.band)} (±0,4 ATR).</div>`
        : `<div class="qt-copy">Нужно ${d.minimum} примеров и ненулевой ATR. Сейчас примеров — ${d.n}.</div>`}
      <div class="${d.history.n && d.history.model >= d.history.base ? "ta-warn" : "qt-copy"}">${quality}</div>
      <div class="qt-copy">Оценка движения цены. Вероятность прибыльной сделки рассчитывается отдельно.</div>
      <h3>Уровни и индикаторы</h3>
      <div class="ta-stats">${stats.map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join("")}</div>
      <details class="ta-method">
        <summary>Обучение · примеров — ${d.n}, свечей — ${d.bars}</summary>
        <p>Локальная логистическая регрессия изучает тренд, импульс, волатильность и форму свечей по выбранному тикеру и интервалу. При каждом расчёте используются до 4 000 последних закрытых свечей. Новая метка доступна через три интервала.</p>
        <p>Прогнозы на истории проверены по порядку, без будущих цен на момент расчёта. Периоды с пропусками не оцениваются. Сравнение идёт с частотами трёх исходов. Чем меньше ошибка Брайера, тем лучше. Периоды пересекаются.</p>
      </details>
      <details class="ta-method">
        <summary>Сохранённые прогнозы · ${d.record.n} из ${d.record.count} проверено</summary>
        <p>${score(d.record)}</p>
        ${d.record.recent.map(r => `<div class="ta-row"><b>${stamp(r.issued)}</b>
          <div>${percentages(r.p).map((v,k) => labels[k] + " " + v).join(" · ")}</div>
          <span>Итог к ${stamp(r.end)} — ${r.actual === null ? (r.end <= d.close_time ? "пропуск свечей" : "ожидается") : labels[r.actual].toLowerCase()}</span></div>`).join("")}
        <p>Первый прогноз по каждой свежей свече сохраняется один раз. Проверка при следующем обновлении с нужными данными.</p>
      </details>
      <div class="ta-bottom">
        <button class="btn btn-sm" id="ta-copy">В разбор</button>
        <a class="btn btn-sm" href="#/forecast/${d.symbol}-${d.interval}">Оценить сделку ↗</a>
      </div>
      <button class="btn btn-ghost btn-sm" id="ta-show">Загрузить ${pair} на графике</button>`;
    result.insertAdjacentHTML("beforeend", `<a class="btn btn-sm" href="#/backtest/${d.symbol}-${d.interval}">Бэктест ИИ · ${pair}</a>`);
    const state = $("#ta-state");
    if (!d.stale) {
      expiry = setTimeout(() => {
        state.textContent = "Появился новый интервал. Обнови анализ.";
        state.className = "ta-warn";
      }, Math.max(0, (d.close_time + d.step)*1000 - Date.now()));
    }
    $("#ta-show").onclick = () => openTradeChart(d.symbol, d.interval);
    $("#ta-copy").onclick = () => {
      const blocks = [`## ${pair} · ${d.source} · ${stamp(d.close_time)}`, `Закрытие ${price(d.price)}. ${trend}. ${narrative}`,
        stats.map(([k, v]) => k + " " + v).join(" · "), state.textContent];
      if (chance) blocks.push(`К ${stamp(d.due)} при границе ±${price(d.band)} — ${chance.map((v,k) => labels[k] + " " + v).join(" · ")}. ${quality}`);
      $("#qt-title").value ||= "Разбор " + pair;
      $("#qt-text").value = [$("#qt-text").value, ...blocks].filter(Boolean).join("\n\n");
      $("#qt-review").click();
    };
  }
})();
