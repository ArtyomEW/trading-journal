"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {run,signal} = require("../tradejournal/static/simulator.js");

const cfg = {strategy:"manual", balance:10000, stop:1, reward:2, risk:1, cost:0.05, hold:0, side:0};
const b = (o=100,h=100.25,l=99.75,c=100) => ({o,h,l,c,atr:1,fast:1,slow:1,rsi:50});
function simulate(candles, orders, extra={}, end=candles.length) {
  return run({bars:[b(),...candles],start:1}, {...cfg,...extra}, end, orders);
}

test("Long на открытии следующей свечи, расходы и реинвестирование",()=>{
  const r=simulate([b(103,106,103,105),b(101,102,100,101)],{0:1,1:-1});
  assert.equal(r.trades[0].entry,103);
  assert.equal(r.trades[0].r,1.95);
  assert.equal(r.trades[1].r,-1.05);
  assert.equal(r.trades[1].risk,101.95);
  assert.equal(r.wins,1);
  assert.ok(Math.abs(r.dd-1.05)<1e-8);
  assert.ok(Math.abs(r.pf-195/(101.95*1.05))<1e-8);
});
test("Внутри одной свечи первым считается стоп",()=>{
  const r=simulate([b(100,103,97)],{0:-1});
  assert.equal(r.ambiguous,1);
  assert.equal(r.trades[0].exit,101);
  assert.equal(r.balance,9895);
});
test("Гэп через стоп и через цель",()=>{
  assert.equal(simulate([b(),b(97,100,95)],{0:1}).trades[0].r,-3.05);
  assert.equal(simulate([b(),b(97,101,96)],{0:-1,1:"close"}).trades[0].r,1.95);
});
test("Скрытые свечи и будущие приказы не влияют на открытую позицию",()=>{
  const a=simulate([b(),b(80,90,70,80)],{0:1,1:"close"},{},1);
  const z=simulate([b(),b(180,190,170,180)],{0:1},{},1);
  assert.deepEqual(a,z);
  assert.equal(a.trades.length,0);
  assert.equal(a.position.sl,99);
});
test("Стоп и цель вручную, выход в начале следующей свечи",()=>{
  const r=simulate([b(),b(101,110,93)],{0:{side:1,sl:98,tp:104},1:"close"});
  assert.equal(r.trades[0].r,0.45);
  assert.equal(r.trades[0].reason,"Вручную");
  assert.equal(simulate([b()],{0:{side:1,sl:105}}).rejected,1);
});
test("EMA, пробой, RSI и фильтр вероятности ИИ",()=>{
  const data=[{...b(),rsi:29},{...b(),fast:2,high20:98,p:[0.15,0.2,0.65]}];
  for(const strategy of ["ema","break","rsi"]) assert.equal(signal(data,1,{strategy}),1);
  assert.equal(signal(data,1,{strategy:"ai",threshold:60}),-1);
  assert.equal(signal(data,1,{strategy:"ai",threshold:70}),0);
  const r=run({bars:[...data,b(101,101.2,100.8,101)],start:2},{...cfg,strategy:"ema"},2);
  assert.equal(r.trades[0].entry,101);
  assert.equal(r.trades[0].reason,"Конец теста");
});
