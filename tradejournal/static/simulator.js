"use strict";

// Чистая симуляция. Оба режима используют одинаковые правила исполнения.
// Индекс i указывает на уже закрытую свечу, приказ исполняется на i + 1.
const Simulator = (() => {
  function signal(bars, i, cfg) {
    const b = bars[i], prev = bars[i-1];
    if (b.atr == null || prev?.atr == null) return 0;
    switch (cfg.strategy) {
      case "ema":
        if (prev.fast <= prev.slow && b.fast > b.slow) return 1;
        if (prev.fast >= prev.slow && b.fast < b.slow) return -1;
        break;
      case "break":
        return b.c > b.high20 ? 1 : b.c < b.low20 ? -1 : 0;
      case "rsi":
        if (prev.rsi <= 30 && b.rsi > 30) return 1;
        if (prev.rsi >= 70 && b.rsi < 70) return -1;
        break;
      case "ai": {
        if (!b.p) return 0;
        const [up, flat, down] = b.p;
        if (up > flat && up > down && up >= cfg.threshold / 100) return 1;
        if (down > flat && down > up && down >= cfg.threshold / 100) return -1;
        break;
      }
    }
    return 0;
  }

  function run(data, cfg, cursor, orders = {}) {
    const {bars, start} = data;
    const manual = cfg.strategy === "manual";
    const end = Math.min(cursor, bars.length - 1);
    const trades = [], equity = [cfg.balance];
    let position = null, peak = cfg.balance, balance = cfg.balance, dd = 0, rejected = null;
    let gains = 0, losses = 0, wins = 0, totalR = 0, ambiguous = 0;
    const close = (i, price, reason, atOpen = false) => {
      const t = position;
      const r = Number(((price - t.entry) * t.side / t.distance - cfg.cost).toFixed(10));
      const pnl = r * t.risk;
      balance += pnl;
      totalR += r;
      if (pnl > 0) { gains += pnl; wins++; }
      if (pnl < 0) losses -= pnl;
      peak = Math.max(peak, balance);
      dd = Math.max(dd, 100*(peak - balance)/peak);
      equity.push(balance);
      trades.push({...t, end:i, exit:price, reason, atOpen, r, pnl, balance});
      position = null;
    };
    for (let i = start; i <= end; i++) {
      if (balance <= 0) break;
      const b = bars[i], prev = bars[i-1];
      const action = manual ? orders[i-1] : signal(bars, i-1, cfg);
      const order = action?.side ?? action;
      if (!position && (order === 1 || order === -1) && (!cfg.side || cfg.side === order)) {
        const distance = action?.sl != null ? (b.o-action.sl)*order : prev.atr * cfg.stop;
        const target = action?.tp ?? b.o + order*distance*cfg.reward;
        if (distance > 0 && (target-b.o)*order > 0) {
          position = {start:i, side:order, entry:b.o, distance, risk:balance*cfg.risk/100,
            sl:action?.sl ?? b.o - order*distance, tp:target};
        } else rejected = i;
      }
      if (!position) continue;
      const {side, sl, tp, start:opened} = position;
      const stop = side > 0 ? b.l <= sl : b.h >= sl;
      const take = side > 0 ? b.h >= tp : b.l <= tp;
      if ((b.o - sl)*side <= 0) close(i, b.o, "Гэп · стоп", true);
      else if ((b.o - tp)*side >= 0) close(i, tp, "Гэп · цель", true);
      else if (order === "close") close(i, b.o, "Вручную", true);
      else if (stop) {
        if (take) ambiguous++;
        close(i, sl, take ? "Стоп и цель" : "Стоп");
      } else if (take) close(i, tp, "Цель");
      else if (cfg.hold && i-opened+1 >= cfg.hold) close(i, b.c, "Лимит свечей");
      else if (i === bars.length-1) close(i, b.c, "Конец теста");
    }
    return {trades, position, equity, balance, dd, wins, totalR, ambiguous, rejected,
      pf:losses > 0 ? gains/losses : gains > 0 ? Infinity : null};
  }
  return {run, signal};
})();
if (typeof module !== "undefined" && module.exports) module.exports = Simulator;
