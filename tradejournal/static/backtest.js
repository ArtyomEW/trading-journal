"use strict";

(() => {
  const names = {ema: "Пересечение EMA 20/50", break: "Пробой 20 свечей", rsi: "Возврат RSI 14", ai: "ИИ · движение цены", manual: "Ручной режим"};
  const hints = {
    ema: "Long при пересечении EMA 20 выше EMA 50. Short при обратном пересечении.",
    break: "Long при закрытии выше максимума 20 предыдущих свечей. Short при закрытии ниже минимума.",
    rsi: "Long при выходе RSI выше 30. Short при возврате RSI ниже 70.",
    ai: "Вход по наиболее вероятному направлению, если достигнут порог. При преобладании боковика входа нет. ИИ обучается по ходу истории.",
    manual: "Будущие свечи скрыты. Long, Short и закрытие выполняются на открытии следующей свечи. Можно вернуться на шаг назад."
  };
  const initial = {symbol:"XAUUSD", interval:"M5", strategy:"ema", side:0, balance:10000,
    count:600, risk:1, stop:1.5, reward:2, cost:0.05, threshold:40, hold:0, until:"", from:""};
  const dtLocal = t => new Date(t*1000).toLocaleString("ru-RU",{day:"2-digit",month:"2-digit",year:"2-digit",hour:"2-digit",minute:"2-digit"});
  const nfmt = new Intl.NumberFormat("ru-RU", {maximumFractionDigits:2});
  const fmt = n => nfmt.format(n);
  const signed = n => (n>0?"+":"") + fmt(n);
  const pricing = n => new Intl.NumberFormat("ru-RU",{maximumSignificantDigits:8}).format(n);
  let sources, active, controller, clock, graph, theme, library, runId = 0;
  let playing = false, replayFraction = 0;
  const opt = (v, label=v) => `<option value="${esc(v)}">${esc(label)}</option>`;
  const field = (name, title, input) => `<label class="field"><span>${title}</span>${input.replace("@@", 'name="'+name+'"')}</label>`;
  const numeric = (name, title, min, max, step="any") => field(name, title, `<input @@ type="number" step="${step}" min="${min}" max="${max}" required>`);
  const select = (name, title, values) => field(name, title, `<select @@>${values}</select>`);
  const today = () => ymd(new Date());
  function loadChart() {
    if (window.LightweightCharts) return Promise.resolve();
    return library ||= new Promise((ok,fail) => {
      const script = document.createElement("script");
      script.src = "/static/vendor/lightweight-charts-5.0.8/lightweight-charts.standalone.production.js";
      script.onload = ok;
      script.onerror = () => { library=null; fail(new Error("Не удалось открыть библиотеку графиков.")); };
      document.head.appendChild(script);
    });
  }

  function formMarkup() {
    return `<div class="page-head">
      <div><h1>Бэктестинг</h1><div class="page-sub">Проверка на истории · учебные сделки хранятся отдельно</div></div>
      <div class="actions">
        <button class="btn btn-sm" id="bt-archive">Сохранённые</button>
        <button class="btn btn-sm" id="bt-save" disabled>Сохранить тест</button>
        <button class="btn btn-sm" id="bt-export" disabled>CSV ↓</button>
      </div>
    </div>
    <form class="panel bt-config" id="bt-form">
      <div class="bt-fields">
        ${select("symbol","Инструмент", MarketData.list(sources).map(v=>opt(v)).join(""))}
        ${select("interval","Интервал", Object.keys(sources.intervals).map(v=>opt(v)).join(""))}
        ${select("strategy","Стратегия", Object.keys(names).map(k=>opt(k,names[k])).join(""))}
        ${select("count","Свечей", [200, 300, 600, 1200, 2000].map(n=>opt(n)).join(""))}
        ${field("until","По дату включительно", `<input @@ type="date" max="${today()}" min="2000-01-02">`)}
        <button class="btn btn-primary" id="bt-run" type="submit">Запустить тест</button>
      </div>
      <div class="bt-rule"><span id="bt-hint"></span><button type="button" class="btn btn-sm" id="bt-params" aria-expanded="false">Параметры ▾</button></div>
      <div id="bt-advanced" hidden>
        <div class="bt-fields-extra">
          ${numeric("balance","Капитал, у. е.",1,1000000000)}
          ${numeric("risk","Риск, %",0.01,20)}
          ${numeric("stop","Стоп, ATR",0.1,50)}
          ${numeric("reward","Цель, R",0.1,100)}
          ${numeric("cost","Издержки, R",0,10)}
          ${numeric("hold","Выход через N свечей",0,2000,1)}
          ${select("side","Направление",opt(0,"Оба")+opt(1,"Long")+opt(-1,"Short"))}
          ${numeric("threshold","Порог ИИ, %",34,100,1)}
          ${field("from","Старт в выборке",`<input @@ type="date" max="${today()}" min="2000-01-01">`)}
        </div>
        <div class="bt-note">Стоп рассчитывается по ATR 14. Издержки на вход и выход вместе в долях риска. Лимит свечей 0 отключает выход по времени. Пустая конечная дата означает текущий момент. Даты и время местные.</div>
      </div>
    </form>
    <div id="bt-status" role="status"></div>
    <div id="bt-output" hidden>
      <div class="bt-summary" id="bt-stats"></div>
      <div class="panel bt-box">
        <div class="bt-head"><div><strong id="bt-label"></strong><div id="bt-info"></div></div>
          <div class="actions">
            <button class="btn btn-sm" id="bt-ma" aria-pressed="true">EMA 20 / 50</button>
            <button class="btn btn-sm" id="bt-level" aria-pressed="false" title="Нажми на график, чтобы добавить горизонтальный уровень">+ Уровень</button>
            <button class="btn btn-sm" id="bt-clear" title="Убрать последний уровень" disabled>↶</button>
            <button class="btn btn-sm" id="bt-fit">Весь период</button>
            <button class="btn btn-sm" id="bt-full" title="Развернуть или свернуть график" aria-label="Полноэкранный режим"><svg class="ico"><use href="#i-expand"/></svg></button>
          </div>
        </div>
        <div class="bt-controls" id="bt-controls" hidden>
          <button class="btn btn-sm" id="bt-prev" title="Отменить последний шаг">←</button>
          <button class="btn btn-sm" id="bt-play">▶ Пуск</button>
          <select id="bt-speed" aria-label="Скорость прокрутки">${[1,2,5,10].map(s=>opt(s,s+"×")).join("")}</select>
          <button class="btn btn-sm" id="bt-step">Свеча →</button>
          <button class="btn btn-sm" id="bt-long">↗ Long</button>
          <button class="btn btn-sm" id="bt-short">↘ Short</button>
          <button class="btn btn-sm" id="bt-close">Закрыть</button>
          <button class="btn btn-sm" id="bt-custom" aria-expanded="false">Свои SL / TP</button>
          <span id="bt-countdown" title="Время до закрытия следующей свечи в симуляции. При 1× за секунду проходит одна свеча.">Следующая свеча <b role="timer"></b></span>
          <span id="bt-progress"></span>
        </div>
        <div id="bt-levels" hidden>
          <label class="field"><span>Цена стопа</span><input id="bt-sl" placeholder="По ATR" inputmode="decimal"></label>
          <label class="field"><span>Цена цели</span><input id="bt-tp" placeholder="По R" inputmode="decimal"></label>
          <div class="bt-note">Для следующего входа. Пропущенные уровни рассчитываются автоматически.</div>
        </div>
        <div id="bt-position" hidden></div>
        <div id="bt-ohlc"></div>
        <div id="bt-chart"></div>
        <div class="bt-caption"><span>▲ Long · ▼ Short · ● Выход</span>
          <a href="https://www.tradingview.com/" target="_blank" rel="noopener noreferrer">TradingView Lightweight Charts™ · Copyright (с) 2025 TradingView, Inc.</a></div>
      </div>
      <section class="panel bt-bottom">
        <div class="bt-head"><strong>Капитал по закрытым сделкам</strong><span id="bt-returns"></span></div>
        <div id="bt-curve"></div>
        <div id="bt-details" class="bt-note"></div>
        <div id="bt-table"></div>
      </section>
      <details class="panel bt-method"><summary>Как исполняются сделки</summary>
        <p>Сигнал берётся с закрытой свечи. Вход на следующем открытии. Одновременно доступна одна позиция. Противоположный сигнал её не закрывает. Риск считается от капитала перед входом. 1R равен сумме риска до издержек.</p>
        <p>Если в одной свече задеты стоп и цель, первым считается стоп. При гэпе через стоп берётся цена открытия, через цель — цена цели. Если данных между свечами нет, исполнение в пропуске не моделируется. Оставшаяся позиция закрывается по последней цене теста.</p>
        <p>Результаты зависят от источника и допущений. В издержки можно заложить спред, комиссии и проскальзывание. Нет моделирования плеча, свопов или ликвидности. Просадка считается по закрытым позициям. Результат на истории не гарантирует будущую доходность.</p>
      </details>
    </div>`;
  }

  function stop() {
    cancelAnimationFrame(clock);
    playing = false;
    const play = $("#bt-play");
    if (play) play.textContent = "▶ Пуск";
  }
  function dispose() {
    runId++;
    controller?.abort();
    stop();
    graph?.chart.remove();
    graph = null;
    theme?.disconnect();
  }
  function updateHint() {
    const f = $("#bt-form").elements;
    const key = f.strategy.value;
    f.threshold.closest("label").hidden = key !== "ai";
    f.side.closest("label").hidden = key === "manual";
    $("#bt-hint").textContent = hints[key];
  }
  function fill(settings) {
    const f = $("#bt-form").elements;
    for (const [k,v] of Object.entries(settings)) if (f.namedItem(k)) f.namedItem(k).value = String(v);
    updateHint();
  }
  function config() {
    const values = Object.fromEntries(new FormData($("#bt-form")));
    for (const [k,v] of Object.entries(initial)) if (typeof v === "number") values[k] = Number(values[k]);
    if (values.strategy === "manual") values.side = 0;
    return values;
  }
  function message(msg, error=false) {
    const el = $("#bt-status");
    if (!el) return;
    el.textContent = msg;
    el.classList.toggle("neg",error);
  }
  async function start() {
    stop();
    const settings = config(), id = ++runId;
    controller?.abort();
    const guard = controller = new AbortController();
    const until = settings.until && new Date(settings.until+"T00:00:00");
    if (until) until.setDate(until.getDate()+1);
    const end = Math.min(Math.floor(Date.now()/1000), until ? Math.floor(+until/1000) : Infinity);
    const since = settings.from ? +new Date(settings.from+"T00:00:00")/1000 : 0;
    if (since >= end) { message("Дата старта должна быть раньше конца теста.",true); return; }
    const timeout = setTimeout(()=>guard.abort(),65000);
    const run = $("#bt-run");
    run.disabled = true;
    const {symbol, interval, count} = settings;
    const provider = MarketData.provider(sources, symbol);
    message(`Загружаю закрытые свечи · ${provider}…`);
    try {
      let data;
      if (active && active.data.symbol === symbol && active.data.tf === interval &&
          active.cfg.count === count && active.cfg.until === settings.until && settings.until && settings.until < today()) {
        data = {...active.data, start:active.data.first};
      } else {
        const bars = await MarketData.load(sources, symbol, interval, guard.signal, {
          end, count:count+180, progress:n=>{ if (id===runId) message(`${provider} · получено свечей — ${n}`); }
        });
        if (id !== runId) return;
        data = await api("POST","/api/backtest",{symbol, interval, bars, end, count});
        data.first = data.start;
      }
      if (id !== runId) return;
      if (since) {
        const idx = data.bars.findIndex(b=>b.t>=since);
        if (idx === -1) throw new Error("После указанного старта нет закрытых свечей.");
        data.start = Math.max(data.first,idx);
      }
      const manual = settings.strategy === "manual";
      active = {data, cfg:settings, cursor:manual ? data.start-1 : data.bars.length-1, orders:{}, levels:[], ma:true};
      openSession();
    } catch (e) {
      if (id === runId) message((guard.signal.aborted ? "Время загрузки истекло." : e.message) +
        (active ? " Ниже остался предыдущий тест." : " Проверь интернет, интервал или дату."),true);
    } finally { clearTimeout(timeout); run.disabled = false; }
  }

  function openSession() {
    stop();
    const {data:d, cfg:c} = active;
    const {bars,start} = d;
    const notes = [];
    if (bars.length-d.first < d.count) notes.push(`Поставщик вернул меньше истории. Доступно для теста — ${bars.length-d.first} из ${d.count} свечей.`);
    if (c.from && +new Date(c.from+"T00:00:00")/1000 < bars[d.first].t) notes.push("Старт ограничен загруженной историей.");
    if (c.strategy === "ai" && !bars.some(b=>b.p)) notes.push("Не хватает истории для обучения ИИ. Увеличь выборку.");
    if (d.end - bars.at(-1).t >= d.step*2) notes.push("Последняя доступная свеча раньше выбранного конца. Проверь период.");
    message(notes.join(" "));
    $("#bt-output").hidden = false;
    $("#bt-save").disabled = false;
    $("#bt-controls").hidden = c.strategy !== "manual";
    $("#bt-levels").hidden = true;
    $("#bt-custom").setAttribute("aria-expanded","false");
    $("#bt-sl").value = $("#bt-tp").value = "";
    $("#bt-label").textContent = `${d.symbol} · ${d.tf}   /   ${names[c.strategy]}`;
    $("#bt-info").textContent = `${d.source} · ${dtLocal(bars[start].t)} — ${dtLocal(bars.at(-1).t+d.step)} · свечей в тесте — ${bars.length-start}`;
    $("#bt-ma").setAttribute("aria-pressed",String(active.ma));
    $("#bt-level").setAttribute("aria-pressed","false");
    initChart();
    paint();
  }

  function themeOptions() {
    const css = getComputedStyle(document.documentElement);
    const pick = v => css.getPropertyValue("--"+v).trim();
    const grid = {color:pick("border")};
    return {layout:{textColor:pick("muted"),background:{color:pick("panel")}},
      grid:{horzLines:grid,vertLines:grid},rightPriceScale:{borderColor:pick("border-2")}};
  }
  function initChart() {
    graph?.chart.remove();
    const {data:d,ma} = active;
    const L = window.LightweightCharts;
    const local = t => new Date(t*1000).toLocaleTimeString("ru-RU",{hour:"2-digit",minute:"2-digit"});
    const chart = L.createChart($("#bt-chart"),{...themeOptions(), autoSize:true,
      localization:{locale:"ru-RU",timeFormatter:dtLocal},timeScale:{timeVisible:true,secondsVisible:false,rightOffset:4,
        tickMarkFormatter:(t,kind)=>kind>2?local(t):new Date(t*1000).toLocaleDateString("ru-RU",{month:"short",day:"numeric"})}});
    const precision = /JPY$/.test(d.symbol) || d.symbol==="XAUUSD" ? 3 : /^(BTC|ETH|SOL|LTC|US30)/.test(d.symbol)?2:5;
    const up="#10b981", down="#f43f5e";
    const series = chart.addSeries(L.CandlestickSeries, {borderVisible:false,upColor:up,downColor:down,
      wickUpColor:up,wickDownColor:down,priceFormat:{type:"price",precision,minMove:10**-precision},
      autoscaleInfoProvider:original=>{
        const info=original();
        const t=graph?.selected;
        if (info?.priceRange && t) {
          info.priceRange.minValue=Math.min(info.priceRange.minValue,t.sl,t.tp);
          info.priceRange.maxValue=Math.max(info.priceRange.maxValue,t.sl,t.tp);
        }
        return info;
      }});
    const avgs = ["#559ff5","#e9a23c"].map(color=>chart.addSeries(L.LineSeries,
      {color,lineWidth:1,visible:ma,priceLineVisible:false,lastValueVisible:false,crosshairMarkerVisible:false}));
    graph = {chart,series,avgs,markers:L.createSeriesMarkers(series,[]),lines:[], seen:-1};
    const lookup = new Map(d.bars.map(b=>[b.t,b]));
    chart.subscribeCrosshairMove(p => printBar(lookup.get(p.time) || d.bars[active.cursor]));
    chart.subscribeClick(p=>{
      if (!p.point || $("#bt-level").getAttribute("aria-pressed") !== "true") return;
      const price = series.coordinateToPrice(p.point.y);
      if (Number.isFinite(price)) active.levels.push(price);
      $("#bt-level").setAttribute("aria-pressed","false");
      drawLines();
    });
  }
  function printBar(b) {
    if (!b || !$("#bt-ohlc")) return;
    const price = pricing;
    $("#bt-ohlc").textContent = `${dtLocal(b.t)} → закрытие ${dtLocal(b.t + active.data.step)}   Откр ${price(b.o)}    Макс ${price(b.h)}    Мин ${price(b.l)}    Закр ${price(b.c)}${b.rsi == null ? "" : "    RSI "+fmt(b.rsi)}`;
  }
  function drawLines(position = active.position) {
    const {series, lines} = graph;
    graph.selected=position;
    lines.forEach(l=>series.removePriceLine(l));
    const items = active.levels.map(price=>[price,"#9597ff","Уровень"]);
    if (position) items.push([position.entry,"#60a5fa","Вход"],[position.sl,"#f43f5e","SL"],[position.tp,"#10b981","TP"]);
    graph.lines = items.map(([price,color,title])=>series.createPriceLine({price,color,title,lineWidth:1,lineStyle:2,axisLabelVisible:true}));
    $("#bt-clear").disabled = !active.levels.length;
  }
  function drawChart(sim) {
    const {data:d,cursor:i} = active;
    const {chart,series,avgs,markers,seen} = graph;
    const candle = b=>({time:b.t,open:b.o,high:b.h,low:b.l,close:b.c});
    const cols=["fast","slow"];
    const b=d.bars[i];
    if (seen>=0 && seen+1===i) {
      series.update(candle(b));
      cols.forEach((k,j)=>avgs[j].update({time:b.t,value:b[k]}));
    } else {
      const shown=d.bars.slice(0,i+1);
      series.setData(shown.map(candle));
      cols.forEach((k,j)=>avgs[j].setData(shown.filter(r=>r[k]!==null).map(r=>({time:r.t,value:r[k]}))));
    }
    const points=[];
    for (const t of [...sim.trades,...(sim.position?[sim.position]:[])]) {
      points.push({time:d.bars[t.start].t,position:t.side===1?"belowBar":"aboveBar",shape:t.side===1?"arrowUp":"arrowDown",color:t.side===1?"#10b981":"#f43f5e"});
      if(t.end!=null) points.push({time:d.bars[t.end].t,position:t.side===1?"aboveBar":"belowBar",shape:"circle",color:"#e9a23c",size:0.65});
    }
    markers.setMarkers(points);
    drawLines(sim.position);
    printBar(b);
    if(seen<0) chart.timeScale().setVisibleLogicalRange({from:Math.max(-1,i-122),to:i+5});
    else if (active.cfg.strategy==="manual") chart.timeScale().scrollToPosition(4,false);
    graph.seen=i;
  }

  let lastSim;
  function paint() {
    const {data:d,cfg:c,cursor,orders} = active;
    const sim = lastSim = Simulator.run(d,c,cursor,orders);
    active.position = sim.position;
    drawChart(sim);
    const n=sim.trades.length, manual=c.strategy==="manual", finished=cursor>=d.bars.length-1||sim.balance<=0;
    $("#bt-export").disabled=!n;
    if(manual) {
      if(finished) stop();
      $("#bt-countdown").hidden=finished;
      if(!finished) replayTime(0);
      $("#bt-prev").disabled=cursor<d.start;
      $("#bt-step").disabled=$("#bt-play").disabled=finished;
      $("#bt-long").disabled=$("#bt-short").disabled=finished||!!sim.position;
      $("#bt-custom").disabled=finished||!!sim.position;
      $("#bt-close").disabled=finished||!sim.position;
      $("#bt-progress").textContent=`${cursor-d.start+1} / ${d.bars.length-d.start}`;
      $("#bt-position").hidden=false;
      const t=sim.position;
      $("#bt-position").textContent=sim.rejected===cursor ? "Вход отменён. Проверь стоп и цель относительно цены открытия." : finished ? "Сессия завершена" : t ?
        `${t.side===1?"Long":"Short"} · вход ${pricing(t.entry)} · стоп ${pricing(t.sl)} · цель ${pricing(t.tp)} · открытый результат ${signed((d.bars[cursor].c-t.entry)*t.side/t.distance-c.cost)}R` :
        "Нет позиции. Выбери направление или открой следующую свечу.";
    } else $("#bt-position").hidden=true;
    const metric = (key,value,v) => `<div><span>${key}</span><b class="${cls(v)}">${value}</b></div>`;
    $("#bt-stats").innerHTML=metric("Результат", signed(sim.totalR)+"R",sim.totalR)+
      metric("Сделки",n)+metric("Прибыльных",n?fmt(sim.wins/n*100)+"%":"—")+
      metric("Среднее",n?signed(sim.totalR/n)+"R":"—",sim.totalR)+
      metric("Profit factor",sim.pf===null?"—":sim.pf===Infinity?"∞":fmt(sim.pf))+
      metric("Макс. просадка",fmt(sim.dd)+"%",-sim.dd);
    const points=sim.equity, low=Math.min(...points), high=Math.max(...points);
    const path=points.map((v,i)=>`${i*1000/(points.length-1||1)},${high===low?40:76-70*(v-low)/(high-low)}`).join(" ");
    $("#bt-returns").textContent=`${fmt(c.balance)} → ${fmt(sim.balance)}  ·  ${signed(100*(sim.balance/c.balance-1))}%`;
    $("#bt-returns").className=cls(sim.balance-c.balance);
    $("#bt-curve").innerHTML=n?`<svg viewBox="0 0 1000 82" preserveAspectRatio="none" role="img" aria-label="Кривая капитала"><polyline points="${path}" fill="none" stroke="var(--${sim.balance>=c.balance?"accent":"neg"})" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>`:"";
    $("#bt-details").textContent=`Риск ${c.risk}% · стоп ${c.stop} ATR · цель ${c.reward}R · расходы ${c.cost}R на сделку · ${c.hold?"лимит "+c.hold+" свечей":"без лимита времени"} · ${c.side===1?"только Long":c.side===-1?"только Short":"оба направления"}${c.strategy==="ai"?" · порог "+c.threshold+"%":""} · стоп и цель на одной свече — ${sim.ambiguous}.`;
    const box=$("#bt-table");
    box.innerHTML=n?`<table><thead><tr><th>№</th><th>Сторона</th><th>Время входа</th><th>Вход</th><th>Стоп</th><th>Цель</th><th>Выход</th><th>Причина</th><th>R</th><th>Итог</th></tr></thead><tbody>${sim.trades.map((t,i)=>`
      <tr data-index="${i}" title="Показать сделку на графике"><td><button class="bt-jump">${i+1} ↗</button></td><td>${dirPill(t.side===1?"long":"short")}</td>
      <td>${dtLocal(d.bars[t.start].t)}</td><td>${pricing(t.entry)}</td><td>${pricing(t.sl)}</td><td>${pricing(t.tp)}</td><td>${pricing(t.exit)}</td>
      <td>${t.reason}</td><td class="${cls(t.r)}">${signed(t.r)}</td><td class="${cls(t.pnl)}">${signed(t.pnl)}</td></tr>`).reverse().join("")}</tbody></table>`:
      `<div class="bt-note">${manual?"Здесь появятся закрытые позиции.":"По выбранным правилам нет сделок. Проверь диапазон и параметры."}</div>`;
    box.onclick=e=>{
      const row=e.target.closest("[data-index]");
      if(!row)return;
      stop();
      const t=sim.trades[+row.dataset.index];
      graph.chart.timeScale().setVisibleLogicalRange({from:Math.max(-1,t.start-18),to:Math.min(cursor+5,t.end+15)});
      drawLines(t);
      $("#bt-chart").scrollIntoView({block:"center"});
    };
  }
  function advance(order) {
    if(!active || active.cfg.strategy!=="manual" || active.cursor>=active.data.bars.length-1) return;
    if ((order===1 || order===-1) && !$("#bt-levels").hidden) {
      const read=id=>$(id).value.trim() ? Number($(id).value.trim().replace(",", ".")) : null;
      const sl=read("#bt-sl"),tp=read("#bt-tp");
      if ([sl,tp].some(v=>v!==null && (!Number.isFinite(v) || v<=0))) {
        $("#bt-position").textContent="Укажи положительные цены или оставь поля пустыми.";
        return;
      }
      order={side:order,sl,tp};
      $("#bt-custom").click();
      $("#bt-sl").value=$("#bt-tp").value="";
    }
    if(order) active.orders[active.cursor]=order;
    active.cursor++;
    paint();
  }
  function replayTime(fraction) {
    replayFraction = fraction;
    $("#bt-countdown b").textContent = CandleClock.remaining(active.data.step * 1000 * (1 - fraction));
  }
  function startPlay() {
    stop();
    playing=true;
    $("#bt-play").textContent="Ⅱ Пауза";
    const duration = 1000 / Number($("#bt-speed").value);
    let start = performance.now() - replayFraction * duration;
    function tick(now) {
      if (!playing) return;
      if (now >= start + duration) {
        advance();
        if (!playing) return;
        // При медленной перерисовке показываем каждый бар, не пропуская шагов.
        start = now >= start + 2 * duration ? now : start + duration;
      }
      replayTime(Math.max(0, now - start) / duration);
      clock = requestAnimationFrame(tick);
    }
    clock = requestAnimationFrame(tick);
  }
  document.addEventListener("visibilitychange", () => { if (playing && document.hidden) stop(); });
  function exportRows() {
    const d=active.data;
    const rows=[["Инструмент","Интервал","Стратегия","Направление","Открытие","Вход","Стоп","Цель","Последняя свеча (открытие)","Выход","Причина","Результат R","Итог","Баланс","Издержки R"]];
    for (const t of lastSim.trades) rows.push([d.symbol,d.tf,names[active.cfg.strategy],t.side===1?"Long":"Short",dtLocal(d.bars[t.start].t),t.entry,t.sl,t.tp,dtLocal(d.bars[t.end].t),t.exit,t.reason,t.r,t.pnl,t.balance,active.cfg.cost]);
    const csv=rows.map(row=>row.map(v=>typeof v==="number"?String(+v.toFixed(8)).replace(".",","):'"'+String(v).replaceAll('"','""')+'"').join(";")).join("\r\n");
    const a=document.createElement("a");
    a.href=URL.createObjectURL(new Blob(["\uFEFF"+csv],{type:"text/csv;charset=utf-8"}));
    a.download=`backtest_${d.symbol}_${d.tf}_${today()}.csv`;
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  }

  // Сохранение полного набора свечей позволяет повторно открыть тест без сети.
  function archive(mode, fn) {
    return new Promise((ok,fail)=>{
      const req=indexedDB.open("tj.backtests",1);
      req.onupgradeneeded=()=>req.result.createObjectStore("sessions",{keyPath:"id",autoIncrement:true});
      req.onerror=()=>fail(req.error);
      req.onsuccess=()=>{
        const db=req.result;
        const tx=db.transaction("sessions",mode);
        const result=fn(tx.objectStore("sessions"));
        tx.oncomplete=()=>{db.close();ok(result.result);};
        tx.onabort=()=>{db.close();fail(tx.error);};
      };
    });
  }
  async function save(){
    stop();
    try {
      await archive("readwrite",s=>s.add({when:Date.now(),session:active,n:lastSim.trades.length,r:lastSim.totalR}));
      toast("Тест сохранён в этом браузере");
    } catch {toast("Не удалось сохранить тест в браузере",true);}
  }
  async function history() {
    stop();
    let stored;
    try { stored=await archive("readonly",s=>s.getAll()); }
    catch {return toast("Не удалось открыть хранилище тестов",true);}
    const dlg=document.createElement("dialog");
    dlg.className="dialog bt-history";
    dlg.innerHTML=`<div class="dialog-body"><h3>Сохранённые тесты</h3>${stored.reverse().map(({id,when,session:s,n,r})=>
      `<div class="bt-history-row"><button data-open="${id}"><b>${esc(s.data.symbol)} · ${esc(s.data.tf)} · ${names[s.cfg.strategy]}</b>
      <small>${dtLocal(when/1000)} · сделок — ${n} · ${signed(r)}R</small></button>
      <button class="btn btn-sm btn-danger" data-delete="${id}">Удалить</button></div>`).join("")||"Пока нет сохранённых тестов."}
      <div class="bt-note">Снимки сохраняются в текущем браузере вместе со свечами и шагами ручного теста. Очистка данных сайта удалит их.</div>
      <button class="btn" data-done>Закрыть</button></div>`;
    document.body.appendChild(dlg);
    dlg.onclose=()=>dlg.remove();
    dlg.onclick=async e=>{
      const el=e.target.closest("button");
      if(!el)return;
      if(el.dataset.open) {
        runId++;
        controller?.abort();
        const saved=stored.find(s=>s.id===+el.dataset.open);
        active=saved.session; fill(active.cfg); openSession(); dlg.close();
      } else if (el.dataset.delete) {
        if(!await confirmDialog("Удалить сохранённый тест?"))return;
        await archive("readwrite",s=>s.delete(+el.dataset.delete));
        el.closest(".bt-history-row").remove();
      } else dlg.close();
    };
    dlg.showModal();
  }

  PAGES.backtest = async preset => {
    dispose();
    const id=runId;
    [sources]=await Promise.all([api("GET","/api/technical"),loadChart()]);
    if(id!==runId || !location.hash.includes("backtest")) return;
    app.innerHTML=`<section class="bt-page">${formMarkup()}</section>`;
    const [sym,tf]=(preset||"").split("-");
    const linked=MarketData.list(sources).includes(sym) && Object.hasOwn(sources.intervals,tf);
    fill(linked?{...initial,symbol:sym,interval:tf,strategy:"ai",hold:3}:active?.cfg||initial);
    window.addEventListener("hashchange",dispose,{once:true});
    theme=new MutationObserver(()=>graph?.chart.applyOptions(themeOptions()));
    theme.observe(document.documentElement,{attributes:true,attributeFilter:["data-theme"]});
    $("#bt-form").onsubmit=e=>{e.preventDefault();start();};
    const form=$("#bt-form");
    form.onchange=e=>{
      if(e.target.name==="strategy" && e.target.value==="ai" && Number(form.elements.hold.value)===0) {
        form.elements.hold.value="3";
      }
      updateHint();
      if(active) message("Параметры изменены. Нажми «Запустить тест», чтобы пересчитать результаты.");
    };
    $("#bt-params").onclick=e=>{
      const advanced=$("#bt-advanced");
      advanced.hidden=!advanced.hidden;
      e.currentTarget.setAttribute("aria-expanded",String(!advanced.hidden));
      e.currentTarget.textContent=advanced.hidden?"Параметры ▾":"Параметры ▴";
    };
    $("#bt-form").addEventListener("invalid",()=>{if($("#bt-advanced").hidden)$("#bt-params").click();},true);
    $("#bt-step").onclick=()=>{stop();advance();};
    $("#bt-custom").onclick=e=>{
      stop();
      const box=$("#bt-levels");
      box.hidden=!box.hidden;
      e.currentTarget.setAttribute("aria-expanded",String(!box.hidden));
    };
    $("#bt-full").onclick=async()=>{
      const box=$(".bt-box");
      if(document.fullscreenElement) await document.exitFullscreen();
      else await box.requestFullscreen();
    };
    $("#bt-prev").onclick=()=>{
      stop();
      if(active.cursor>=active.data.start){
        active.cursor--;
        delete active.orders[active.cursor];
        paint();
      }
    };
    $("#bt-play").onclick=()=>playing?stop():startPlay();
    $("#bt-speed").onchange=()=>{if(playing)startPlay();};
    for(const [key,order] of [["long",1],["short",-1],["close","close"]]) {
      $("#bt-"+key).onclick=()=>{stop();advance(order);};
    }
    $("#bt-fit").onclick=()=>{graph.chart.timeScale().fitContent();drawLines();};
    $("#bt-ma").onclick=e=>{
      active.ma=!active.ma;
      e.currentTarget.setAttribute("aria-pressed",String(active.ma));
      graph.avgs.forEach(line=>line.applyOptions({visible:active.ma}));
    };
    $("#bt-level").onclick=e=>{
      const btn=e.currentTarget;
      const enable=btn.getAttribute("aria-pressed")!=="true";
      btn.setAttribute("aria-pressed",String(enable));
      if(enable) {stop();toast("Выбери цену на графике");}
    };
    $("#bt-clear").onclick=()=>{active.levels.pop();drawLines();};
    $("#bt-export").onclick=exportRows;
    $("#bt-save").onclick=save;
    $("#bt-archive").onclick=history;
    if(active && !linked) openSession();
    else start();
  };
})();
