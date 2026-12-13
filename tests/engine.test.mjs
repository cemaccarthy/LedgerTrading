// Run: node tests/engine.test.mjs
import assert from "node:assert/strict";
import { createEngine, DEFAULT_FEES } from "../js/engine.js";
import { session, dayOrderExpiry, instrument } from "../js/markets.js";

let T = Date.UTC(2026, 11, 14, 15, 0); // Mon 14 Dec 2026, 10:00 New York
const quotes = {};
const rates = { USD: 1.38, EUR: 1.5, GBP: 1.75, CAD: 1 };
const q = (sym, last, spread = 0.02) => { quotes[sym] = { last, bid: last - spread / 2, ask: last + spread / 2, ts: T, recv: T }; };
const divs = {};
let drip = false;
const mk = (opts = {}) => {
  const e = createEngine({ getQuote: s => quotes[s], rateToCad: c => rates[c], now: () => T, fees: () => DEFAULT_FEES, prefs: () => ({ autoConvert: "auto", drip }), getDividends: s => divs[s] });
  e.reset({ cash: 100000, type: "margin", ...opts });
  return e;
};
let n = 0;
const test = (name, fn) => { try { fn(); n++; console.log("✓", name); } catch (e) { console.error("✗", name); throw e; } };

test("sessions", () => {
  assert.equal(session("US", T), "open");
  assert.equal(session("US", Date.UTC(2026, 11, 14, 13, 0)), "pre");
  assert.equal(session("US", Date.UTC(2026, 11, 25, 15, 0)), "closed");
  assert.equal(session("LSE", T), "open");
  assert.equal(session("LSE", Date.UTC(2026, 11, 14, 16, 31)), "closed");
  assert.equal(session("XETRA", Date.UTC(2026, 11, 14, 8, 0)), "open");
  assert.equal(session("FX", Date.UTC(2026, 11, 19, 12, 0)), "closed"); // Saturday
  assert.equal(session("CRYPTO", Date.UTC(2026, 11, 19, 12, 0)), "open");
  assert.equal(dayOrderExpiry("US", false, T), Date.UTC(2026, 11, 14, 21, 0));
  assert.equal(dayOrderExpiry("US", false, Date.UTC(2026, 11, 19, 12)), Date.UTC(2026, 11, 21, 21, 0)); // weekend → Monday close
});

test("symbols", () => {
  assert.equal(instrument("shop.to").market, "TSX");
  assert.equal(instrument("eurusd").sym, "EUR/USD");
  assert.equal(instrument("btcusd").sym, "BTC-USD");
  assert.equal(instrument("BRK.B").market, "US");
  assert.equal(instrument("VOD.L").ccy, "GBP");
});

test("market buy CAD stock with commission", () => {
  const e = mk(); q("RY.TO", 180);
  // TSX opens 09:30 Toronto = same as NY
  const r = e.place({ sym: "RY.TO", side: "buy", qty: 100, type: "mkt" });
  assert.ok(r.ok, r.error);
  assert.equal(r.order.status, "filled");
  assert.equal(e.state.pos["RY.TO"].qty, 100);
  assert.ok(Math.abs(e.state.cash.CAD - (100000 - 100 * 180.01 - 9.95)) < 1e-6);
});

test("US buy auto-converts CAD with fee", () => {
  const e = mk(); q("AAPL", 200);
  const r = e.place({ sym: "AAPL", side: "buy", qty: 10, type: "mkt" });
  assert.ok(r.ok);
  assert.ok(Math.abs(e.state.cash.USD || 0) < 1e-6, "USD should net to zero");
  const cost = (10 * 200.01 + 9.95) * 1.38 * 1.015;
  assert.ok(Math.abs(e.state.cash.CAD - (100000 - cost)) < 0.01);
});

test("limit order works then fills on price move, bracket children activate, OCO cancels", () => {
  const e = mk(); q("MSFT", 400);
  const r = e.place({ sym: "MSFT", side: "buy", qty: 10, type: "lmt", limit: 395, tp: 420, sl: 380 });
  assert.ok(r.ok, r.error);
  assert.equal(r.order.status, "working");
  q("MSFT", 394); e.process("MSFT");
  assert.equal(r.order.status, "filled");
  const kids = r.order.children.map(id => e.order(id));
  assert.deepEqual(kids.map(k => k.status), ["working", "working"]);
  q("MSFT", 421); e.process("MSFT");
  assert.equal(kids[0].status, "filled");
  assert.equal(kids[1].status, "cancelled");
  assert.equal(e.state.pos.MSFT, undefined);
  const realized = e.state.fills.at(-1).realized;
  assert.ok(realized > 0);
});

test("stop and trailing stop", () => {
  const e = mk(); q("NVDA", 100);
  e.place({ sym: "NVDA", side: "buy", qty: 50, type: "mkt" });
  const t = e.place({ sym: "NVDA", side: "sell", qty: 50, type: "trail", trailAmt: 5, trailPct: true, tif: "gtc" }).order;
  q("NVDA", 110); e.process("NVDA");
  assert.equal(t.status, "working"); assert.ok(Math.abs(t.stop - 104.5) < 1e-9);
  q("NVDA", 104); e.process("NVDA");
  assert.equal(t.status, "filled");
});

