// LedgerTrading — market data: live quotes, price history and exchange rates.
//
// Sources (all free):
//   Coinbase Exchange  crypto: live bid/ask over WebSocket, candles over REST. No key.
//   Finnhub            US stocks live over WebSocket; quotes over REST (60 calls/min); currency pairs (OANDA).
//   Twelve Data        price history for stocks and currency pairs; quote fallback (8 calls/min, 800/day).
//   Frankfurter (ECB)  daily reference exchange rates, used only to value balances until a live rate arrives.
//   Alpha Vantage      dividend history and upcoming dividends (25 calls/day), refreshed every few days per stock.
// Non-US exchanges are treated as delayed (about 15 minutes) on free plans.

import { instrument, MARKETS, session } from "./markets.js";
import { bus, store, isNum, round, BASE_CCY, CURRENCIES } from "./core.js";

// ---------- keys (kept on this device only) ----------
export const keys = {
  get finnhub() { return store.get("key.finnhub", ""); },
  get twelve() { return store.get("key.twelve", ""); },
  get alpha() { return store.get("key.alpha", ""); },
  set(name, v) { store.set("key." + name, (v || "").trim()); bus.emit("keys", name); },
};

// ---------- quotes ----------
const quotes = new Map();
export const getQuote = sym => quotes.get(sym);
export const allQuotes = () => quotes;

const SPREAD_BPS = { US: 1, TSX: 4, LSE: 6, XETRA: 5, EPA: 5, AMS: 5 };
const MAJORS = new Set(["EUR/USD", "USD/JPY", "GBP/USD", "USD/CAD", "USD/CHF", "AUD/USD", "NZD/USD"]);

function modelSpread(inst, last) {
  if (inst.type === "fx") return inst.pip * (MAJORS.has(inst.sym) ? 1.0 : 2.0) / 2;
  if (inst.type === "crypto") return last * 0.0005 / 2;
  const tick = last < 1 ? 0.0001 : 0.01;
  return Math.max(tick / 2, last * (SPREAD_BPS[inst.market] ?? 5) / 2 / 10000);
}
function roundTo(v, step, mode) {
  const n = v / step;
  const r = mode === "up" ? Math.ceil(n - 1e-9) : mode === "down" ? Math.floor(n + 1e-9) : Math.round(n);
  return +(r * step).toFixed(10);
}

/** Merge a price update into the quote for `sym` and broadcast it. */
export function updateQuote(sym, patch, source) {
  const inst = instrument(sym);
  if (!inst) return;
  const prev = quotes.get(sym) || { sym };
  const q = { ...prev, ...patch, sym, source: source || prev.source, recv: Date.now() };
  if (!isNum(q.last) || q.last <= 0) return;
  if (!patch.realBook) {
    const hs = modelSpread(inst, q.last);
    const step = inst.type === "fx" ? inst.tick : inst.type === "crypto" ? (q.last >= 1 ? 0.01 : 1e-6) : (q.last < 1 ? 0.0001 : 0.01);
    q.bid = roundTo(q.last - hs, step, "down");
    q.ask = roundTo(q.last + hs, step, "up");
    if (q.ask <= q.bid) q.ask = +(q.bid + step).toFixed(10);
    q.est = true;
  } else q.est = false;
  delete q.realBook;
  if (isNum(q.prevClose) && q.prevClose > 0) { q.chg = q.last - q.prevClose; q.chgPct = q.chg / q.prevClose * 100; }
  q.dir = isNum(prev.last) ? (q.last > prev.last ? 1 : q.last < prev.last ? -1 : 0) : 0;
  q.delayed = inst.delayed;
  if (isNum(q.last)) { q.high = Math.max(q.high ?? q.last, q.last); q.low = Math.min(q.low ?? q.last, q.last); }
  quotes.set(sym, q);
  bus.emit("quote", q);
}

