// LedgerTrading — shared application context (filled in by app.js).
import { DEFAULT_FEES } from "./engine.js";
import { DEFAULT_WATCHLISTS } from "./markets.js";
import { SOUND_EVENTS } from "./sound.js";

export const DEFAULT_SETTINGS = {
  v: 1,
  theme: "graphite",
  sound: { enabled: true, volume: 0.6, events: Object.fromEntries(Object.keys(SOUND_EVENTS).map(k => [k, k !== "ui"])) },
  confirmOrders: true,
  autoConvert: "auto",      // auto | ask | never
  drip: false,              // reinvest dividends
  defaultQty: { stock: 100, crypto: 0.1, fx: 10000 },
  fees: DEFAULT_FEES,
  watchlists: DEFAULT_WATCHLISTS,
  activeList: 0,
  chart: { interval: "5m", type: "candle" },
  symbol: "AAPL",
};

export function mergeSettings(s) {
  const d = structuredClone(DEFAULT_SETTINGS);
  if (!s) return d;
  return {
    ...d, ...s,
    sound: { ...d.sound, ...(s.sound || {}), events: { ...d.sound.events, ...(s.sound?.events || {}) } },
    defaultQty: { ...d.defaultQty, ...(s.defaultQty || {}) },
    fees: { ...d.fees, ...(s.fees || {}), stock: { ...d.fees.stock, ...(s.fees?.stock || {}) }, whtPct: { ...d.fees.whtPct, ...(s.fees?.whtPct || {}) } },
    chart: { ...d.chart, ...(s.chart || {}) },
    watchlists: s.watchlists?.length ? s.watchlists : d.watchlists,
  };
}

export const app = {
  engine: null,
  settings: structuredClone(DEFAULT_SETTINGS),
  symbol: "AAPL",
  saveSettings: () => {},
  saveAccount: () => {},
  setSymbol: () => {},
  refreshPriorities: () => {},
};
