// LedgerTrading — core utilities shared by every module.

export const VERSION = "1.0.0";
export const BASE_CCY = "CAD";

// ---------- DOM ----------
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// ---------- events ----------
const handlers = new Map();
export const bus = {
  on(evt, fn) { if (!handlers.has(evt)) handlers.set(evt, new Set()); handlers.get(evt).add(fn); return () => handlers.get(evt).delete(fn); },
  emit(evt, data) { const s = handlers.get(evt); if (s) for (const fn of [...s]) { try { fn(data); } catch (e) { console.error(`[bus:${evt}]`, e); } } },
};

// ---------- local storage (device-only copy) ----------
const PREFIX = "lt.";
export const store = {
  get(key, def = null) {
    try { const v = localStorage.getItem(PREFIX + key); return v == null ? def : JSON.parse(v); } catch { return def; }
  },
  set(key, val) { try { localStorage.setItem(PREFIX + key, JSON.stringify(val)); } catch (e) { console.warn("storage full?", e); } },
  del(key) { try { localStorage.removeItem(PREFIX + key); } catch {} },
};

// ---------- misc ----------
export const uid = (p = "") => p + Date.now().toString(36).slice(-6) + Math.random().toString(36).slice(2, 6);
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const round = (v, d = 2) => { const f = 10 ** d; return Math.round((v + Number.EPSILON) * f) / f; };
export const isNum = v => typeof v === "number" && isFinite(v);
export function debounce(fn, ms) { let t; const d = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; d.flush = (...a) => { clearTimeout(t); fn(...a); }; return d; }
export function throttle(fn, ms) { let last = 0, t; return (...a) => { const now = Date.now(); const rem = ms - (now - last); if (rem <= 0) { last = now; fn(...a); } else { clearTimeout(t); t = setTimeout(() => { last = Date.now(); fn(...a); }, rem); } }; }
export const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- formatting ----------
export const CCY_SIGN = { CAD: "C$", USD: "US$", GBP: "£", EUR: "€", JPY: "¥", CHF: "CHF ", AUD: "A$", NZD: "NZ$" };
export const CURRENCIES = ["CAD", "USD", "EUR", "GBP", "JPY", "CHF", "AUD", "NZD"];

const nfCache = new Map();
function nf(min, max) {
  const k = min + ":" + max;
  if (!nfCache.has(k)) nfCache.set(k, new Intl.NumberFormat("en-CA", { minimumFractionDigits: min, maximumFractionDigits: max }));
  return nfCache.get(k);
}
export const fmt = {
  num(v, d = 2, dmax = d) { return isNum(v) ? nf(d, dmax).format(v) : "—"; },
  signed(v, d = 2) { return isNum(v) ? (v > 0 ? "+" : v < 0 ? "−" : "") + nf(d, d).format(Math.abs(v)) : "—"; },
  pct(v, d = 2) { return isNum(v) ? (v > 0 ? "+" : v < 0 ? "−" : "") + nf(d, d).format(Math.abs(v)) + "%" : "—"; },
  money(v, ccy = BASE_CCY, d = 2) { return isNum(v) ? (v < 0 ? "−" : "") + (CCY_SIGN[ccy] ?? ccy + " ") + nf(d, d).format(Math.abs(v)) : "—"; },
  ccy(v, ccy, d = 2) { return isNum(v) ? nf(d, d).format(v) + " " + ccy : "—"; },
  qty(v) {
    if (!isNum(v)) return "—";
    const a = Math.abs(v);
    if (Number.isInteger(v)) return nf(0, 0).format(v);
    return nf(0, a < 1 ? 8 : 4).format(v);
  },
  price(v, dec) { return isNum(v) ? nf(dec, dec).format(v) : "—"; },
  compact(v) {
    if (!isNum(v)) return "—";
    const a = Math.abs(v);
    if (a >= 1e9) return (v / 1e9).toFixed(2) + "B";
    if (a >= 1e6) return (v / 1e6).toFixed(2) + "M";
    if (a >= 1e3) return (v / 1e3).toFixed(1) + "K";
    return nf(0, 2).format(v);
  },
  time(ts, tz) {
    return new Date(ts).toLocaleTimeString("en-CA", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false, timeZone: tz });
  },
  dateTime(ts) {
    const d = new Date(ts);
    return d.toLocaleDateString("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }) + " " +
      d.toLocaleTimeString("en-CA", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  },
};

// Decimal places to show for a price.
export function priceDecimals(price, inst) {
  if (inst?.type === "fx") return inst.quote === "JPY" ? 3 : 5;
  if (!isNum(price)) return 2;
  const a = Math.abs(price);
  if (inst?.type === "crypto") return a >= 1000 ? 2 : a >= 1 ? 4 : a >= 0.01 ? 6 : 8;
  return a < 1 ? 4 : 2;
}
