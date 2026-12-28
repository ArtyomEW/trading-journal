"use strict";

// Внешний график работает на отдельном домене. В iframe попадают только
// публичные тикеры и параметры отображения, данные карточек остаются в журнале.
const quoteCharts = (() => {
  const root = $("#quotes"), main = $("#qt-main"), secondary = $("#qt-second");
  const initial = QUOTE_DEFAULTS;
  const intervals = CandleClock.intervals;
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "Etc/UTC";
  const storageKey = "tj.quotes.v2";
  const session = $("#qt-session"), times = $("#qt-times"), grid = $("#qt-timers");
  const pause = $("#qt-break"), toggleClock = $("#qt-clock-toggle");
  const localTime = new Intl.DateTimeFormat("ru-RU", {hour:"2-digit", minute:"2-digit"});
  const localDay = new Intl.DateTimeFormat("ru-RU", {weekday:"short", hour:"2-digit", minute:"2-digit"});
  const fullTime = new Intl.DateTimeFormat("ru-RU", {dateStyle:"medium", timeStyle:"short"});
  session.title = "Расчёт по обычному расписанию без праздников. При смене рынка внутри TradingView выбери расписание вручную. Время закрытия — " + timeZone + ".";
  toggleClock.title = "Показать или скрыть таймеры. Время закрытия — " + timeZone;
  const cells = Object.keys(intervals).map(tf => {
    const el = document.createElement("div");
    el.dataset.tf = tf;
    el.innerHTML = `<span><b>${tf}</b><time></time></span><strong></strong>`;
    grid.appendChild(el);
    return {tf, el, at:$("time", el), left:$("strong", el)};
  });
  let tick;
  function updateClocks() {
    clearTimeout(tick);
    if (root.hidden || times.hidden || document.hidden) return;
    const now = Date.now();
    const {opens, closes} = CandleClock.schedule(now, session.value);
    pause.hidden = !opens;
    grid.hidden = !!opens;
    if (opens) {
      pause.textContent = `Перерыв до ${localDay.format(opens)} · до открытия ${CandleClock.remaining(opens - now)}`;
    } else for (const cell of cells) {
      const end = closes[cell.tf];
      if (cell.end !== end) {
        cell.end = end;
        cell.at.dateTime = new Date(end).toISOString();
        cell.at.textContent = (cell.tf === "W1" ? localDay : localTime).format(end);
        cell.el.title = `${cell.tf} · закрытие ${fullTime.format(end)} (${timeZone})`;
      }
      cell.left.textContent = CandleClock.remaining(end - now);
      cell.el.classList.toggle("ending", end - now <= 10000);
    }
    // Заново сверяемся с часами после паузы вкладки или сна компьютера.
    tick = setTimeout(updateClocks, 1000 - Date.now() % 1000);
  }
  session.onchange = updateClocks;
  toggleClock.onclick = () => {
    times.hidden = !times.hidden;
    toggleClock.setAttribute("aria-expanded", String(!times.hidden));
    updateClocks();
  };
  document.addEventListener("visibilitychange", updateClocks);
  root.addEventListener("chartstart", () => {
    session.value = CandleClock.sessionFor(main.dataset.start);
    updateClocks();
  });

  function ticker(raw) {
    const value = String(raw || "").trim().toUpperCase().replace("/", "");
    if (value === "US30") return "OANDA:US30USD";
    if (/^(BTC|SOL|ETH|LTC|BCH|XRP|ADA|DOGE)USD$/.test(value)) return "COINBASE:" + value;
    if (/^(?:AUD|GBP|USD|CAD|CHF|EUR|JPY|NZD|XAU|XAG)(?:AUD|GBP|USD|CAD|CHF|EUR|JPY|NZD|CNH|MXN|SGD|ZAR)$/.test(value)) return "OANDA:" + value;
    if (/^[A-Z0-9]{2,20}USDT$/.test(value)) return "BINANCE:" + value;
    return /^(?:[A-Z0-9_]{1,25}:)?[A-Z0-9][A-Z0-9.!_-]{0,29}$/.test(value) ? value : null;
  }

  function preferences(values) {
    const symbols = [...new Set(values.symbols.map(ticker))];
    if (symbols.includes(null) || !symbols.length || symbols.length > 50) {
      throw new Error("Укажи от 1 до 50 тикеров, например OANDA:AUDUSD или NASDAQ:AAPL.");
    }
    const interval = v => Object.hasOwn(intervals, v) ? v : null;
    return { symbols, first: interval(values.first) || "M5", second: interval(values.second) || "H1" };
  }
  let prefs;
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    const old = !saved && JSON.parse(localStorage.getItem("tj.quotes.v1"));
    // Дополняем пользовательский список один раз. Не возвращаем впоследствии удалённые тикеры.
    if (old?.symbols?.length) {
      const merged = [...new Set([...old.symbols.map(ticker), ...initial.map(ticker)])];
      prefs = preferences({ ...old, symbols: merged });
      localStorage.setItem(storageKey, JSON.stringify(prefs));
    } else prefs = preferences(saved || { symbols: initial });
  }
  catch { prefs = preferences({ symbols: initial }); }
  let nextTrade = null;
  function mount(slot, symbol, period) {
    const theme = document.documentElement.dataset.theme === "light" ? "light" : "dark";
    const config = {
      symbol, interval: intervals[period], timezone: timeZone, theme, locale: "ru",
      style: "1", autosize: true, allow_symbol_change: true, save_image: true,
      hide_side_toolbar: false, hide_top_toolbar: false, hide_volume: false,
      backgroundColor: theme === "dark" ? "#11161f" : "#ffffff",
      gridColor: theme === "dark" ? "rgba(77, 89, 110, 0.22)" : "rgba(135, 150, 171, 0.18)",
      watchlist: slot === main ? prefs.symbols : [],
    };
    const frame = document.createElement("iframe");
    frame.title = slot === main ? "Котировки и график TradingView" : "Второй график TradingView";
    frame.referrerPolicy = "no-referrer";
    frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-downloads");
    frame.allow = "fullscreen";
    const wait = document.createElement("div");
    wait.className = "qt-wait";
    wait.innerHTML = '<div class="spinner"></div>Загрузка графика TradingView…';
    const timer = setTimeout(() => {
      wait.textContent = "График загружается дольше обычного. Проверь интернет или нажми «Обновить график».";
    }, 17000);
    frame.onload = () => { clearTimeout(timer); wait.remove(); };
    // Загружаем официальный Advanced Chart непосредственно во внешний iframe.
    // Сторонний скрипт не выполняется в контексте локального приложения.
    frame.src = "https://www.tradingview-widget.com/embed-widget/advanced-chart/?locale=ru#" + encodeURIComponent(JSON.stringify(config));
    slot.replaceChildren(frame, wait);
    slot.dataset.start = symbol;
    slot.dataset.period = period;
    if (slot === main) root.dispatchEvent(new Event("chartstart"));
  }

  function split(show) {
    secondary.hidden = !show;
    $("#qt-split").setAttribute("aria-pressed", String(show));
    if (show && !secondary.childElementCount) mount(secondary, main.dataset.start, prefs.second);
  }
  function show() {
    if (root.hidden) return;
    if (!main.childElementCount || nextTrade) {
      mount(main, nextTrade?.symbol || prefs.symbols[0], nextTrade?.period || prefs.first);
      if (nextTrade) split(false);
      nextTrade = null;
    } else updateClocks();
  }

  async function fromTrade(symbol, tf) {
    const value = ticker(symbol);
    if (!value) return toast("Выбери инструмент через поиск в «Котировках».", true);
    const period = Object.hasOwn(intervals, tf) ? tf : prefs.first;
    if (main.childElementCount && !await confirmDialog(
      `Открыть ${value} · ${period}?\nОсновной график будет заменён. Текущие рисунки и индикаторы сбросятся.`,
      { ok: "Открыть график", danger: false, icon: "i-quotes" })) return;
    nextTrade = { symbol: value, period };
    if (location.hash === "#/quotes") show();
    else location.hash = "#/quotes";
  }

  function configure() {
    const d = document.createElement("dialog");
    d.className = "dialog qt-prefs";
    const options = target => Object.keys(intervals).map(tf =>
      `<option ${tf === target ? "selected" : ""}>${tf}</option>`).join("");
    d.innerHTML = `<form class="dialog-body">
      <h3>Настройки графиков</h3>
      <label class="field"><span>Список котировок · до 50 инструментов</span>
        <textarea required rows="7" name="symbols" spellcheck="false">${esc(prefs.symbols.join("\n"))}</textarea></label>
      <div class="qt-copy">Первый тикер откроется при запуске. Каждый инструмент укажи с новой строки, например OANDA:EURUSD или COINBASE:BTCUSD.</div>
      <div class="qt-periods">
        <label class="field"><span>Основной график</span><select name="first">${options(prefs.first)}</select></label>
        <label class="field"><span>Второй график</span><select name="second">${options(prefs.second)}</select></label>
      </div>
      <div class="qt-copy">Это начальные интервалы. Дальше графики можно менять независимо. Часовой пояс — ${esc(timeZone)}.</div>
      <div class="qt-copy">Список хранится в этом браузере и передаётся TradingView при загрузке графика. При применении настроек текущая разметка и индикаторы сбросятся.</div>
      <div class="neg" role="alert"></div>
      <div class="dialog-actions">
        <button class="btn btn-ghost" type="button" data-reset>По умолчанию</button>
        <button class="btn" type="button" data-close>Отмена</button>
        <button class="btn btn-primary" type="submit">Применить</button>
      </div>
    </form>`;
    root.appendChild(d);
    const form = $("form", d);
    $("[data-close]", d).onclick = () => d.close();
    $("[data-reset]", d).onclick = () => {
      form.elements.symbols.value = initial.map(ticker).join("\n");
      form.elements.first.value = "M5";
      form.elements.second.value = "H1";
    };
    form.onsubmit = e => {
      e.preventDefault();
      try {
        const input = Object.fromEntries(new FormData(form));
        const values = preferences({ ...input, symbols: input.symbols.trim().split(/[\s,;]+/) });
        localStorage.setItem(storageKey, JSON.stringify(values));
        prefs = values;
        mount(main, prefs.symbols[0], prefs.first);
        secondary.replaceChildren();
        split(!secondary.hidden);
        d.close();
      } catch (error) { $(".neg", d).textContent = error.message; }
    };
    d.onclose = () => d.remove();
    d.showModal();
  }
  $("#qt-config").onclick = configure;
  $("#qt-split").onclick = () => split(secondary.hidden);
  $("#qt-reload").onclick = async () => {
    if (!await confirmDialog("Загрузить графики заново?\nВернутся стартовые инструменты и интервалы. Рисунки и индикаторы сбросятся.",
      { ok: "Обновить", danger: false, icon: "i-quotes" })) return;
    for (const slot of [main, secondary]) {
      if (!slot.hidden) mount(slot, slot.dataset.start, slot.dataset.period);
    }
  };
  const full = $("#qt-full");
  full.onclick = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await root.requestFullscreen();
    } catch { toast("Не удалось открыть полноэкранный режим", true); }
  };
  document.addEventListener("fullscreenchange", () => {
    const expanded = document.fullscreenElement === root;
    full.title = expanded ? "Выйти из полноэкранного режима" : "На весь экран";
    full.setAttribute("aria-label", full.title);
    $("use", full).setAttribute("href", expanded ? "#i-restore" : "#i-expand");
  });
  window.addEventListener("hashchange", () => {
    if (root.hidden) clearTimeout(tick);
    if (root.hidden && document.fullscreenElement === root) document.exitFullscreen();
  });
  const network = () => { $("#qt-offline").hidden = navigator.onLine; };
  window.addEventListener("offline", network);
  window.addEventListener("online", network);
  network();
  return { show, fromTrade };
})();