// ---------- feed status ----------
export const feeds = {
  coinbase: { state: "idle", info: "" },
  finnhub: { state: "nokey", info: "" },
  twelve: { state: "nokey", info: "" },
  rates: { state: "idle", info: "" },
  alpha: { state: "nokey", info: "" },
};
function setFeed(name, state, info = "") {
  const f = feeds[name];
  if (f.state === state && f.info === info) return;
  f.state = state; f.info = info; bus.emit("feed", { name, ...f });
}

async function getJSON(url, opts) {
  const r = await fetch(url, { cache: "no-store", ...opts });
  if (r.status === 429) throw Object.assign(new Error("rate limited"), { status: 429 });
  if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status });
  return r.json();
}

// ---------- subscriptions & priorities ----------
// Each symbol has a priority, so the free request budgets go to what matters:
//   3 = on screen / active, 2 = has working orders or a position, 1 = watchlist.
const prio = new Map();
export function setPriorities(map) {
  prio.clear();
  for (const [s, p] of map) prio.set(s, p);
  coinbase.sync(); finnhub.syncWs();
}
const wanted = type => [...prio.keys()].map(s => instrument(s)).filter(i => i && (!type || type(i)));

// ---------- Coinbase (crypto) ----------
const coinbase = {
  ws: null, subscribed: new Set(), backoff: 1000, timer: null,
  sync() {
    const want = new Set(wanted(i => i.type === "crypto").map(i => i.cb));
    if (!want.size && !this.ws) return;
    if (!this.ws || this.ws.readyState > 1) return this.connect();
    if (this.ws.readyState !== 1) return;
    const add = [...want].filter(p => !this.subscribed.has(p));
    const del = [...this.subscribed].filter(p => !want.has(p));
    if (add.length) this.ws.send(JSON.stringify({ type: "subscribe", product_ids: add, channels: ["ticker"] }));
    if (del.length) this.ws.send(JSON.stringify({ type: "unsubscribe", product_ids: del, channels: ["ticker"] }));
    add.forEach(p => this.subscribed.add(p)); del.forEach(p => this.subscribed.delete(p));
  },
  connect() {
    clearTimeout(this.timer);
    try { this.ws?.close(); } catch {}
    setFeed("coinbase", "connecting");
    const ws = new WebSocket("wss://ws-feed.exchange.coinbase.com");
    this.ws = ws; this.subscribed.clear();
    ws.onopen = () => { this.backoff = 1000; setFeed("coinbase", "live"); this.sync(); };
    ws.onmessage = ev => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.type !== "ticker" || !m.product_id) return;
      const sym = m.product_id;
      updateQuote(sym, {
        last: +m.price, bid: +m.best_bid, ask: +m.best_ask, bidSize: +m.best_bid_size, askSize: +m.best_ask_size,
        prevClose: +m.open_24h, open: +m.open_24h, high: +m.high_24h, low: +m.low_24h, volume: +m.volume_24h,
        ts: Date.parse(m.time) || Date.now(), lastSize: +m.last_size, realBook: isNum(+m.best_bid) && +m.best_bid > 0,
      }, "Coinbase");
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      setFeed("coinbase", "down", "reconnecting");
      this.timer = setTimeout(() => this.connect(), this.backoff);
      this.backoff = Math.min(this.backoff * 2, 30000);
    };
    ws.onerror = () => { try { ws.close(); } catch {} };
  },
};