test("short sale needs margin, cash account refuses", () => {
  const c = mk({ type: "cash" }); q("TSLA", 250);
  const r = c.place({ sym: "TSLA", side: "sell", qty: 10, type: "mkt" });
  assert.equal(r.ok, false);
  const m = mk(); const r2 = m.place({ sym: "TSLA", side: "sell", qty: 10, type: "mkt" });
  assert.ok(r2.ok, r2.error);
  assert.equal(m.state.pos.TSLA.qty, -10);
  assert.ok(m.state.cash.USD > 0);
});

test("buying power limit", () => {
  const e = mk(); q("SPY", 600);
  const r = e.place({ sym: "SPY", side: "buy", qty: 1000, type: "mkt" }); // ~828k CAD, 2x would be ~200k
  assert.equal(r.ok, false);
  assert.match(r.error, /buying power/i);
});

test("FX pair trade moves balances, fee in CAD", () => {
  const e = mk(); q("USD/CAD", 1.38, 0.0002);
  const r = e.place({ sym: "USD/CAD", side: "buy", qty: 10000, type: "mkt" });
  assert.ok(r.ok, r.error);
  assert.equal(e.state.cash.USD, 10000);
  assert.ok(e.state.cash.CAD < 100000 - 13800);
});

test("day order expires at close; market orders queue while closed", () => {
  const e = mk(); q("AAPL", 200);
  const r = e.place({ sym: "AAPL", side: "buy", qty: 1, type: "lmt", limit: 150 });
  T = Date.UTC(2026, 11, 14, 21, 1); e.tick();
  assert.equal(r.order.status, "expired");
  // Market order placed overnight waits for the open
  const r2 = e.place({ sym: "AAPL", side: "buy", qty: 1, type: "mkt" });
  assert.equal(r2.order.status, "working");
  T = Date.UTC(2026, 11, 15, 14, 31); q("AAPL", 201); e.tick();
  assert.equal(r2.order.status, "filled");
});

test("interest and borrow accrue daily", () => {
  T = Date.UTC(2026, 11, 15, 15, 0);
  const e = mk(); q("TSLA", 250);
  e.place({ sym: "TSLA", side: "sell", qty: 100, type: "mkt" });
  T += 2 * 86400000; e.tick();
  const borrow = e.state.ledger.filter(l => l.kind === "borrow");
  assert.equal(borrow.length, 2);
});

test("dividends: eligibility, withholding, payment, shorts, no double pay", () => {
  T = Date.UTC(2026, 11, 14, 15, 0);
  const e = mk(); q("KO", 70); q("ENB.TO", 60);
  e.place({ sym: "KO", side: "buy", qty: 100, type: "mkt" });
  e.place({ sym: "ENB.TO", side: "sell", qty: 50, type: "mkt" }); // short
  divs.KO = [{ ex: "2026-12-16", pay: "2026-12-18", amount: 0.51 }, { ex: "2026-12-01", pay: "2026-12-10", amount: 0.51 }];
  divs["ENB.TO"] = [{ ex: "2026-12-16", pay: "2026-12-16", amount: 0.9425 }];
  // buying ON the ex-date doesn't qualify
  T = Date.UTC(2026, 11, 16, 15, 0);
  e.place({ sym: "KO", side: "buy", qty: 10, type: "mkt" });
  e.dividends();
  const ko = e.state.divs.find(d => d.sym === "KO");
  assert.equal(e.state.divs.filter(d => d.sym === "KO").length, 1, "dividend before account opened is ignored");
  assert.equal(ko.qty, 100); assert.equal(ko.status, "pending");
  assert.equal(ko.gross, 51); assert.equal(ko.wht, 7.65); assert.equal(ko.net, 43.35);
  const enb = e.state.divs.find(d => d.sym === "ENB.TO");
  assert.equal(enb.status, "paid"); assert.equal(enb.net, -47.13);
  const usd = e.state.cash.USD || 0;
  T = Date.UTC(2026, 11, 18, 15, 0); e.dividends(); e.dividends();
  assert.equal(ko.status, "paid");
  assert.ok(Math.abs((e.state.cash.USD || 0) - usd - 43.35) < 1e-6);
  assert.equal(e.state.divs.length, 2);
});

test("dividend reinvestment buys whole shares commission-free", () => {
  T = Date.UTC(2026, 11, 14, 15, 0); drip = true;
  const e = mk(); q("T.TO", 20);
  e.place({ sym: "T.TO", side: "buy", qty: 1000, type: "mkt" });
  divs["T.TO"] = [{ ex: "2026-12-15", pay: "2026-12-15", amount: 0.4 }];
  T = Date.UTC(2026, 11, 15, 15, 0); e.dividends();
  assert.equal(e.state.pos["T.TO"].qty, 1019); // 400 CAD / 20.01 ask = 19 shares
  assert.equal(e.state.fills.at(-1).type, "drip");
  drip = false;
});

await (async () => {
  T = Date.UTC(2026, 11, 15, 15, 0);
  const e = mk(); q("AAPL", 200);
  const r = e.place({ sym: "AAPL", side: "buy", qty: 5, type: "lmt", limit: 190, tif: "gtc" });
  e.state.lastSeen = T; T += 3600000 * 3;
  const fills = await e.catchUp(async () => [
    { t: T - 7200000, o: 199, h: 200, l: 195, c: 196 },
    { t: T - 3600000, o: 192, h: 193, l: 188, c: 189 },
  ]);
  assert.equal(fills, 1); assert.equal(r.order.status, "filled"); assert.equal(r.order.avgFill, 190);
  n++; console.log("✓ catch-up fills at limit");
})();

console.log(`\n${n} tests passed`);
