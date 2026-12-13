// LedgerTrading — account and order engine.
// Pure logic: market data, FX rates and the clock are injected, so it runs the same in the
// browser and in the Node tests.

import { instrument, canExecute, dayOrderExpiry, MARKETS, session, zoned, zonedToUtc } from "./markets.js";
import { uid, round, isNum, BASE_CCY } from "./core.js";

export const DEFAULT_FEES = {
  stock: {
    US: { flat: 9.95, perShare: 0, min: 0 },
    TSX: { flat: 9.95, perShare: 0, min: 0 },
    LSE: { flat: 9.95, perShare: 0, min: 0 },
    XETRA: { flat: 9.95, perShare: 0, min: 0 },
    EPA: { flat: 9.95, perShare: 0, min: 0 },
    AMS: { flat: 9.95, perShare: 0, min: 0 },
  },
  ukStampPct: 0.5,          // UK stamp duty reserve tax on LSE share purchases
  frFttPct: 0.4,            // French financial transaction tax on Paris share purchases
  usSecPerMillion: 0,       // SEC Section 31 fee on US sales, $ per $1M sold (rate is set by the SEC)
  finraTafPerShare: 0.000166, finraTafMax: 8.3, // FINRA trading activity fee on US sales
  cryptoPct: 0.5,           // % of notional per crypto trade
  fxPct: 0.002, fxMin: 2,   // currency pair orders: % of notional, minimum in CAD
  convertPct: 1.5,          // currency conversion (Convert, automatic conversion)
  marginRate: 9.0,          // annual % on negative cash balances
  borrowRate: 0.5,          // annual % on short positions (general collateral)
  borrowOverrides: {},      // per-symbol annual borrow rate, e.g. { GME: 25 }
  // Dividend tax withheld at source for a Canadian resident (before any treaty refund).
  whtPct: { US: 15, TSX: 0, LSE: 0, XETRA: 26.375, EPA: 25, AMS: 15 },
};

export const MARGIN = {
  stockInit: 0.5, stockMaint: 0.3,  // marginable stocks
  lowPrice: 5,                     // below this price a stock is not marginable
  fxLoan: 0.0333,                  // requirement on negative foreign-currency balances
  liquidateAt: 0.8,                // forced liquidation when equity < 80% of maintenance
  graceHours: 24,                  // or when a margin call is unresolved after this long
};

export const ORDER_TYPES = { mkt: "Market", lmt: "Limit", stp: "Stop", stplmt: "Stop Limit", trail: "Trailing Stop" };
const LIVE = new Set(["working", "triggered"]);
const OPEN = new Set(["working", "triggered", "pending"]);
const HOME_TZ = "America/Toronto";

export function newAccount({ cash = 100000, type = "margin", now = Date.now() } = {}) {
  const z = zoned(now, HOME_TZ);
  return {
    v: 1, id: uid("acct-"), created: now, updated: now, rev: 0, base: BASE_CCY,
    startCash: cash, type,
    cash: { [BASE_CCY]: cash },
    pos: {}, orders: [], fills: [],
    ledger: [{ id: uid("l"), ts: now, kind: "deposit", ccy: BASE_CCY, amount: cash, note: "Opening balance" }],
    alerts: [], seq: 1000, divs: [],
    accruedThrough: z.ymd, dayStart: { ymd: z.ymd, equity: cash }, lastSeen: now, marginCall: null,
  };
}