// ---------- request scheduler ----------
function makePoller({ name, minGapMs, dailyMax = Infinity, fetchOne, interval }) {
  const last = new Map();
  let busy = false;
  const dayKey = () => "credits." + name + "." + new Date().toISOString().slice(0, 10);
  const used = () => store.get(dayKey(), 0);
  const p = {
    last, used, dailyMax,
    spend(n = 1) { store.set(dayKey(), used() + n); },
    async step() {
      if (busy) return;
      let best = null, bestScore = -Infinity;
      const now = Date.now();
      for (const [sym, pr] of prio) {
        const iv = interval(sym, pr);
        if (iv == null) continue;
        const age = now - (last.get(sym) || 0);
        if (age < iv) continue;
        if (used() >= dailyMax * (pr >= 2 ? 1 : 0.75)) continue; // keep the last quarter of the day's budget for orders
        const score = pr * 1e9 + age;
        if (score > bestScore) { best = sym; bestScore = score; }
      }
      if (!best) return;
      busy = true; last.set(best, now);
      try { await fetchOne(best); } catch (e) { if (e.status === 429) last.set(best, now + 60000); }
      finally { busy = false; }
    },
    start() { setInterval(() => p.step(), minGapMs); },
    poke(sym) { last.delete(sym); p.step(); },
  };
  return p;
}

// ---------- Finnhub ----------
const fhNoData = new Set(store.get("fh.nodata", []));
const finnhub = {
  ws: null, subscribed: new Set(), backoff: 2000, timer: null,
  wsSymbols() {
    // Finnhub's free WebSocket streams US stocks and currency pairs. Limit 50 symbols.
    return wanted(i => (i.type === "stock" && i.market === "US") || i.type === "fx")
      .sort((a, b) => (prio.get(b.sym) || 0) - (prio.get(a.sym) || 0)).slice(0, 50).map(i => i.fh);
  },
  syncWs() {
    if (!keys.finnhub) { setFeed("finnhub", "nokey"); return; }
    const want = new Set(this.wsSymbols());
    if (!this.ws || this.ws.readyState > 1) { if (want.size) this.connect(); return; }
    if (this.ws.readyState !== 1) return;
    for (const s of want) if (!this.subscribed.has(s)) { this.ws.send(JSON.stringify({ type: "subscribe", symbol: s })); this.subscribed.add(s); }
    for (const s of [...this.subscribed]) if (!want.has(s)) { this.ws.send(JSON.stringify({ type: "unsubscribe", symbol: s })); this.subscribed.delete(s); }
  },
  connect() {
    clearTimeout(this.timer);
    try { this.ws?.close(); } catch {}
    const key = keys.finnhub;
    if (!key) return;
    setFeed("finnhub", "connecting");
    const ws = new WebSocket("wss://ws.finnhub.io?token=" + encodeURIComponent(key));
    this.ws = ws; this.subscribed.clear();
    ws.onopen = () => { this.backoff = 2000; setFeed("finnhub", "live"); this.syncWs(); };
    ws.onmessage = ev => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.type === "error") { setFeed("finnhub", "error", m.msg || "error"); return; }
      if (m.type !== "trade" || !m.data) return;
      const latest = new Map();
      for (const t of m.data) latest.set(t.s, t);
      for (const t of latest.values()) {
        const sym = fhToSym(t.s);
        if (!sym) continue;
        const vol = m.data.filter(x => x.s === t.s).reduce((a, x) => a + (x.v || 0), 0);
        const prev = quotes.get(sym);
        updateQuote(sym, { last: t.p, ts: t.t, volume: (prev?.volume || 0) + vol, lastSize: t.v }, "Finnhub");
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      setFeed("finnhub", keys.finnhub ? "down" : "nokey", "reconnecting");
      if (keys.finnhub) this.timer = setTimeout(() => this.connect(), this.backoff);
      this.backoff = Math.min(this.backoff * 2, 60000);
    };
    ws.onerror = () => { try { ws.close(); } catch {} };
  },
  async quote(sym) {
    const inst = instrument(sym);
    const d = await getJSON(`https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(inst.fh)}&token=${encodeURIComponent(keys.finnhub)}`)
      .catch(e => { if (e.status === 401) setFeed("finnhub", "error", "key rejected"); if (e.status === 403) markNoData(sym); throw e; });
    if (!d || !d.c) { markNoData(sym); return; }
    const k = inst.pence ? 0.01 : 1;
    updateQuote(sym, { last: d.c * k, open: d.o * k, high: d.h * k, low: d.l * k, prevClose: d.pc * k, ts: d.t * 1000 }, "Finnhub");
    if (feeds.finnhub.state !== "live") setFeed("finnhub", "live");
  },
};
function markNoData(sym) { fhNoData.add(sym); store.set("fh.nodata", [...fhNoData]); twelvePoll.poke(sym); }
const fhToSym = s => {
  if (s.startsWith("OANDA:")) { const [b, q] = s.slice(6).split("_"); return `${b}/${q}`; }
  return instrument(s)?.sym;
};