PAGES.quotes = quoteCharts.show;
const openTradeChart = quoteCharts.fromTrade;

// Отправка скриншотов в локальные «Заметки» только по кнопке сохранения.
(() => {
  const pad = $("#qt-pad"), result = $("#qt-result"), toggle = $("#qt-review");
  const file = $("#qt-file"), images = $("#qt-images"), title = $("#qt-title"), text = $("#qt-text");
  const attachments = new Map();
  let saving = false;
  function expand(show) {
    if (show && !$("#ta-panel").hidden) $("#ta-hide").click();
    pad.hidden = !show;
    toggle.setAttribute("aria-expanded", String(show));
    if (show) (title.value ? text : title).focus();
  }
  toggle.onclick = () => expand(pad.hidden);
  $("#qt-hide").onclick = () => expand(false);
  $("#qt-add").onclick = () => file.click();
  function attach(files) {
    if (saving) return;
    for (const f of files) {
      if (!["image/png", "image/jpeg", "image/webp"].includes(f.type)) {
        result.textContent = "Выбери изображение PNG, JPEG или WebP.";
        continue;
      }
      const src = URL.createObjectURL(f);
      attachments.set(src, { file: f });
      const tile = document.createElement("div");
      tile.innerHTML = '<img alt="Скриншот графика"><button type="button" class="icon-btn" aria-label="Убрать скриншот">×</button>';
      $("img", tile).src = src;
      $("button", tile).onclick = () => {
        if (saving) return;
        URL.revokeObjectURL(src);
        attachments.delete(src);
        tile.remove();
      };
      images.appendChild(tile);
    }
  }
  file.onchange = () => { attach(file.files); file.value = ""; };
  document.addEventListener("paste", e => {
    if ($("#quotes").hidden || pad.hidden || document.querySelector("dialog[open]")) return;
    const files = Array.from(e.clipboardData?.files || []).filter(f => f.type.startsWith("image/"));
    if (files.length) { e.preventDefault(); attach(files); }
  });

  pad.onsubmit = async e => {
    e.preventDefault();
    if (saving) return;
    if (!text.value.trim() && !attachments.size) {
      result.textContent = "Добавь текст разбора или скриншот.";
      return;
    }
    saving = true;
    $("#qt-save").disabled = $("#qt-add").disabled = title.disabled = text.disabled = true;
    result.textContent = "Сохранение…";
    try {
      const blocks = [text.value.trim()];
      for (const entry of attachments.values()) {
        if (!entry.url) {
          const data = await readAsDataURL(entry.file);
          entry.url = (await api("POST", "/api/uploads", { data })).url;
        }
        blocks.push(`![График](${entry.url})`);
      }
      const note = await api("POST", "/api/notes", {
        title: title.value.trim() || "Разбор графика · " + dt(nowLocal()),
        body: blocks.filter(Boolean).join("\n\n"), tags: ["Технический анализ"], category: "market",
      });
      pad.reset();
      for (const src of attachments.keys()) URL.revokeObjectURL(src);
      attachments.clear();
      images.replaceChildren();
      result.innerHTML = `Сохранено в журнале. <a href="#/notes/${note.id}">Открыть заметку →</a>`;
    } catch (error) {
      result.textContent = "Не удалось сохранить. " + error.message;
    } finally {
      saving = false;
      $("#qt-save").disabled = $("#qt-add").disabled = title.disabled = text.disabled = false;
    }
  };
})();