export function createEngine({ getQuote, rateToCad, now = () => Date.now(), fees = () => DEFAULT_FEES, prefs = () => ({ autoConvert: "auto" }), getDividends = () => null }) {
  let S = newAccount({ now: now() });
  const listeners = new Set();
  const emit = (type, data) => { for (const fn of listeners) { try { fn(type, data); } catch (e) { console.error(e); } } };
  const changed = (why) => { S.updated = now(); S.rev++; emit("change", why); };

  const rate = ccy => (ccy === BASE_CCY ? 1 : rateToCad(ccy));
  const markOf = (sym) => {
    const q = getQuote(sym);
    if (q && isNum(q.last) && q.last > 0) return q.last;
    return S.pos[sym]?.avg ?? null;
  };

  // ---------- fees ----------
  function feesFor(inst, side, qty, price) {
    const F = fees();
    const notional = qty * price;
    let commission = 0, reg = 0, tax = 0, ccy = inst.ccy;
    if (inst.type === "stock") {
      const f = F.stock[inst.market] || F.stock.US;
      commission = Math.max(f.min || 0, (f.flat || 0) + (f.perShare || 0) * qty);
      const etf = /\bETF\b/i.test(inst.name || "");
      if (side === "buy" && inst.market === "LSE" && !etf) tax += notional * F.ukStampPct / 100;
      if (side === "buy" && inst.market === "EPA" && !etf) tax += notional * F.frFttPct / 100;
      if (side === "sell" && inst.market === "US") {
        reg += notional * (F.usSecPerMillion || 0) / 1e6;
        reg += Math.min(F.finraTafMax, qty * F.finraTafPerShare);
      }
    } else if (inst.type === "crypto") {
      commission = notional * F.cryptoPct / 100;
    } else if (inst.type === "fx") {
      ccy = BASE_CCY;
      const cad = notional * rate(inst.quote);
      commission = Math.max(F.fxMin, cad * F.fxPct / 100);
    }
    commission = round(commission, 2); reg = round(reg, 2); tax = round(tax, 2);
    return { commission, reg, tax, total: round(commission + reg + tax, 2), ccy };
  }

  // ---------- margin ----------
  function rates(inst, price, short) {
    if (S.type === "cash") return { init: 1, maint: 1 };
    if (inst.type === "crypto") return { init: 1, maint: 1 };
    if (inst.type === "stock") {
      if (price < MARGIN.lowPrice) return { init: 1, maint: 1 };
      return { init: MARGIN.stockInit, maint: MARGIN.stockMaint };
    }
    return { init: MARGIN.fxLoan, maint: MARGIN.fxLoan };
  }

  function metrics() {
    let cashCad = 0, longMv = 0, shortMv = 0, initReq = 0, maintReq = 0, unreal = 0, unrealCad = 0;
    // Currency exposure: foreign-currency loans, plus foreign cash that borrowed money is funding.
    let loans = 0, fxShort = 0, fxLong = 0;
    for (const [c, bal] of Object.entries(S.cash)) {
      const r = rate(c);
      if (!isNum(r)) continue;
      cashCad += bal * r;
      if (bal < 0) loans += -bal * r;
      if (c !== BASE_CCY) { if (bal < 0) fxShort += -bal * r; else fxLong += bal * r; }
    }
    const fxReq = (fxShort + Math.min(fxLong, loans)) * MARGIN.fxLoan;
    if (S.type === "margin") { initReq += fxReq; maintReq += fxReq; }
    for (const p of Object.values(S.pos)) {
      if (!p.qty) continue;
      const inst = instrument(p.sym), m = markOf(p.sym), r = rate(inst.ccy);
      if (!isNum(m) || !isNum(r)) continue;
      const mv = Math.abs(p.qty) * m * r;
      if (p.qty > 0) longMv += mv; else shortMv += mv;
      const rr = rates(inst, m, p.qty < 0);
      initReq += mv * rr.init; maintReq += mv * rr.maint;
      const u = (m - p.avg) * p.qty;
      unreal += u; unrealCad += u * r;
    }
    const equity = cashCad + longMv - shortMv;
    const reserved = reservedReq();
    const excess = equity - initReq - reserved;
    const cashAvail = S.type === "cash" ? cashCad - reservedCashCad() : null;
    const buyingPower = S.type === "cash" ? Math.max(0, cashAvail) : Math.max(0, excess / MARGIN.stockInit);
    const dayPnl = S.dayStart ? equity - S.dayStart.equity : 0;
    const realized = S.fills.reduce((a, f) => a + (f.realizedCad || 0), 0);
    const feesPaid = S.fills.reduce((a, f) => a + (f.feeCad || 0), 0);
    const carry = S.ledger.filter(l => l.kind === "interest" || l.kind === "borrow" || l.kind === "convert-fee")
      .reduce((a, l) => a + l.amount * (rate(l.ccy) || 0), 0);
    const dividendsCad = (S.divs || []).filter(d => d.status === "paid").reduce((a, d) => a + d.net * (rate(d.ccy) || 0), 0);
    return {
      dividendsCad, cashCad, longMv, shortMv, equity, initReq, maintReq, excess, buyingPower, reserved,
      maintExcess: equity - maintReq, unrealizedCad: unrealCad, realizedCad: realized, feesCad: feesPaid, carryCad: carry,
      dayPnl, dayPct: S.dayStart?.equity ? dayPnl / S.dayStart.equity * 100 : 0,
      totalPnl: equity - S.startCash, totalPct: S.startCash ? (equity - S.startCash) / S.startCash * 100 : 0,
      leverage: equity > 0 ? (longMv + shortMv) / equity : 0,
    };
  }

  // Requirement held back for working orders that open or add to a position.
  function openingQty(sym, side, qty) {
    const p = S.pos[sym]?.qty || 0;
    if (side === "buy") return Math.max(0, qty - Math.max(0, -p));
    return Math.max(0, qty - Math.max(0, p));
  }
  function estPrice(o, q) {
    if (o.type === "lmt" || o.type === "stplmt") return o.limit;
    if (o.type === "stp") return o.stop;
    return q ? (o.side === "buy" ? q.ask : q.bid) : null;
  }
  function reservedReq(exceptId) {
    if (S.type === "cash") return 0;
    let r = 0;
    for (const o of S.orders) {
      if (!LIVE.has(o.status) || o.id === exceptId || o.reduceOnly) continue;
      const inst = instrument(o.sym), q = getQuote(o.sym), px = estPrice(o, q) ?? markOf(o.sym);
      if (!isNum(px)) continue;
      const oq = inst.type === "fx" ? o.qty : openingQty(o.sym, o.side, o.qty);
      const fxr = inst.type === "fx" ? rate(inst.quote) : rate(inst.ccy);
      r += oq * px * fxr * rates(inst, px, o.side === "sell").init;
    }
    return r;
  }
  function reservedCash(ccy, exceptId) {
    let r = 0;
    for (const o of S.orders) {
      if (!LIVE.has(o.status) || o.id === exceptId || o.side !== "buy") continue;
      const inst = instrument(o.sym);
      const payCcy = inst.type === "fx" ? inst.quote : inst.ccy;
      if (payCcy !== ccy) continue;
      const px = estPrice(o, getQuote(o.sym)) ?? markOf(o.sym);
      if (isNum(px)) r += o.qty * px + (inst.type === "fx" ? 0 : feesFor(inst, "buy", o.qty, px).total);
    }
    return r;
  }
  function reservedCashCad() {
    let r = 0;
    for (const c of Object.keys(S.cash)) r += reservedCash(c) * (rate(c) || 0);
    return r;
  }
  function reservedSellQty(sym, exceptId) {
    return S.orders.filter(o => LIVE.has(o.status) && o.id !== exceptId && o.sym === sym && o.side === "sell" && !o.reduceOnly)
      .reduce((a, o) => a + o.qty, 0);
  }

  // ---------- validation & estimate ----------
  function normalise(d) {
    const inst = instrument(d.sym);
    const o = {
      sym: inst?.sym, side: d.side === "sell" ? "sell" : "buy", qty: Number(d.qty), type: d.type || "mkt",
      limit: d.limit != null && d.limit !== "" ? Number(d.limit) : null,
      stop: d.stop != null && d.stop !== "" ? Number(d.stop) : null,
      trailAmt: d.trailAmt != null && d.trailAmt !== "" ? Number(d.trailAmt) : null,
      trailPct: !!d.trailPct, tif: d.tif === "gtc" ? "gtc" : "day", ext: !!d.ext,
      tp: d.tp != null && d.tp !== "" ? Number(d.tp) : null, sl: d.sl != null && d.sl !== "" ? Number(d.sl) : null,
      reduceOnly: !!d.reduceOnly, note: d.note || "",
    };
    return { inst, o };
  }

  function estimate(draft) {
    const { inst, o } = normalise(draft);
    const errors = [], warnings = [];
    if (!inst) return { errors: ["Unknown symbol"], warnings };
    const q = getQuote(inst.sym);
    if (!isNum(o.qty) || o.qty <= 0) errors.push("Enter a quantity");
    else if (inst.type !== "crypto" && !Number.isInteger(o.qty)) errors.push(inst.type === "fx" ? "Currency amounts must be whole units" : "Shares must be whole numbers");
    else if (inst.type === "crypto" && o.qty < 1e-8) errors.push("Quantity too small");
    if ((o.type === "lmt" || o.type === "stplmt") && !(o.limit > 0)) errors.push("Enter a limit price");
    if ((o.type === "stp" || o.type === "stplmt") && !(o.stop > 0)) errors.push("Enter a stop price");
    if (o.type === "trail" && !(o.trailAmt > 0)) errors.push("Enter a trailing amount");
    if (o.ext && !(inst.type === "stock" && MARKETS[inst.market].ext)) errors.push("Extended hours are only available on US exchanges");
    if (o.ext && o.type !== "lmt") errors.push("Extended-hours orders must be limit orders");
    if (o.tp != null && o.tp <= 0) errors.push("Take-profit price must be positive");
    if (o.sl != null && o.sl <= 0) errors.push("Stop-loss price must be positive");

    const px = (o.type === "lmt" || o.type === "stplmt") ? o.limit : o.type === "stp" ? o.stop : q ? (o.side === "buy" ? q.ask : q.bid) : null;
    if (!isNum(px)) { if (!errors.length) errors.push("No price yet for " + inst.sym); return { inst, errors, warnings }; }

    if (o.tp != null && o.sl != null) {
      if (o.side === "buy" && !(o.tp > px && o.sl < px)) errors.push("For a buy, take-profit must be above and stop-loss below the entry");
      if (o.side === "sell" && !(o.tp < px && o.sl > px)) errors.push("For a sell, take-profit must be below and stop-loss above the entry");
    }
    if (o.type === "lmt" && q && isNum(q.last)) {
      const off = Math.abs(o.limit - q.last) / q.last;
      if (off > 0.1) warnings.push(`Limit is ${(off * 100).toFixed(1)}% away from the last price`);
    }
    if (o.type === "stp" && q && isNum(q.last)) {
      if (o.side === "buy" && o.stop <= q.last) warnings.push("Buy stop is at or below the last price; it will trigger immediately");
      if (o.side === "sell" && o.stop >= q.last) warnings.push("Sell stop is at or above the last price; it will trigger immediately");
    }

    const fee = feesFor(inst, o.side, o.qty || 0, px);
    const notional = (o.qty || 0) * px;
    const payCcy = inst.type === "fx" ? inst.quote : inst.ccy;
    const notionalCad = notional * rate(payCcy);
    const feeCad = fee.total * rate(fee.ccy);
    let conversion = null;
    const M = metrics();
    const pos = S.pos[inst.sym]?.qty || 0;
    let opening = inst.type === "fx" ? o.qty : openingQty(inst.sym, o.side, o.qty || 0);
    if (o.reduceOnly) opening = 0;
    const action = inst.type === "fx" ? (o.side === "buy" ? "Buy" : "Sell")
      : o.side === "buy" ? (pos < 0 ? (o.qty > -pos ? "Cover + Buy" : "Buy to Cover") : "Buy")
        : (pos > 0 ? (o.qty > pos ? "Sell + Short" : "Sell") : "Sell Short");

    if (S.type === "cash") {
      if (inst.type === "fx") {
        const have = o.side === "buy" ? (S.cash[inst.quote] || 0) - reservedCash(inst.quote) : (S.cash[inst.base] || 0);
        const need = o.side === "buy" ? notional : o.qty;
        const needCcy = o.side === "buy" ? inst.quote : inst.base;
        if (have < need) errors.push(`Not enough ${needCcy}: need ${round(need, 2)}, available ${round(Math.max(0, have), 2)}`);
        if ((S.cash[BASE_CCY] || 0) < feeCad) errors.push("Not enough CAD for the commission");
      } else if (o.side === "sell") {
        const avail = Math.max(0, pos) - reservedSellQty(inst.sym);
        if (o.qty > avail) errors.push(pos > 0 ? `You can sell at most ${avail} (cash accounts can't sell short)` : "Cash accounts can't sell short");
      } else {
        const need = notional + fee.total;
        const have = (S.cash[payCcy] || 0) - reservedCash(payCcy);
        if (have < need) {
          const short = need - Math.max(0, have);
          const mode = draft.autoConvert ?? prefs().autoConvert;
          if (payCcy !== BASE_CCY && mode !== "never") {
            const cadNeed = short * rate(payCcy) * (1 + fees().convertPct / 100);
            const cadHave = (S.cash[BASE_CCY] || 0) - reservedCash(BASE_CCY);
            conversion = { from: BASE_CCY, to: payCcy, amount: short, cad: cadNeed, auto: mode };
            if (cadHave < cadNeed) errors.push(`Insufficient funds: need ${round(cadNeed, 2)} CAD to convert, ${round(Math.max(0, cadHave), 2)} available`);
          } else errors.push(`Insufficient ${payCcy}: need ${round(need, 2)}, available ${round(Math.max(0, have), 2)}`);
        }
      }
    } else {
      if (inst.type === "crypto" && o.side === "sell" && opening > 0) errors.push("Crypto can't be sold short");
      const pxCad = px * rate(payCcy);
      const reqDelta = opening * pxCad * rates(inst, px, o.side === "sell").init;
      if (reqDelta + feeCad > M.excess + 1e-6) errors.push(`Insufficient buying power: requires ${round(reqDelta + feeCad, 2)} CAD, excess ${round(Math.max(0, M.excess), 2)} CAD`);
      if (inst.type !== "fx" && o.side === "buy" && payCcy !== BASE_CCY) {
        const have = (S.cash[payCcy] || 0) - reservedCash(payCcy);
        const mode = draft.autoConvert ?? prefs().autoConvert;
        if (have < notional + fee.total && mode !== "never") {
          const short = notional + fee.total - Math.max(0, have);
          conversion = { from: BASE_CCY, to: payCcy, amount: short, cad: short * rate(payCcy) * (1 + fees().convertPct / 100), auto: mode };
        }
      }
      if (opening > 0 && o.side === "sell" && inst.type === "stock") {
        const br = fees().borrowOverrides?.[inst.sym] ?? fees().borrowRate;
        warnings.push(`Short sale: borrow fee ${br}%/yr, charged daily`);
      }
    }
    const sess = session(inst.market);
    if (!canExecute(inst.market, o.ext)) warnings.push(`${MARKETS[inst.market].short} is ${sess === "closed" ? "closed" : sess + "-market"}: the order will work when the market opens`);
    if (inst.delayed) warnings.push("Prices for this exchange are delayed about 15 minutes");

    const bpAfter = S.type === "cash" ? null
      : Math.max(0, (M.excess - opening * px * rate(payCcy) * rates(inst, px, o.side === "sell").init - feeCad) / MARGIN.stockInit);
    return {
      inst, order: o, price: px, notional, notionalCad, payCcy, fee, feeCad, conversion, action, opening,
      total: o.side === "buy" ? notional + (fee.ccy === payCcy ? fee.total : 0) : notional - (fee.ccy === payCcy ? fee.total : 0),
      bpAfter, errors, warnings,
    };
  }

  // ---------- orders ----------
  function place(draft) {
    const est = estimate(draft);
    if (est.errors?.length) {
      emit("reject", { draft, reason: est.errors[0] });
      return { ok: false, error: est.errors[0], est };
    }
    const t = now(), { inst, order: d } = est;
    const o = {
      id: String(++S.seq), sym: inst.sym, side: d.side, qty: d.qty, type: d.type, limit: d.limit, stop: d.stop,
      trailAmt: d.trailAmt, trailPct: d.trailPct, tif: d.tif, ext: d.ext, reduceOnly: d.reduceOnly,
      status: "working", filled: 0, avgFill: null, created: t, updated: t,
      expires: d.tif === "day" ? dayOrderExpiry(inst.market, d.ext, t) : null,
      autoConvert: draft.autoConvert ?? null, note: d.note, liq: !!draft.liq,
    };
    if (o.type === "trail") { o.hwm = null; o.stop = null; }
    S.orders.push(o);
    if (d.tp != null || d.sl != null) {
      const group = uid("oco-");
      const exit = d.side === "buy" ? "sell" : "buy";
      o.children = [];
      if (d.tp != null) {
        const c = { ...childBase(o, exit, group), id: String(++S.seq), type: "lmt", limit: d.tp, label: "Take profit" };
        S.orders.push(c); o.children.push(c.id);
      }
      if (d.sl != null) {
        const c = { ...childBase(o, exit, group), id: String(++S.seq), type: "stp", stop: d.sl, label: "Stop loss" };
        S.orders.push(c); o.children.push(c.id);
      }
    }
    changed("place");
    process(o.sym);
    emit("placed", o);
    return { ok: true, order: o, est };
  }
  function childBase(parent, side, group) {
    const t = now();
    return {
      sym: parent.sym, side, qty: parent.qty, limit: null, stop: null, trailAmt: null, trailPct: false,
      tif: parent.tif === "day" ? "gtc" : parent.tif, ext: false, reduceOnly: true, status: "pending", filled: 0, avgFill: null,
      created: t, updated: t, expires: null, parent: parent.id, oco: group,
    };
  }

  /** Link two existing working exit orders as one-cancels-the-other. */
  function linkOco(idA, idB) {
    const a = byId(idA), b = byId(idB);
    if (!a || !b || !OPEN.has(a.status) || !OPEN.has(b.status) || a.sym !== b.sym) return false;
    const g = uid("oco-"); a.oco = g; b.oco = g; changed("oco"); return true;
  }

  const byId = id => S.orders.find(o => o.id === String(id));

  function cancel(id, reason = "Cancelled") {
    const o = byId(id);
    if (!o || !OPEN.has(o.status)) return false;
    o.status = "cancelled"; o.updated = now(); o.reason = reason;
    for (const cid of o.children || []) { const c = byId(cid); if (c && c.status === "pending") { c.status = "cancelled"; c.reason = "Parent cancelled"; c.updated = now(); } }
    emit("cancelled", o); changed("cancel");
    return true;
  }
  function cancelAll(sym) {
    let n = 0;
    for (const o of S.orders) if (OPEN.has(o.status) && (!sym || o.sym === sym) && !o.parent) { if (cancel(o.id)) n++; }
    for (const o of S.orders) if (OPEN.has(o.status) && (!sym || o.sym === sym)) { if (cancel(o.id)) n++; }
    return n;
  }
  function modify(id, ch) {
    const o = byId(id);
    if (!o || !OPEN.has(o.status)) return { ok: false, error: "Order is no longer open" };
    const next = { ...o, ...ch };
    if (!(next.qty > 0)) return { ok: false, error: "Invalid quantity" };
    if ((next.type === "lmt" || next.type === "stplmt") && !(next.limit > 0)) return { ok: false, error: "Invalid limit" };
    if ((next.type === "stp" || next.type === "stplmt") && !(next.stop > 0) && o.status !== "triggered") return { ok: false, error: "Invalid stop" };
    Object.assign(o, ch, { updated: now() });
    emit("modified", o); changed("modify");
    process(o.sym);
    return { ok: true, order: o };
  }

  function closePosition(sym, opts = {}) {
    const p = S.pos[sym];
    if (!p || !p.qty) return { ok: false, error: "No position" };
    cancelAll(sym);
    return place({ sym, side: p.qty > 0 ? "sell" : "buy", qty: Math.abs(p.qty), type: "mkt", tif: "day", ...opts });
  }

  // ---------- execution ----------
  function sessionStart(marketId, ext, t) {
    const mk = MARKETS[marketId];
    if (!mk.holidays) return 0;
    const z = zoned(t, mk.tz);
    return zonedToUtc(z.ymd, ext && mk.ext ? mk.pre : mk.open, mk.tz);
  }
  function quoteUsable(inst, q, ext, t) {
    if (!q || q.ref || !isNum(q.bid) || !isNum(q.ask) || !isNum(q.last) || q.bid <= 0 || q.ask <= 0) return false;
    if (q.recv && t - q.recv > 10 * 60000) return false;           // feed went quiet
    if (inst.type === "stock" && q.ts && q.ts < sessionStart(inst.market, ext, t)) return false; // still yesterday's print
    return true;
  }

  function process(sym, t = now()) {
    const q = getQuote(sym);
    for (const o of S.orders) {
      if (o.sym !== sym || !LIVE.has(o.status)) continue;
      evaluate(o, q, t);
    }
    if (q) checkAlerts(sym, q, t);
  }

  function evaluate(o, q, t) {
    const inst = instrument(o.sym);
    if (o.expires && t >= o.expires) return expire(o, t);
    if (!canExecute(inst.market, o.ext, t) || !quoteUsable(inst, q, o.ext, t)) return;
    const buy = o.side === "buy", mktPx = buy ? q.ask : q.bid;
    let px = null;
    switch (o.type) {
      case "mkt": px = mktPx; break;
      case "lmt": if (buy ? q.ask <= o.limit : q.bid >= o.limit) px = mktPx; break;
      case "stp":
        if (o.status !== "triggered" && (buy ? q.last >= o.stop : q.last <= o.stop)) trigger(o, t);
        if (o.status === "triggered") px = mktPx;
        break;
      case "stplmt":
        if (o.status !== "triggered" && (buy ? q.last >= o.stop : q.last <= o.stop)) trigger(o, t);
        if (o.status === "triggered" && (buy ? q.ask <= o.limit : q.bid >= o.limit)) px = mktPx;
        break;
      case "trail": {
        const off = v => (o.trailPct ? v * o.trailAmt / 100 : o.trailAmt);
        if (o.status !== "triggered") {
          if (buy) { o.hwm = o.hwm == null ? q.last : Math.min(o.hwm, q.last); o.stop = o.hwm + off(o.hwm); if (q.last >= o.stop) trigger(o, t); }
          else { o.hwm = o.hwm == null ? q.last : Math.max(o.hwm, q.last); o.stop = o.hwm - off(o.hwm); if (q.last <= o.stop) trigger(o, t); }
        }
        if (o.status === "triggered") px = mktPx;
        break;
      }
    }
    if (px != null) execute(o, px, t);
  }
  function trigger(o, t) { o.status = "triggered"; o.triggeredAt = t; o.updated = t; emit("triggered", o); changed("trigger"); }
  function expire(o, t) {
    o.status = "expired"; o.updated = t; o.reason = "Day order expired";
    for (const cid of o.children || []) { const c = byId(cid); if (c && c.status === "pending") { c.status = "cancelled"; c.reason = "Parent expired"; } }
    emit("expired", o); changed("expire");
  }
  function reject(o, reason, t) { o.status = "rejected"; o.reason = reason; o.updated = t; emit("rejected", o); changed("reject"); }

  function execute(o, px, t, extra = {}) {
    const inst = instrument(o.sym);
    let qty = o.qty;
    if (o.reduceOnly && inst.type !== "fx") {
      const p = S.pos[o.sym]?.qty || 0;
      const closable = o.side === "sell" ? Math.max(0, p) : Math.max(0, -p);
      if (closable <= 0) { o.status = "cancelled"; o.reason = "No position left to close"; o.updated = t; cancelSiblings(o, t); emit("cancelled", o); changed("cancel"); return; }
      qty = Math.min(qty, closable);
    }
    // Re-check buying power at execution for the part that opens a position.
    if (!o.liq) {
      const err = executionCheck(inst, o, qty, px);
      if (err) return reject(o, err, t);
    }
    const fill = applyFill(inst, o, qty, px, t, extra);
    o.filled = qty; o.avgFill = px; o.status = "filled"; o.updated = t; o.fillId = fill.id;
    emit("fill", { order: o, fill });
    cancelSiblings(o, t);
    for (const cid of o.children || []) {
      const c = byId(cid);
      if (c && c.status === "pending") { c.status = "working"; c.qty = qty; c.updated = t; c.created = t; }
    }
    changed("fill");
    if (o.children?.length) for (const cid of o.children) { const c = byId(cid); if (c?.status === "working" && !extra.catchup) evaluate(c, getQuote(c.sym), t); }
  }
  function cancelSiblings(o, t) {
    if (!o.oco) return;
    for (const s of S.orders) if (s !== o && s.oco === o.oco && OPEN.has(s.status)) { s.status = "cancelled"; s.reason = "OCO: other side filled"; s.updated = t; emit("cancelled", s); }
  }
  function executionCheck(inst, o, qty, px) {
    const payCcy = inst.type === "fx" ? inst.quote : inst.ccy;
    const fee = feesFor(inst, o.side, qty, px);
    if (S.type === "cash") {
      if (inst.type === "fx") {
        const need = o.side === "buy" ? qty * px : qty, c = o.side === "buy" ? inst.quote : inst.base;
        if ((S.cash[c] || 0) + 1e-9 < need) return `Insufficient ${c} at execution`;
        return null;
      }
      if (o.side === "sell") return (S.pos[o.sym]?.qty || 0) + 1e-12 < qty ? "Position too small at execution" : null;
      const need = qty * px + fee.total, have = S.cash[payCcy] || 0;
      if (have + 1e-9 >= need) return null;
      const mode = o.autoConvert ?? prefs().autoConvert;
      if (payCcy === BASE_CCY || mode === "never") return `Insufficient ${payCcy} at execution`;
      const cadNeed = (need - Math.max(0, have)) * rate(payCcy) * (1 + fees().convertPct / 100);
      return (S.cash[BASE_CCY] || 0) + 1e-9 < cadNeed ? "Insufficient funds at execution" : null;
    }
    const opening = inst.type === "fx" ? qty : openingQty(o.sym, o.side, qty);
    if (inst.type === "crypto" && o.side === "sell" && opening > 0) return "Crypto can't be sold short";
    if (!opening) return null;
    const M = metrics();
    const excess = M.equity - M.initReq - reservedReq(o.id);
    const req = opening * px * rate(payCcy) * rates(inst, px, o.side === "sell").init + fee.total * rate(fee.ccy);
    return req > excess + 1e-6 ? "Insufficient buying power at execution" : null;
  }

  function addCash(ccy, amt) { S.cash[ccy] = round((S.cash[ccy] || 0) + amt, 8); if (Math.abs(S.cash[ccy]) < 1e-9 && ccy !== BASE_CCY) delete S.cash[ccy]; }

  function convertInternal(amountTo, from, to, t, note) {
    // Buy `amountTo` of `to`, paying `from`, including the conversion fee.
    const mid = rate(to) / rate(from);
    const fee = fees().convertPct / 100;
    const cost = amountTo * mid * (1 + fee);
    addCash(from, -cost); addCash(to, amountTo);
    const feeAmt = amountTo * mid * fee;
    S.ledger.push({ id: uid("l"), ts: t, kind: "convert", ccy: to, amount: amountTo, note: `${note}: ${round(cost, 2)} ${from} → ${round(amountTo, 2)} ${to} @ ${round(mid, 6)}` });
    S.ledger.push({ id: uid("l"), ts: t, kind: "convert-fee", ccy: from, amount: -round(feeAmt, 2), note: `Conversion fee ${fees().convertPct}%` });
    return { cost, mid, fee: feeAmt };
  }

  function applyFill(inst, o, qty, px, t, extra) {
    const fee = feesFor(inst, o.side, qty, px);
    const sign = o.side === "buy" ? 1 : -1;
    let realized = 0;
    const payCcy = inst.type === "fx" ? inst.quote : inst.ccy;
    if (inst.type === "fx") {
      addCash(inst.base, sign * qty);
      addCash(inst.quote, -sign * qty * px);
      addCash(fee.ccy, -fee.total);
    } else {
      if (o.side === "buy" && payCcy !== BASE_CCY) {
        const need = qty * px + fee.total, have = S.cash[payCcy] || 0;
        const mode = o.autoConvert ?? prefs().autoConvert;
        if (have < need && mode !== "never") convertInternal(need - Math.max(0, have), BASE_CCY, payCcy, t, `Auto-conversion for #${o.id}`);
      }
      const p = S.pos[o.sym] || (S.pos[o.sym] = { sym: o.sym, qty: 0, avg: 0, realized: 0, opened: t });
      const prev = p.qty;
      if (prev === 0 || Math.sign(prev) === sign) {
        p.avg = (Math.abs(prev) * p.avg + qty * px) / (Math.abs(prev) + qty);
        p.qty = round(prev + sign * qty, 8);
        if (prev === 0) p.opened = t;
      } else {
        const closing = Math.min(qty, Math.abs(prev));
        realized = (px - p.avg) * closing * Math.sign(prev);
        p.realized += realized;
        const rest = qty - closing;
        p.qty = round(prev + sign * closing, 8);
        if (rest > 0) { p.qty = round(sign * rest, 8); p.avg = px; p.opened = t; }
      }
      if (Math.abs(p.qty) < 1e-10) { delete S.pos[o.sym]; }
      addCash(payCcy, -sign * qty * px - fee.total);
    }
    const r = rate(payCcy);
    const fill = {
      id: uid("f"), oid: o.id, sym: o.sym, side: o.side, qty, price: px, ccy: payCcy, ts: t,
      commission: fee.commission, reg: fee.reg, tax: fee.tax, feeCcy: fee.ccy, fee: fee.total, feeCad: round(fee.total * rate(fee.ccy), 2),
      rate: r, valueCad: round(qty * px * r, 2), realized: round(realized, 2), realizedCad: round(realized * r, 2),
      type: o.type, catchup: !!extra.catchup, liq: !!o.liq,
    };
    S.fills.push(fill);
    if (fee.total) S.ledger.push({ id: uid("l"), ts: t, kind: "commission", ccy: fee.ccy, amount: -fee.total, note: `#${o.id} ${o.side.toUpperCase()} ${qty} ${o.sym}` + (fee.tax ? ` (incl. tax ${fee.tax})` : "") + (fee.reg ? ` (incl. reg. fees ${fee.reg})` : "") });
    return fill;
  }

  // ---------- manual conversion ----------
  function convert(amount, from, to, { by = "from" } = {}) {
    amount = Number(amount);
    if (!(amount > 0) || from === to) return { ok: false, error: "Enter an amount and two different currencies" };
    if (!isNum(rate(from)) || !isNum(rate(to))) return { ok: false, error: "No exchange rate yet" };
    const mid = rate(from) / rate(to);
    const fee = fees().convertPct / 100;
    const receive = by === "from" ? amount * mid * (1 - fee) : amount;
    const pay = by === "from" ? amount : amount / mid / (1 - fee);
    const have = (S.cash[from] || 0) - reservedCash(from);
    if (have + 1e-9 < pay) return { ok: false, error: `Not enough ${from} available (${round(Math.max(0, have), 2)}). To borrow a currency, trade the currency pair instead.` };
    const t = now();
    addCash(from, -pay); addCash(to, receive);
    const feeAmt = pay * fee;
    S.ledger.push({ id: uid("l"), ts: t, kind: "convert", ccy: to, amount: round(receive, 2), note: `Converted ${round(pay, 2)} ${from} → ${round(receive, 2)} ${to} @ ${round(mid, 6)}` });
    S.ledger.push({ id: uid("l"), ts: t, kind: "convert-fee", ccy: from, amount: -round(feeAmt, 2), note: `Conversion fee ${fees().convertPct}% (included above)` });
    emit("converted", { from, to, pay, receive, mid, fee: feeAmt });
    changed("convert");
    return { ok: true, pay, receive, mid, fee: feeAmt };
  }
  function convertQuote(amount, from, to) {
    const mid = rate(from) / rate(to), fee = fees().convertPct / 100;
    return { mid, receive: amount * mid * (1 - fee), fee: amount * fee };
  }

  // ---------- alerts ----------
  function addAlert(sym, op, price) {
    const a = { id: uid("a"), sym: instrument(sym)?.sym || sym, op, price: Number(price), active: true, created: now() };
    S.alerts.push(a); changed("alert"); return a;
  }
  function removeAlert(id) { S.alerts = S.alerts.filter(a => a.id !== id); changed("alert"); }
  function checkAlerts(sym, q, t) {
    for (const a of S.alerts) {
      if (!a.active || a.sym !== sym || !isNum(q.last)) continue;
      if ((a.op === ">" && q.last >= a.price) || (a.op === "<" && q.last <= a.price)) {
        a.active = false; a.triggered = t; a.hit = q.last; emit("alert", a); changed("alert");
      }
    }
  }

  // ---------- periodic work ----------
  function tick(t = now()) {
    for (const o of S.orders) if (OPEN.has(o.status) && o.expires && t >= o.expires && o.status !== "pending") expire(o, t);
    const syms = new Set(S.orders.filter(o => LIVE.has(o.status)).map(o => o.sym));
    for (const s of syms) process(s, t);
    accrue(t);
    if (t - lastDivCheck > 30000) { lastDivCheck = t; dividends(t); }
    rollDay(t);
    marginCheck(t);
    S.lastSeen = t;
  }
  function rollDay(t) {
    const ymd = zoned(t, HOME_TZ).ymd;
    if (S.dayStart?.ymd !== ymd) { const M = metrics(); S.dayStart = { ymd, equity: M.equity }; changed("day"); }
  }
  function accrue(t) {
    const today = zoned(t, HOME_TZ).ymd;
    let n = 0;
    while (S.accruedThrough < today && n < 400) {
      const [y, m, d] = S.accruedThrough.split("-").map(Number);
      const day = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
      const F = fees();
      for (const [c, bal] of Object.entries(S.cash)) {
        if (bal >= 0) continue;
        const amt = round(bal * F.marginRate / 100 / 365, 2);
        if (amt) { addCash(c, amt); S.ledger.push({ id: uid("l"), ts: t, kind: "interest", ccy: c, amount: amt, note: `Margin interest ${F.marginRate}% on ${round(bal, 2)} ${c} for ${day}` }); }
      }
      for (const p of Object.values(S.pos)) {
        if (p.qty >= 0) continue;
        const inst = instrument(p.sym), mk = markOf(p.sym);
        if (!isNum(mk)) continue;
        const br = F.borrowOverrides?.[p.sym] ?? F.borrowRate;
        const amt = -round(-p.qty * mk * br / 100 / 365, 2);
        if (amt) { addCash(inst.ccy, amt); S.ledger.push({ id: uid("l"), ts: t, kind: "borrow", ccy: inst.ccy, amount: amt, note: `Borrow fee ${br}% on ${-p.qty} ${p.sym} for ${day}` }); }
      }
      S.accruedThrough = day; n++;
    }
    if (n) changed("accrue");
  }
  function marginCheck(t) {
    if (S.type !== "margin") return;
    const M = metrics();
    const hasRisk = M.maintReq > 0;
    if (hasRisk && M.equity < M.maintReq) {
      if (!S.marginCall) { S.marginCall = { since: t, deficit: M.maintReq - M.equity }; emit("margin-call", S.marginCall); changed("margin"); }
      else S.marginCall.deficit = M.maintReq - M.equity;
      const overdue = t - S.marginCall.since > MARGIN.graceHours * 3600000;
      if (M.equity < M.maintReq * MARGIN.liquidateAt || overdue) liquidateOne(t);
    } else if (S.marginCall) {
      S.marginCall = null; emit("margin-ok", null); changed("margin");
    }
  }
  function liquidateOne(t) {
    if (S.orders.some(o => o.liq && LIVE.has(o.status))) return;
    const candidates = Object.values(S.pos).map(p => {
      const inst = instrument(p.sym), m = markOf(p.sym);
      return { p, inst, mv: Math.abs(p.qty) * (m || 0) * (rate(inst.ccy) || 0) };
    }).filter(c => canExecute(c.inst.market, false, t) && quoteUsable(c.inst, getQuote(c.p.sym), false, t)).sort((a, b) => b.mv - a.mv);
    const c = candidates[0];
    if (!c) return;
    emit("liquidation", { sym: c.p.sym, qty: c.p.qty });
    S.orders.filter(o => o.sym === c.p.sym && OPEN.has(o.status)).forEach(o => { o.status = "cancelled"; o.reason = "Margin liquidation"; });
    place({ sym: c.p.sym, side: c.p.qty > 0 ? "sell" : "buy", qty: Math.abs(c.p.qty), type: "mkt", tif: "day", liq: true, note: "Forced liquidation (margin call)" });
  }

  // ---------- catch-up after the app was closed ----------
  /**
   * Replays price bars since the app was last open so orders that would have triggered get filled
   * at the price they would have got. `getBars(inst, from, to)` resolves to ascending bars
   * [{ t, o, h, l, c }] (t = bar start, ms).
   */
  async function catchUp(getBars, t = now()) {
    const from0 = S.lastSeen;
    if (!from0 || t - from0 < 90000) return 0;
    let fills = 0;
    const queue = S.orders.filter(o => LIVE.has(o.status));
    const barsCache = new Map();
    const bars = async (inst, from) => {
      const k = inst.sym;
      if (!barsCache.has(k)) {
        try { barsCache.set(k, await getBars(inst, Math.min(from, from0), t)); } catch { barsCache.set(k, []); }
      }
      return barsCache.get(k) || [];
    };
    while (queue.length) {
      const o = queue.shift();
      if (!LIVE.has(o.status)) continue;
      const inst = instrument(o.sym);
      const start = Math.max(o.created, from0);
      for (const b of await bars(inst, start)) {
        if (b.t + 1 < start - 60000) continue;
        if (o.expires && b.t >= o.expires) { expire(o, o.expires); break; }
        if (!canExecute(inst.market, o.ext, b.t)) continue;
        const px = barFill(o, b);
        if (px != null) {
          const before = S.orders.length;
          execute(o, px, b.t, { catchup: true });
          if (o.status === "filled") {
            fills++;
            for (const cid of o.children || []) { const c = byId(cid); if (c && c.status === "working") { c.created = b.t + 1; queue.push(c); } }
          }
          void before;
          break;
        }
      }
      if (LIVE.has(o.status) && o.expires && t >= o.expires) expire(o, o.expires);
    }
    S.lastSeen = t;
    if (fills) changed("catchup");
    return fills;
  }
  function barFill(o, b) {
    const buy = o.side === "buy";
    const off = v => (o.trailPct ? v * o.trailAmt / 100 : o.trailAmt);
    switch (o.type) {
      case "mkt": return b.o;
      case "lmt":
        if (buy) return b.o <= o.limit ? b.o : b.l <= o.limit ? o.limit : null;
        return b.o >= o.limit ? b.o : b.h >= o.limit ? o.limit : null;
      case "stp":
        if (buy) return b.o >= o.stop ? b.o : b.h >= o.stop ? o.stop : null;
        return b.o <= o.stop ? b.o : b.l <= o.stop ? o.stop : null;
      case "stplmt": {
        if (o.status !== "triggered") {
          const hit = buy ? (b.o >= o.stop ? b.o : b.h >= o.stop ? o.stop : null) : (b.o <= o.stop ? b.o : b.l <= o.stop ? o.stop : null);
          if (hit == null) return null;
          o.status = "triggered"; o.triggeredAt = b.t;
          if (buy ? hit <= o.limit : hit >= o.limit) return hit;
          return null;
        }
        if (buy) return b.o <= o.limit ? b.o : b.l <= o.limit ? o.limit : null;
        return b.o >= o.limit ? b.o : b.h >= o.limit ? o.limit : null;
      }
      case "trail": {
        if (o.hwm == null) o.hwm = b.o;
        if (buy) {
          o.hwm = Math.min(o.hwm, b.o); o.stop = o.hwm + off(o.hwm);
          if (b.o >= o.stop) return b.o;
          if (b.h >= o.stop) return o.stop;
          o.hwm = Math.min(o.hwm, b.l); o.stop = o.hwm + off(o.hwm);
        } else {
          o.hwm = Math.max(o.hwm, b.o); o.stop = o.hwm - off(o.hwm);
          if (b.o <= o.stop) return b.o;
          if (b.l <= o.stop) return o.stop;
          o.hwm = Math.max(o.hwm, b.h); o.stop = o.hwm - off(o.hwm);
        }
        return null;
      }
    }
    return null;
  }

  // ---------- dividends ----------
  // You get a dividend if you held the stock at the start of the ex-dividend date (that is, you
  // owned it at the previous close). Long positions are paid on the payment date, minus foreign
  // withholding tax; short positions are charged the full dividend. Optional reinvestment buys
  // whole shares with the net payment, commission-free, at the ask.
  let lastDivCheck = 0;
  function qtyAt(sym, t) {
    let q = 0;
    for (const f of S.fills) if (f.sym === sym && f.ts < t) q += f.side === "buy" ? f.qty : -f.qty;
    return round(q, 8);
  }
  function dividendSymbols() {
    const set = new Set(Object.keys(S.pos));
    for (const f of S.fills) set.add(f.sym);
    return [...set].filter(s => instrument(s)?.type === "stock");
  }
  function dividends(t = now()) {
    S.divs ||= [];
    const F = fees();
    let did = false;
    for (const sym of dividendSymbols()) {
      const events = getDividends(sym);
      if (!events?.length) continue;
      const inst = instrument(sym), mk = MARKETS[inst.market];
      const today = zoned(t, mk.tz).ymd;
      for (const ev of events) {
        if (!ev.ex || !(ev.amount > 0) || ev.ex > today) continue;
        const cutoff = zonedToUtc(ev.ex, 0, mk.tz);
        if (cutoff <= S.created) continue;
        const key = `${sym}|${ev.ex}`;
        if (S.divs.some(d => d.key === key)) continue;
        const qty = qtyAt(sym, cutoff);
        if (!qty) continue;
        const short = qty < 0;
        const gross = round(Math.abs(qty) * ev.amount, 2);
        const whtPct = short ? 0 : (F.whtPct?.[inst.market] ?? 0);
        const wht = round(gross * whtPct / 100, 2);
        const d = {
          id: uid("d"), key, sym, ex: ev.ex, pay: ev.pay && ev.pay >= ev.ex ? ev.pay : ev.ex, perShare: ev.amount, qty, ccy: inst.ccy,
          gross, whtPct, wht, net: round(short ? -gross : gross - wht, 2), short, status: "pending", recorded: t,
        };
        S.divs.push(d); did = true;
        if (d.pay > today) emit("dividend", { div: d, stage: "pending" });
      }
    }
    for (const d of S.divs) {
      if (d.status !== "pending") continue;
      const inst = instrument(d.sym), mk = MARKETS[inst.market];
      if (d.pay > zoned(t, mk.tz).ymd) continue;
      payDividend(d, t); did = true;
    }
    if (did) changed("dividend");
  }
  function payDividend(d, t) {
    d.status = "paid"; d.paid = t;
    if (d.short) {
      addCash(d.ccy, -d.gross);
      S.ledger.push({ id: uid("l"), ts: t, kind: "dividend-short", ccy: d.ccy, amount: -d.gross, note: `${d.sym} dividend owed on short ${Math.abs(d.qty)} × ${d.perShare} (ex ${d.ex})` });
    } else {
      addCash(d.ccy, d.gross);
      S.ledger.push({ id: uid("l"), ts: t, kind: "dividend", ccy: d.ccy, amount: d.gross, note: `${d.sym} dividend ${d.qty} × ${d.perShare} (ex ${d.ex})` });
      if (d.wht) {
        addCash(d.ccy, -d.wht);
        S.ledger.push({ id: uid("l"), ts: t, kind: "withholding", ccy: d.ccy, amount: -d.wht, note: `${d.sym} withholding tax ${d.whtPct}%` });
      }
      if (prefs().drip) reinvest(d, t);
    }
    emit("dividend", { div: d, stage: "paid" });
  }
  function reinvest(d, t) {
    const q = getQuote(d.sym);
    const px = q && isNum(q.ask) && q.ask > 0 ? q.ask : q?.last;
    if (!isNum(px) || px <= 0) { d.drip = "no price"; return; }
    const shares = Math.floor(d.net / px);
    if (shares < 1) { d.drip = "under one share"; return; }
    const p = S.pos[d.sym] || (S.pos[d.sym] = { sym: d.sym, qty: 0, avg: 0, realized: 0, opened: t });
    p.avg = (p.qty * p.avg + shares * px) / (p.qty + shares);
    p.qty = round(p.qty + shares, 8);
    addCash(d.ccy, -shares * px);
    const r = rate(d.ccy);
    S.fills.push({
      id: uid("f"), oid: "DRIP", sym: d.sym, side: "buy", qty: shares, price: px, ccy: d.ccy, ts: t + 1,
      commission: 0, reg: 0, tax: 0, feeCcy: d.ccy, fee: 0, feeCad: 0, rate: r, valueCad: round(shares * px * r, 2),
      realized: 0, realizedCad: 0, type: "drip", catchup: false, liq: false,
    });
    d.drip = shares;
  }

  return {
    get state() { return S; },
    dividends, qtyAt,
    load(state) { S = state; emit("change", "load"); },
    reset(opts) { S = newAccount({ ...opts, now: now() }); changed("reset"); },
    on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    metrics, estimate, place, cancel, cancelAll, modify, closePosition, linkOco,
    convert, convertQuote, feesFor, addAlert, removeAlert, process, tick, catchUp,
    order: byId, openOrders: () => S.orders.filter(o => OPEN.has(o.status)),
  };
}
