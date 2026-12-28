"use strict";

const QUOTE_DEFAULTS = ["XAUUSD", "USDCAD", "GBPUSD", "USDJPY", "NZDUSD", "AUDJPY", "AUDUSD", "US30", "EURJPY", "CADJPY", "AUDCHF", "GBPAUD", "BTCUSD", "EURAUD", "GBPCAD", "EURCAD", "EURGBP", "AUDCAD", "EURCHF", "EURUSD", "GBPJPY", "SOLUSD"];

// Только публичные данные. Для анализа и бэктеста используются одни и те же источники.
const MarketData = (() => {
  function list(sources) {
    return [...new Set([...QUOTE_DEFAULTS, ...Object.keys(sources.deriv), ...Object.keys(sources.gmo), ...Object.keys(sources.coinbase)])];
  }
  function provider(sources, ticker) {
    return sources.coinbase[ticker] ? "Coinbase" : sources.gmo[ticker] ? "GMO Coin · BID" : "Deriv";
  }
  function deriv(code, step, signal, end, count) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket("wss://api.derivws.com/trading/v1/options/ws/public");
      const abort = () => finish(null, "Загрузка прервана.");
      const finish = (data, error) => {
        signal.removeEventListener("abort", abort);
        ws.onopen = ws.onerror = ws.onmessage = ws.onclose = null;
        ws.close();
        if (error) reject(new Error(error));
        else resolve(data);
      };
      signal.addEventListener("abort", abort, { once: true });
      ws.onopen = () => ws.send(JSON.stringify({
        ticks_history: code, style: "candles", count, end: end ? String(end) : "latest",
        granularity: step, adjust_start_time: 1
      }));
      ws.onclose = ws.onerror = () => finish(null, "Нет подключения к Deriv.");
      ws.onmessage = ({ data }) => {
        try {
          const msg = JSON.parse(data);
          if (!msg.candles?.length) return finish(null, "Deriv не вернул свечи для этого интервала.");
          finish(msg.candles.map(b => [b.epoch, b.open, b.high, b.low, b.close].map(Number)));
        } catch { finish(null, "Не удалось прочитать свечи Deriv."); }
      };
    });
  }
  async function load(sources, ticker, interval, signal, {end, count, update, progress} = {}) {
    const step = sources.intervals[interval], crypto = sources.coinbase[ticker];
    if (signal.aborted) throw new Error("Загрузка отменена.");
    if (sources.gmo[ticker]) {
      const res = await fetch("/api/market/cadjpy", { method:"POST", signal, headers:{"Content-Type":"application/json"},
        body: JSON.stringify({interval, end, count: count || (update ? 6 : 490)}) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      return data.bars;
    }
    const rows = new Map();
    if (!crypto) {
      let boundary = end;
      const target = count || 1200;
      for (let page = 0; page < (count ? 5 : 1); page++) {
        if (signal.aborted) throw new Error("Загрузка отменена.");
        let part;
        try {
          part = await deriv(sources.deriv[ticker], step, signal, boundary, Math.min(2400, Math.max(100, target - rows.size + 5)));
        } catch (e) {
          if (!signal.aborted && rows.size >= 82) break;
          throw e;
        }
        const before = rows.size;
        for (const row of part) if (!end || row[0] + step <= end) rows.set(row[0], row);
        progress?.(rows.size);
        if (rows.size >= target || rows.size === before) break;
        boundary = Math.min(...part.map(b => b[0])) - 1;
      }
    } else {
      const unit = sources.granularities[interval];
      const pages = count ? Math.ceil((count+2)*step/unit/298) : update ? 1 : Math.min(4, Math.ceil(490*step/unit/298));
      let until = end || Math.floor(Date.now()/1000);
      for (let i = 0; i < pages; i++) {
        if (i) await new Promise(resolve => setTimeout(resolve, 210));
        const start = until - 298 * unit;
        const params = new URLSearchParams({ granularity: unit, start, end: until });
        const res = await fetch(`https://api.exchange.coinbase.com/products/${crypto}/candles?${params}`,
          { signal, credentials: "omit", referrerPolicy: "no-referrer" });
        if (!res.ok) throw new Error("Coinbase не вернул историю свечей.");
        const part = await res.json();
        if (!part.length) break;
        for (const [t, l, h, o, c] of part) rows.set(t, [t, o, h, l, c]);
        progress?.(Math.floor(rows.size * unit / step));
        until = start;
      }
    }
    return [...rows.values()];
  }
  return { load, list, provider };
})();