const marketQuiet = inst => inst.type !== "crypto" && session(inst.market) === "closed";
const fhPoll = makePoller({
  name: "finnhub", minGapMs: 1100,
  fetchOne: sym => finnhub.quote(sym),
  interval(sym, pr) {
    if (!keys.finnhub) return null;
    const inst = instrument(sym);
    if (!inst || inst.type === "crypto" || fhNoData.has(sym)) return null;
    if (inst.type === "fx") return null; // currency pairs come from the WebSocket
    const have = quotes.get(sym);
    if (marketQuiet(inst)) return have ? 30 * 60000 : 0;
    if (inst.market === "US") return have ? (pr >= 3 ? 30000 : 120000) : 0; // WebSocket carries trades; REST refreshes the day's stats
    return pr >= 3 ? 20000 : pr === 2 ? 30000 : 90000;
  },
});

// ---------- Twelve Data ----------
let tdMinute = { t: 0, n: 0 };
function tdBudget(n = 1) {
  const now = Date.now();
  if (now - tdMinute.t > 60000) tdMinute = { t: now, n: 0 };
  if (tdMinute.n + n > 7) return false;
  if (twelvePoll.used() + n > twelvePoll.dailyMax) return false;
  tdMinute.n += n; twelvePoll.spend(n);
  bus.emit("feed", { name: "twelve", ...feeds.twelve });
  return true;
}
function tdParams(inst) {
  const p = new URLSearchParams();
  if (typeof inst.td === "string") p.set("symbol", inst.td);
  else { p.set("symbol", inst.td.symbol); if (inst.td.exchange) p.set("exchange", inst.td.exchange); }
  p.set("apikey", keys.twelve);
  return p;
}
const tdPence = (inst, cur) => (inst.pence && (cur === "GBp" || cur === "GBX" || cur == null) ? 0.01 : 1);
async function twelveQuote(sym) {
  const inst = instrument(sym);
  if (!tdBudget()) throw Object.assign(new Error("budget"), { status: 429 });
  const d = await getJSON("https://api.twelvedata.com/quote?" + tdParams(inst));
  if (d.status === "error") { setFeed("twelve", d.code === 401 ? "error" : "live", d.message?.slice(0, 80) || "error"); return; }
  const k = tdPence(inst, d.currency);
  updateQuote(sym, {
    last: +d.close * k, open: +d.open * k, high: +d.high * k, low: +d.low * k, prevClose: +d.previous_close * k,
    volume: +d.volume || undefined, name: d.name,
    ts: d.last_quote_at ? +d.last_quote_at * 1000 : d.is_market_open ? Date.now() : +d.timestamp * 1000,
  }, "Twelve Data");
  setFeed("twelve", "live");
}
const twelvePoll = makePoller({
  name: "twelve", minGapMs: 8500, dailyMax: 780,
  fetchOne: twelveQuote,
  interval(sym, pr) {
    if (!keys.twelve) return null;
    const inst = instrument(sym);
    if (!inst || inst.type === "crypto") return null;
    const fhCovers = keys.finnhub && !fhNoData.has(sym) && (inst.type === "stock" || feeds.finnhub.state === "live");
    if (fhCovers) return null;
    const have = quotes.get(sym);
    if (marketQuiet(inst)) return have ? 6 * 3600000 : 0;
    return pr >= 3 ? 60000 : pr === 2 ? 120000 : 20 * 60000;
  },
});

