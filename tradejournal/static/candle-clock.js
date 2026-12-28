"use strict";

// Время в миллисекундах Unix. Расписание независимо от часового пояса компьютера.
const CandleClock = (() => {
  const minute = 60_000, hour = 60 * minute, day = 24 * hour;
  const intervals = { M1:"1", M3:"3", M5:"5", M15:"15", M30:"30", H1:"60", H2:"120", H4:"240", D1:"D", W1:"W", MN1:"M" };
  const nyHour = new Intl.DateTimeFormat("en-US", { timeZone:"America/New_York", hour:"numeric", hourCycle:"h23" });
  function nyOffset(time) {
    const difference = Number(nyHour.format(time)) - new Date(time).getUTCHours();
    return ((difference + 36) % 24 - 12) * hour;
  }

  function sessionFor(symbol) {
    const name = symbol.split(":").pop();
    if (/^XA[UG]/.test(name)) return "metal";
    if (/^US30(USD)?$/.test(name)) return "us30";
    if (/^(OANDA|FX|FXCM|FOREXCOM):[A-Z]{6}$/.test(symbol)) return "fx";
    return "utc";
  }

  // Сетка свечей TradingView и фактическое начало торгов могут отличаться.
  // Обычные сессии OANDA без праздничных и внеплановых изменений.
  const reopen = { fx:17*hour+5*minute, metal:18*hour+5*minute, us30:18*hour+minute };
  function schedule(now, session) {
    let start, end, weekEnd;
    if (session === "utc") {
      start = Math.floor(now / day) * day;
      end = start + day;
      weekEnd = end + ((7 - new Date(now).getUTCDay()) % 7) * day;
    } else {
      const offset = nyOffset(now);
      const local = now + offset;
      const midnight = Math.floor(local / day) * day;
      const weekday = new Date(local).getUTCDay();
      const elapsed = local - midnight;
      const todayOpen = weekday !== 6 && weekday !== 0 && elapsed < 17*hour - minute;
      const tonightOpen = weekday < 5 && elapsed >= reopen[session];
      if (!todayOpen && !tonightOpen) {
        const open = midnight + (weekday === 5 || weekday === 6 ? 7 - weekday : 0) * day + reopen[session];
        // В выходные до открытия может измениться смещение Нью-Йорка.
        return { opens: open - nyOffset(open) };
      }
      end = midnight - offset + 17*hour + (tonightOpen ? day : 0);
      start = end - day;
      weekEnd = midnight - offset + (5 - weekday) * day + 17*hour;
    }
    // Дату месяца определяет торговый день. Вечером в Нью-Йорке уже идёт следующая сессия.
    const tradingDate = new Date(session === "utc" ? start : end);
    let monthEnd = Date.UTC(tradingDate.getUTCFullYear(), tradingDate.getUTCMonth() + 1, 1);
    if (session !== "utc") {
      monthEnd += 17*hour - day;
      while ([0, 6].includes(new Date(monthEnd).getUTCDay())) monthEnd -= day;
      monthEnd -= nyOffset(monthEnd);
    }
    const closes = {};
    for (const [tf, value] of Object.entries(intervals)) {
      if (tf === "D1") closes[tf] = end;
      else if (tf === "W1") closes[tf] = weekEnd;
      else if (tf === "MN1") closes[tf] = monthEnd;
      else {
        const step = Number(value) * minute;
        closes[tf] = Math.min(end, start + (Math.floor((now - start) / step) + 1) * step);
      }
    }
    return { closes };
  }

  function remaining(ms) {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const pad = n => String(n).padStart(2, "0");
    const days = Math.floor(total / 86400);
    return (days ? days + "д " : "") + (total >= 3600 ? pad(Math.floor(total / 3600) % 24) + ":" : "") +
      pad(Math.floor(total / 60) % 60) + ":" + pad(total % 60);
  }

  return { intervals, sessionFor, schedule, remaining };
})();
if (typeof module !== "undefined" && module.exports) module.exports = CandleClock;
