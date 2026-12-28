"use strict";

// Внешний график работает на отдельном домене. В iframe попадают только
// публичные тикеры и параметры отображения, данные карточек остаются в журнале.
const quoteCharts = (() => {
  const root = $("#quotes"), main = $("#qt-main"), secondary = $("#qt-second");
  const initial = QUOTE_DEFAULTS;
  const intervals = CandleClock.intervals;
  const labels = { M1:"1м", M3:"3м", M5:"5м", M15:"15м", M30:"30м", H1:"1ч", H2:"2ч", H4:"4ч", D1:"Д", W1:"Н", MN1:"М" };
  const names = { M1:"1 минута", M3:"3 минуты", M5:"5 минут", M15:"15 минут", M30:"30 минут", H1:"1 час", H2:"2 часа", H4:"4 часа", D1:"День", W1:"Неделя", MN1:"Месяц" };
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "Etc/UTC";
  const storageKey = "tj.quotes.v2";
  const session = $("#qt-session"), times = $("#qt-times"), grid = $("#qt-timers");
  const pause = $("#qt-break"), toggleClock = $("#qt-clock-toggle"), current = $("span", toggleClock);
  const strip = $("#qt-intervals"), picker = $("#qt-picker"), choose = $("#qt-symbol");
  const localTime = new Intl.DateTimeFormat("ru-RU", {hour:"2-digit", minute:"2-digit"});
  const localDate = new Intl.DateTimeFormat("ru-RU", {day:"numeric", month:"short", hour:"2-digit", minute:"2-digit"});
  const fullTime = new Intl.DateTimeFormat("ru-RU", {dateStyle:"medium", timeStyle:"short"});
  const clockTime = new Intl.DateTimeFormat("ru-RU", {hour:"2-digit",minute:"2-digit",second:"2-digit",timeZoneName:"shortOffset"});
  const nativeMode = () => root.classList.contains("qt-native");
  $("#qt-zone").textContent = "Местное время · " + timeZone + ". Расчёт без учёта праздников.";
  session.title = "Обычное расписание торгов. В полном TradingView при смене рынка выбери расписание вручную.";

  function popup(panel, button, show) {
    panel.hidden = !show;
    button.setAttribute("aria-expanded", String(show));
    if (show) {
      const area = $(".qt-top", root).getBoundingClientRect();
      const bounds = button.getBoundingClientRect();
      const x = panel === picker ? bounds.left : bounds.right - panel.offsetWidth;
      panel.style.left = Math.max(4, Math.min(x - area.left, area.width - panel.offsetWidth - 4)) + "px";
    }
  }
  function dismiss() {
    popup(times, toggleClock, false);
    popup(picker, choose, false);
  }
  document.addEventListener("pointerdown", e => {
    if (!root.hidden && !e.target.closest("#qt-times,#qt-clock-toggle,#qt-symbol,#qt-picker")) dismiss();
  });
  // Щелчок по графику уводит фокус в iframe.
  window.addEventListener("blur", () => { if (!root.hidden && !document.hidden) dismiss(); });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && (!picker.hidden || !times.hidden)) {
      (picker.hidden ? toggleClock : choose).focus();
      dismiss();
    }
  });
  window.addEventListener("resize", dismiss);

  const cells = Object.keys(intervals).map(tf => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.dataset.tf = tf;
    btn.className = "qt-tool";
    btn.textContent = labels[tf];
    btn.title = names[tf];
    btn.setAttribute("aria-label", names[tf]);
    btn.onclick = () => selectChart(main.dataset.start, tf);
    strip.appendChild(btn);
    const el = document.createElement("div");
    el.dataset.tf = tf;
    el.innerHTML = `<b>${names[tf]}</b><time></time><strong></strong>`;
    grid.appendChild(el);
    return {tf, btn, el, at:$("time", el), left:$("strong", el)};
  });
  let tick;
  function updateClocks() {
    clearTimeout(tick);
    if (root.hidden || document.hidden) return;
    const now = Date.now();
    const {opens, closes} = CandleClock.schedule(now, session.value);
    $("#qt-local").textContent = clockTime.format(now).replace("GMT","UTC");
    pause.hidden = !opens;
    grid.hidden = !!opens;
    const end = opens || closes[main.dataset.period];
    const native = nativeMode();
    current.textContent = native ? "Таймеры" : CandleClock.remaining(end - now);
    toggleClock.classList.toggle("break", !native && !!opens);
    toggleClock.classList.toggle("ending", !native && !opens && end - now <= 10000);
    toggleClock.title = native ? "Все таймеры свечей" :
      (opens ? "Открытие рынка" : names[main.dataset.period] + " · закрытие") + " " + fullTime.format(end) + " · " + timeZone;
    if (opens) {
      pause.textContent = `Перерыв до ${localDate.format(opens)} · до открытия ${CandleClock.remaining(opens - now)}`;
    } else if (!times.hidden) {
      for (const cell of cells) {
        const close = closes[cell.tf];
        cell.el.classList.toggle("selected", !native && cell.tf === main.dataset.period);
        if (cell.end !== close) {
          cell.end = close;
          cell.at.dateTime = new Date(close).toISOString();
          cell.at.textContent = (["W1","MN1"].includes(cell.tf) ? localDate : localTime).format(close);
          cell.el.title = fullTime.format(close) + " · " + timeZone;
        }
        cell.left.textContent = CandleClock.remaining(close - now);
        cell.el.classList.toggle("ending", close - now <= 10000);
      }
    }
    tick = setTimeout(updateClocks, 1000 - Date.now() % 1000);
  }
  session.onchange = updateClocks;
  toggleClock.onclick = () => {
    const open = times.hidden;
    dismiss();
    popup(times, toggleClock, open);
    updateClocks();
  };
  document.addEventListener("visibilitychange", updateClocks);
  root.addEventListener("chartstart", () => {
    const {start, period} = main.dataset;
    if (session.dataset.symbol !== start) {
      session.value = CandleClock.sessionFor(start);
      session.dataset.symbol = start;
    }
    $("b", choose).textContent = shortName(start);
    for (const cell of cells) {
      cell.btn.setAttribute("aria-pressed", String(cell.tf === period));
    }
    const selected = $("[aria-pressed=true]", strip);
    if (selected) strip.scrollLeft = selected.offsetLeft - strip.clientWidth/2 + selected.offsetWidth/2;
    paintList();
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
  const watch = $("#qt-watch"), watchToggle = $("#qt-watch-toggle"), search = $("input",picker);
  const narrow = matchMedia("(max-width: 860px)");
  const phone = matchMedia("(max-width: 430px)");
  function positionTools() {
    const buttons = [$("#qt-theme"),$("#qt-full")];
    if (phone.matches) $("#qt-config").before(...buttons);
    else $(".qt-actions",root).append(...buttons);
  }
  phone.onchange = positionTools;
  positionTools();
  let showList = !narrow.matches && localStorage.getItem("tj.watch.hidden") !== "1";
  function syncWatch() {
    watch.hidden = !showList || nativeMode() || !$("#ta-panel").hidden || !$("#qt-pad").hidden;
    watchToggle.setAttribute("aria-expanded", String(!watch.hidden));
    watchToggle.hidden = nativeMode();
  }
  const panels = new MutationObserver(syncWatch);
  for (const id of ["#ta-panel", "#qt-pad"]) panels.observe($(id), {attributes:true,attributeFilter:["hidden"]});
  narrow.onchange = () => {
    showList = !narrow.matches && localStorage.getItem("tj.watch.hidden") !== "1";
    syncWatch();
  };
  watchToggle.onclick = () => {
    showList = watch.hidden;
    if (showList) {
      if (!$("#ta-panel").hidden) $("#ta-hide").click();
      if (!$("#qt-pad").hidden) $("#qt-hide").click();
    }
    if (!narrow.matches) localStorage.setItem("tj.watch.hidden", showList ? "0" : "1");
    syncWatch();
  };
  function shortName(symbol) {
    const name = symbol.split(":").pop();
    return name === "US30USD" ? "US30" : name;
  }
  function selectChart(symbol, tf) {
    dismiss();
    if (narrow.matches) showList = false;
    syncWatch();
    if (main.dataset.start !== symbol || main.dataset.period !== tf) mount(main, symbol, tf);
  }
  function symbolRow(symbol, detailed) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.title = symbol;
    btn.setAttribute("aria-pressed", String(symbol === main.dataset.start));
    const exchange = symbol.includes(":") ? symbol.split(":")[0] : "";
    btn.innerHTML = `<span>${esc(shortName(symbol))}</span>${detailed ? "<small>"+esc(exchange)+"</small>" : ""}`;
    btn.onclick = () => selectChart(symbol, main.dataset.period);
    return btn;
  }
  function paintList() {
    const list = $("#qt-list");
    const previous = list.scrollTop;
    list.replaceChildren(...prefs.symbols.map(s => symbolRow(s,false)));
    list.scrollTop = previous;
    const selected = $("[aria-pressed=true]",list);
    if (selected && (selected.offsetTop < previous || selected.offsetTop + selected.offsetHeight > previous + list.clientHeight)) {
      list.scrollTop = selected.offsetTop - list.clientHeight / 2;
    }
  }
  function results() {
    const q = search.value.trim().toUpperCase().replace("/","");
    const match = prefs.symbols.filter(s => s.includes(q));
    const hits = match.map(s => symbolRow(s,true));
    const candidate = ticker(q);
    if (candidate && !prefs.symbols.includes(candidate) && !match.length) {
      const open = symbolRow(candidate,true);
      if (prefs.symbols.length < 50) {
        $("small",open).textContent = "Добавить в список";
        open.onclick = () => {
          prefs.symbols.push(candidate);
          localStorage.setItem(storageKey,JSON.stringify(prefs));
          selectChart(candidate,main.dataset.period);
          paintList();
        };
      }
      hits.push(open);
    }
    $("#qt-results").replaceChildren(...hits);
    if (!hits.length) $("#qt-results").textContent = "Проверь тикер, например OANDA:EURUSD";
  }
  search.oninput = results;
  search.onkeydown = e => {
    if (e.key === "Enter") $("#qt-results button")?.click();
    if (e.key === "ArrowDown") { e.preventDefault(); $("#qt-results button")?.focus(); }
  };
  choose.onclick = $("#qt-add-symbol").onclick = () => {
    const open = picker.hidden;
    dismiss();
    if (!open) return;
    search.value = "";
    results();
    popup(picker, choose, true);
    search.focus();
  };
  $("#qt-find").onclick = () => $("#search-trigger").click();

  // Переключение интервала виджета требует нового iframe. Не перемещаем
  // уже созданные окна в DOM, иначе браузер перезагрузит их и сотрёт рисунки.
  const recent = new Map();
  function clearSlot(slot) {
    if (slot === main) recent.clear();
    slot.replaceChildren();
  }
  function mount(slot, symbol, period) {
    const native = slot === secondary || nativeMode();
    const key = [symbol, period, native].join("|");
    const theme = root.dataset.theme;
    const config = {
      symbol, interval: intervals[period], timezone: timeZone, theme, locale: "ru",
      style: "1", autosize: true, allow_symbol_change: native, save_image: true,
      hide_side_toolbar: false, hide_top_toolbar: !native, hide_volume: !native,
      backgroundColor: theme === "dark" ? "#11161f" : "#ffffff",
      gridColor: native ? (theme === "dark" ? "rgba(77, 89, 110, 0.22)" : "rgba(135, 150, 171, 0.18)") : "rgba(0,0,0,0)",
      watchlist: native && slot === main ? prefs.symbols : [],
    };
    if (slot === secondary) clearSlot(slot);
    else for (const view of recent.values()) view.hidden = true;
    let view = slot === main && recent.get(key);
    if (!view) {
      view = document.createElement("div");
      view.className = "qt-view";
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
      frame.src = "https://www.tradingview-widget.com/embed-widget/advanced-chart/?locale=ru#" + encodeURIComponent(JSON.stringify(config));
      view.append(frame, wait);
      slot.appendChild(view);
    }
    view.hidden = false;
    slot.dataset.start = symbol;
    slot.dataset.period = period;
    if (slot === main) {
      recent.delete(key);
      recent.set(key, view);
      if (recent.size > 3) {
        const oldest = recent.keys().next().value;
        recent.get(oldest).remove();
        recent.delete(oldest);
      }
      root.dispatchEvent(new Event("chartstart"));
    }
  }

  function applyTheme(theme) {
    root.dataset.theme = theme;
    $("#qt-theme use").setAttribute("href", theme === "dark" ? "#i-sun" : "#i-moon");
  }
  applyTheme(localStorage.getItem("tj.quotes.theme") === "dark" ? "dark" : "light");
  function resetCharts() {
    for (const slot of [main,secondary]) {
      clearSlot(slot);
      if (!slot.hidden) mount(slot, slot.dataset.start, slot.dataset.period);
    }
  }
  $("#qt-theme").onclick = async () => {
    if (!await confirmDialog("Сменить тему графиков? Графики перезагрузятся, текущая разметка и индикаторы сбросятся.",
      { ok:"Сменить тему", danger:false, icon:"i-sun" })) return;
    applyTheme(root.dataset.theme === "light" ? "dark" : "light");
    localStorage.setItem("tj.quotes.theme",root.dataset.theme);
    resetCharts();
  };
  function setMode(native) {
    root.classList.toggle("qt-native",native);
    const mode = $("#qt-native");
    mode.setAttribute("aria-pressed",String(native));
    mode.title = native ? "Вернуться к быстрым таймфреймам" : "Полный график TradingView с индикаторами";
    mode.setAttribute("aria-label",mode.title);
    $("span",mode).textContent = native ? "Быстрые интервалы" : "TradingView";
    $("#qt-info").textContent = native
      ? "Настройки внутри TradingView независимы. Сверь расписание таймеров и параметры ИИ."
      : "Цены могут запаздывать. Разметка хранится в трёх последних графиках до перезагрузки.";
    syncWatch();
  }
  $("#qt-native").onclick = () => {
    setMode(!nativeMode());
    mount(main,main.dataset.start,main.dataset.period);
  };
  setMode(false);
  function split(show) {
    secondary.hidden = !show;
    $("#qt-split").setAttribute("aria-pressed", String(show));
    if (show && !secondary.childElementCount) mount(secondary, main.dataset.start, prefs.second);
  }
  function show() {
    if (root.hidden) return;
    if (!main.childElementCount || nextTrade) {
      if (nextTrade) setMode(false);
      mount(main, nextTrade?.symbol || prefs.symbols[0], nextTrade?.period || prefs.first);
      if (nextTrade) split(false);
      nextTrade = null;
    } else updateClocks();
  }

  async function fromTrade(symbol, tf) {
    const value = ticker(symbol);
    if (!value) return toast("Выбери инструмент через поиск в «Котировках».", true);
    const period = Object.hasOwn(intervals, tf) ? tf : prefs.first;
    nextTrade = { symbol: value, period };
    if (location.hash === "#/quotes") show();
    else location.hash = "#/quotes";
  }

  function configure() {
    const d = document.createElement("dialog");
    d.className = "dialog qt-prefs";
    const options = target => Object.keys(intervals).map(tf =>
      `<option value="${tf}" ${tf === target ? "selected" : ""}>${names[tf]}</option>`).join("");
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
      <div class="qt-copy">Список хранится в браузере и передаётся TradingView в полном режиме. Разметка остаётся в трёх последних окнах до перезагрузки. Применение настроек сбросит все рисунки и индикаторы.</div>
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
        clearSlot(main);
        mount(main, prefs.symbols[0], prefs.first);
        clearSlot(secondary);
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
    resetCharts();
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
    if (root.hidden) { clearTimeout(tick); dismiss(); }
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