// ---------- price history ----------
const histCache = new Map();
const CB_GRAN = { "1m": 60, "5m": 300, "15m": 900, "1h": 3600, "1D": 86400 };
const TD_INT = { "1m": "1min", "5m": "5min", "15m": "15min", "1h": "1h", "1D": "1day" };
export const INTERVAL_MS = { "1m": 60000, "5m": 300000, "15m": 900000, "1h": 3600000, "1D": 86400000 };

/** Bars, oldest first: [{ t, o, h, l, c, v }]. */
export async function history(sym, interval = "5m", { start, end, force } = {}) {
  const inst = instrument(sym);
  if (!inst) return [];
  const key = `${sym}|${interval}|${start || ""}`;
  const c = histCache.get(key);
  const ttl = interval === "1D" ? 3600000 : 60000;
  if (c && !force && Date.now() - c.t < ttl) return c.bars;
  let bars = [];
  if (inst.type === "crypto") {
    const g = CB_GRAN[interval];
    const p = new URLSearchParams({ granularity: g });
    if (start) { p.set("start", new Date(start).toISOString()); p.set("end", new Date(Math.min(end || Date.now(), start + g * 1000 * 299)).toISOString()); }
    const d = await getJSON(`https://api.exchange.coinbase.com/products/${inst.cb}/candles?${p}`);
    bars = d.map(([t, l, h, o, cl, v]) => ({ t: t * 1000, o, h, l, c: cl, v })).sort((a, b) => a.t - b.t);
  } else if (keys.twelve) {
    if (!tdBudget()) throw new Error("Twelve Data limit reached; history will load shortly");
    const p = tdParams(inst);
    p.set("interval", TD_INT[interval]); p.set("timezone", "UTC"); p.set("order", "ASC");
    if (start) { p.set("start_date", new Date(start).toISOString().slice(0, 19).replace("T", " ")); p.set("outputsize", "5000"); }
    else p.set("outputsize", interval === "1D" ? "500" : "600");
    const d = await getJSON("https://api.twelvedata.com/time_series?" + p);
    if (d.status === "error") throw new Error(d.message || "Twelve Data error");
    const k = tdPence(inst, d.meta?.currency);
    bars = (d.values || []).map(v => ({
      t: Date.parse(v.datetime.length <= 10 ? v.datetime + "T00:00:00Z" : v.datetime.replace(" ", "T") + "Z"),
      o: +v.open * k, h: +v.high * k, l: +v.low * k, c: +v.close * k, v: +v.volume || 0,
    })).sort((a, b) => a.t - b.t);
    setFeed("twelve", "live");
  } else {
    throw new Error("Add a Twelve Data key in Settings → Market data to load charts for stocks and currencies");
  }
  histCache.set(key, { t: Date.now(), bars });
  return bars;
}

/** Bars covering [from, to] at the finest resolution the source allows (for filling orders after a gap). */
export async function barsBetween(inst, from, to) {
  const span = to - from;
  let iv;
  if (inst.type === "crypto") iv = span <= 299 * 60000 ? "1m" : span <= 299 * 300000 ? "5m" : span <= 299 * 3600000 ? "1h" : "1D";
  else iv = span <= 10 * 86400000 ? "1m" : span <= 50 * 86400000 ? "5m" : "1h";
  if (inst.type === "crypto" && span > 299 * CB_GRAN[iv] * 1000) {
    const out = [];
    for (let s = from; s < to; s += 299 * CB_GRAN[iv] * 1000) out.push(...await history(inst.sym, iv, { start: s, end: to, force: true }));
    return out;
  }
  return history(inst.sym, iv, { start: from, end: to, force: true });
}

