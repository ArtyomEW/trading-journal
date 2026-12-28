"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {schedule, sessionFor, remaining} = require("../tradejournal/static/candle-clock.js");

const at = (iso, session = "fx") => schedule(Date.parse(iso + "Z"), session);
const iso = t => new Date(t).toISOString().slice(0, 16);

test("initial ticker selects the session", () => {
  assert.equal(sessionFor("OANDA:US30USD"), "us30");
  assert.equal(sessionFor("OANDA:XAUUSD"), "metal");
  assert.equal(sessionFor("OANDA:EURUSD"), "fx");
  assert.equal(sessionFor("COINBASE:BTCUSD"), "utc");
});

test("UTC intervals reset at the boundary, including the Monday open", () => {
  const edge = Date.parse("2026-12-28T00:00Z");
  const {MN1, ...closes} = schedule(edge - 1, "utc").closes;
  assert.equal(iso(MN1), "2027-01-01T00:00");
  for (const end of Object.values(closes)) assert.equal(end, edge);
  const next = schedule(edge, "utc").closes;
  assert.deepEqual(Object.values(next).map(t => (t - edge) / 60000),
    [1,3,5,15,30,60,120,240,1440,10080,5760]);
  assert.equal(remaining(1), "00:01");
  assert.equal(remaining(60000), "01:00");
  assert.equal(remaining(3600000), "01:00:00");
  assert.equal(remaining(next.W1 - edge), "7д 00:00:00");
});

test("calendar months and the last New York trading day", () => {
  assert.equal(iso(at("2028-02-01T00:00", "utc").closes.MN1), "2028-03-01T00:00");
  assert.equal(iso(at("2026-02-27T09:00").closes.MN1), "2026-02-27T22:00");
  assert.equal(iso(at("2026-03-01T23:00").closes.MN1), "2026-03-31T21:00");
  assert.equal(iso(at("2026-03-31T21:05").closes.MN1), "2026-04-30T21:00");
});

test("New York session shifts intraday, daily and weekly candles with DST", () => {
  const winter = at("2026-12-28T13:29:30", "metal").closes;
  assert.equal(iso(winter.M3), "2026-12-28T13:30");
  assert.equal(iso(winter.H4), "2026-12-28T14:00");
  assert.equal(iso(winter.D1), "2026-12-28T22:00");
  assert.equal(iso(winter.W1), "2027-01-01T22:00");
  const summer = at("2026-06-08T13:00").closes;
  assert.equal(iso(summer.H2), "2026-06-08T15:00");
  assert.equal(iso(summer.H4), "2026-06-08T17:00");
  assert.equal(iso(summer.D1), "2026-06-08T21:00");
  assert.equal(iso(summer.W1), "2026-06-12T21:00");
  assert.equal(iso(at("2026-06-07T21:05").closes.W1), "2026-06-12T21:00");
});

test("overnight breaks, Friday close and both DST weekends", () => {
  assert.equal(iso(at("2026-12-28T22:00").opens), "2026-12-28T22:05");
  assert.equal(iso(at("2026-12-28T22:55", "us30").opens), "2026-12-28T23:01");
  assert.equal(iso(at("2026-12-28T23:01", "metal").opens), "2026-12-28T23:05");
  assert.equal(iso(at("2026-12-28T23:05", "metal").closes.M5), "2026-12-28T23:10");
  assert.equal(iso(at("2026-03-06T21:59").opens), "2026-03-08T21:05");
  assert.equal(iso(at("2026-10-31T12:00").opens), "2026-11-01T22:05");
  assert.equal(iso(at("2026-11-01T04:30").opens), "2026-11-01T22:05");
});