// ---------- symbol search (beyond the built-in list) ----------
export async function searchRemote(q) {
  if (!keys.finnhub || q.length < 1) return [];
  try {
    const d = await getJSON(`https://finnhub.io/api/v1/search?q=${encodeURIComponent(q)}&token=${encodeURIComponent(keys.finnhub)}`);
    return (d.result || []).filter(r => /^[A-Z0-9.\-]+$/.test(r.symbol) && (!r.symbol.includes(".") || /\.(TO|V|L|DE|PA|AS|[A-Z])$/.test(r.symbol)))
      .map(r => instrument(r.symbol, titleCase(r.description))).filter(Boolean).slice(0, 10);
  } catch { return []; }
}
const titleCase = s => (s || "").toLowerCase().replace(/\b([a-z])/g, c => c.toUpperCase()).replace(/\b(Inc|Corp|Ltd|Plc|Etf|Sa|Ag|Nv|Se)\b/gi, w => w.length <= 3 ? w.toUpperCase() : w);

// ---------- exchange rates (to CAD) ----------
let refRates = store.get("refRates", { USD: 1.38, EUR: 1.5, GBP: 1.75, JPY: 0.0092, CHF: 1.6, AUD: 0.9, NZD: 0.82 });
export const RATE_PAIRS = ["USD/CAD", "EUR/CAD", "GBP/CAD"];

function mid(sym) {
  const q = quotes.get(sym);
  if (!q || q.ref) return null;
  return isNum(q.bid) && isNum(q.ask) ? (q.bid + q.ask) / 2 : q.last;
}
/** CAD per one unit of `ccy`. Live currency-pair quotes first, ECB reference rate as a fallback. */
export function rateToCad(ccy) {
  if (ccy === BASE_CCY) return 1;
  let m = mid(`${ccy}/CAD`);
  if (isNum(m)) return m;
  m = mid(`CAD/${ccy}`);
  if (isNum(m) && m) return 1 / m;
  const usd = mid("USD/CAD");
  if (isNum(usd)) {
    const a = mid(`${ccy}/USD`); if (isNum(a)) return a * usd;
    const b = mid(`USD/${ccy}`); if (isNum(b) && b) return usd / b;
  }
  return refRates[ccy] ?? null;
}
export const rateSource = ccy => (ccy === BASE_CCY ? "base" : isNum(mid(`${ccy}/CAD`)) || isNum(mid(`CAD/${ccy}`)) ? "live" : "ECB reference");

async function loadRefRates() {
  setFeed("rates", "connecting");
  for (const url of ["https://api.frankfurter.dev/v1/latest?base=CAD", "https://api.frankfurter.app/latest?from=CAD"]) {
    try {
      const d = await getJSON(url);
      const r = {};
      for (const c of CURRENCIES) if (d.rates?.[c]) r[c] = 1 / d.rates[c];
      if (Object.keys(r).length) {
        refRates = { ...refRates, ...r }; store.set("refRates", refRates);
        setFeed("rates", "live", `ECB ${d.date}`);
        // Give pairs with no live feed a reference quote so balances can be valued (orders won't fill on it).
        for (const sym of wanted(i => i.type === "fx").map(i => i.sym)) seedRef(sym);
        bus.emit("rates");
        return;
      }
    } catch {}
  }
  setFeed("rates", "down", "using saved rates");
}
function seedRef(sym) {
  const inst = instrument(sym);
  const q = quotes.get(sym);
  if (q && !q.ref) return;
  const b = inst.base === BASE_CCY ? 1 : refRates[inst.base], c = inst.quote === BASE_CCY ? 1 : refRates[inst.quote];
  if (!b || !c) return;
  updateQuote(sym, { last: b / c, ref: true, ts: Date.now() }, "ECB reference");
}

// ---------- dividends (Alpha Vantage) ----------
const AV_SUFFIX = { US: "", TSX: ".TRT", LSE: ".LON", XETRA: ".DEX", EPA: ".PAR", AMS: ".AMS" };
const DIV_FRESH = 3 * 86400000, DIV_RETRY = 86400000, AV_DAILY = 24;
let divCache = store.get("divcache", {});
const divWanted = new Set();
const avDayKey = () => "credits.alpha." + new Date().toISOString().slice(0, 10);
export const alphaUsed = () => store.get(avDayKey(), 0);

/** Known dividends for a stock, newest first: [{ ex, pay, amount }] in the stock's currency. */
export const getDividends = sym => divCache[sym]?.events || null;
export const dividendInfo = sym => divCache[sym] || null;
/** Ask for dividend data for these symbols; fetched in the background within the daily limit. */
export function wantDividends(syms) {
  for (const s of syms) {
    const c = divCache[s];
    if (!c || Date.now() - c.t > (c.err ? DIV_RETRY : DIV_FRESH)) divWanted.add(s);
  }
}
const avSymbol = inst => (inst.market === "US" ? inst.root.replace(".", "-") : inst.root + AV_SUFFIX[inst.market]);
async function fetchDividends(sym) {
  const inst = instrument(sym);
  store.set(avDayKey(), alphaUsed() + 1);
  const d = await getJSON(`https://www.alphavantage.co/query?function=DIVIDENDS&symbol=${encodeURIComponent(avSymbol(inst))}&apikey=${encodeURIComponent(keys.alpha)}`);
  if (d.Information || d.Note) {
    // Daily limit reached (or key problem): stop until tomorrow.
    store.set(avDayKey(), AV_DAILY);
    setFeed("alpha", "down", (d.Information || d.Note).slice(0, 90));
    return;
  }
  if (d["Error Message"] || !Array.isArray(d.data)) {
    divCache[sym] = { t: Date.now(), events: [], err: d["Error Message"] ? "not covered" : "no data" };
  } else {
    const k = inst.pence ? 0.01 : 1; // London amounts are in pence, like London prices
    const ok = v => /^\d{4}-\d{2}-\d{2}$/.test(v || "");
    const cutoff = new Date(Date.now() - 400 * 86400000).toISOString().slice(0, 10);
    const events = d.data.map(r => ({ ex: r.ex_dividend_date, pay: ok(r.payment_date) ? r.payment_date : null, amount: parseFloat(r.amount) * k }))
      .filter(e => ok(e.ex) && e.amount > 0 && e.ex >= cutoff).sort((a, b) => (a.ex < b.ex ? 1 : -1));
    divCache[sym] = { t: Date.now(), events };
  }
  store.set("divcache", divCache);
  setFeed("alpha", "live");
  bus.emit("dividends", sym);
}
function startDividends() {
  if (keys.alpha) setFeed("alpha", "idle");
  setInterval(async () => {
    if (!keys.alpha || !divWanted.size || alphaUsed() >= AV_DAILY || !navigator.onLine) return;
    const sym = divWanted.values().next().value;
    divWanted.delete(sym);
    try { await fetchDividends(sym); }
    catch (e) { setFeed("alpha", e.status === 401 ? "error" : "down", e.message); divCache[sym] = { t: Date.now(), events: divCache[sym]?.events || [], err: e.message }; }
  }, 15000);
}

// ---------- start ----------
export function startData() {
  fhPoll.start();
  twelvePoll.start();
  loadRefRates();
  setInterval(loadRefRates, 6 * 3600000);
  startDividends();
  bus.on("keys", () => { finnhub.connect(); fhNoData.clear(); store.set("fh.nodata", []); setFeed("twelve", keys.twelve ? "live" : "nokey"); setFeed("alpha", keys.alpha ? "idle" : "nokey"); });
  if (keys.twelve) setFeed("twelve", "live");
  // Reconnect when the iPad wakes the app.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    if (!coinbase.ws || coinbase.ws.readyState > 1) coinbase.connect();
    if (keys.finnhub && (!finnhub.ws || finnhub.ws.readyState > 1)) finnhub.connect();
  });
}
export const credits = () => ({ twelve: twelvePoll.used(), twelveMax: twelvePoll.dailyMax });
export function pokeQuote(sym) {
  const inst = instrument(sym); if (!inst) return;
  if (inst.type === "fx" && !quotes.get(sym)) seedRef(sym);
  fhPoll.poke(sym); twelvePoll.poke(sym);
}
