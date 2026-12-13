// LedgerTrading — exchanges, trading sessions, holidays and the instrument catalogue.

// ---------- time zone helpers ----------
const dtfCache = new Map();
function dtf(tz) {
  if (!dtfCache.has(tz)) dtfCache.set(tz, new Intl.DateTimeFormat("en-CA", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "short", hourCycle: "h23",
  }));
  return dtfCache.get(tz);
}
const DOW = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Wall-clock parts of `ts` in time zone `tz`. */
export function zoned(ts, tz) {
  const p = {};
  for (const x of dtf(tz).formatToParts(new Date(ts))) p[x.type] = x.value;
  const hour = Number(p.hour) % 24;
  return {
    y: Number(p.year), m: Number(p.month), d: Number(p.day), hour, minute: Number(p.minute), second: Number(p.second),
    ymd: `${p.year}-${p.month}-${p.day}`, mins: hour * 60 + Number(p.minute), dow: DOW[p.weekday],
  };
}
function tzOffset(ts, tz) {
  const z = zoned(ts, tz);
  return Date.UTC(z.y, z.m - 1, z.d, z.hour, z.minute, z.second) - Math.floor(ts / 1000) * 1000;
}
/** UTC timestamp of a wall-clock time (ymd "YYYY-MM-DD", minutes after midnight) in `tz`. */
export function zonedToUtc(ymd, mins, tz) {
  const [y, m, d] = ymd.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d, Math.floor(mins / 60), mins % 60);
  let t = guess - tzOffset(guess, tz);
  t = guess - tzOffset(t, tz);
  return t;
}
export function addDays(ymd, n) {
  const [y, m, d] = ymd.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}
const hm = s => { const [h, m] = s.split(":").map(Number); return h * 60 + m; };

// ---------- exchanges ----------
// Holidays and early closes for 2026–2027. Update yearly.
export const MARKETS = {
  US: {
    id: "US", name: "NYSE / Nasdaq", short: "NYSE", tz: "America/New_York", ccy: "USD",
    open: hm("09:30"), close: hm("16:00"), pre: hm("04:00"), post: hm("20:00"), ext: true, delayed: false,
    holidays: ["2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25", "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25",
      "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18", "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24"],
    early: { "2026-11-27": hm("13:00"), "2026-12-24": hm("13:00"), "2027-11-26": hm("13:00") },
  },
  TSX: {
    id: "TSX", name: "Toronto Stock Exchange", short: "TSX", tz: "America/Toronto", ccy: "CAD",
    open: hm("09:30"), close: hm("16:00"), ext: false, delayed: true,
    holidays: ["2026-01-01", "2026-02-16", "2026-04-03", "2026-05-18", "2026-07-01", "2026-08-03", "2026-09-07", "2026-10-12", "2026-12-25", "2026-12-28",
      "2027-01-01", "2027-02-15", "2027-03-26", "2027-05-24", "2027-07-01", "2027-08-02", "2027-09-06", "2027-10-11", "2027-12-27", "2027-12-28"],
    early: { "2026-12-24": hm("13:00"), "2027-12-24": hm("13:00") },
  },
  LSE: {
    id: "LSE", name: "London Stock Exchange", short: "LSE", tz: "Europe/London", ccy: "GBP",
    open: hm("08:00"), close: hm("16:30"), ext: false, delayed: true,
    holidays: ["2026-01-01", "2026-04-03", "2026-04-06", "2026-05-04", "2026-05-25", "2026-08-31", "2026-12-25", "2026-12-28",
      "2027-01-01", "2027-03-26", "2027-03-29", "2027-05-03", "2027-05-31", "2027-08-30", "2027-12-27", "2027-12-28"],
    early: { "2026-12-24": hm("12:30"), "2026-12-31": hm("12:30"), "2027-12-24": hm("12:30"), "2027-12-31": hm("12:30") },
  },
  XETRA: {
    id: "XETRA", name: "Deutsche Börse Xetra", short: "XETRA", tz: "Europe/Berlin", ccy: "EUR",
    open: hm("09:00"), close: hm("17:30"), ext: false, delayed: true,
    holidays: ["2026-01-01", "2026-04-03", "2026-04-06", "2026-05-01", "2026-12-24", "2026-12-25", "2026-12-31",
      "2027-01-01", "2027-03-26", "2027-03-29", "2027-12-24", "2027-12-31"],
    early: {},
  },
  EPA: {
    id: "EPA", name: "Euronext Paris", short: "PAR", tz: "Europe/Paris", ccy: "EUR",
    open: hm("09:00"), close: hm("17:30"), ext: false, delayed: true,
    holidays: ["2026-01-01", "2026-04-03", "2026-04-06", "2026-05-01", "2026-12-25", "2027-01-01", "2027-03-26", "2027-03-29"],
    early: { "2026-12-24": hm("14:05"), "2026-12-31": hm("14:05"), "2027-12-24": hm("14:05"), "2027-12-31": hm("14:05") },
  },
  AMS: {
    id: "AMS", name: "Euronext Amsterdam", short: "AMS", tz: "Europe/Amsterdam", ccy: "EUR",
    open: hm("09:00"), close: hm("17:30"), ext: false, delayed: true,
    holidays: ["2026-01-01", "2026-04-03", "2026-04-06", "2026-05-01", "2026-12-25", "2027-01-01", "2027-03-26", "2027-03-29"],
    early: { "2026-12-24": hm("14:05"), "2026-12-31": hm("14:05"), "2027-12-24": hm("14:05"), "2027-12-31": hm("14:05") },
  },
  FX: { id: "FX", name: "Foreign exchange (24/5)", short: "FX", tz: "America/New_York", ext: false, delayed: false },
  CRYPTO: { id: "CRYPTO", name: "Crypto (24/7)", short: "CRYPTO", tz: "UTC", ext: false, delayed: false },
};
export const STOCK_MARKETS = ["US", "TSX", "LSE", "XETRA", "EPA", "AMS"];

function isTradingDay(mk, ymd, dow) {
  if (dow === 0 || dow === 6) return false;
  return !mk.holidays.includes(ymd);
}
function closeOf(mk, ymd) { return mk.early?.[ymd] ?? mk.close; }

/** Session state of a market at `ts`: "open" | "pre" | "post" | "closed". */
export function session(marketId, ts = Date.now()) {
  const mk = MARKETS[marketId];
  if (!mk) return "closed";
  if (marketId === "CRYPTO") return "open";
  if (marketId === "FX") {
    // Sunday 17:00 New York to Friday 17:00 New York.
    const z = zoned(ts, mk.tz);
    if (z.dow === 6) return "closed";
    if (z.dow === 0) return z.mins >= hm("17:00") ? "open" : "closed";
    if (z.dow === 5) return z.mins < hm("17:00") ? "open" : "closed";
    if (z.ymd.endsWith("-12-25") || z.ymd.endsWith("-01-01")) return z.mins >= hm("17:00") ? "open" : "closed";
    return "open";
  }
  const z = zoned(ts, mk.tz);
  if (!isTradingDay(mk, z.ymd, z.dow)) return "closed";
  const close = closeOf(mk, z.ymd);
  if (z.mins >= mk.open && z.mins < close) return "open";
  if (mk.ext) {
    if (z.mins >= mk.pre && z.mins < mk.open) return "pre";
    if (z.mins >= close && z.mins < (mk.early?.[z.ymd] ? close : mk.post)) return "post";
  }
  return "closed";
}

/** Can an order with this extended-hours flag execute right now? */
export function canExecute(marketId, ext, ts = Date.now()) {
  const s = session(marketId, ts);
  return s === "open" || (ext && (s === "pre" || s === "post"));
}

/** Timestamp at which a DAY order placed at `ts` expires. */
export function dayOrderExpiry(marketId, ext, ts = Date.now()) {
  const mk = MARKETS[marketId];
  if (marketId === "CRYPTO") {
    const z = zoned(ts, "UTC");
    return zonedToUtc(addDays(z.ymd, 1), 0, "UTC");
  }
  if (marketId === "FX") {
    // Expires at the next 17:00 New York roll.
    let z = zoned(ts, mk.tz), ymd = z.ymd;
    if (z.mins >= hm("17:00")) ymd = addDays(ymd, 1);
    for (let i = 0; i < 7; i++) {
      const t = zonedToUtc(ymd, hm("17:00"), mk.tz);
      const dow = new Date(t).getUTCDay();
      if (dow !== 6 && dow !== 0) return t;
      ymd = addDays(ymd, 1);
    }
    return ts + 86400000;
  }
  // Stock markets: end of the current session, or of the next one if the market is closed.
  const z = zoned(ts, mk.tz);
  let ymd = z.ymd;
  for (let i = 0; i < 14; i++) {
    const dow = zoned(zonedToUtc(ymd, 12 * 60, mk.tz), mk.tz).dow;
    if (isTradingDay(mk, ymd, dow)) {
      const end = ext && mk.ext && !mk.early?.[ymd] ? mk.post : closeOf(mk, ymd);
      const t = zonedToUtc(ymd, end, mk.tz);
      if (t > ts) return t;
    }
    ymd = addDays(ymd, 1);
  }
  return ts + 86400000;
}

/** Next time the market opens (regular session), for display. */
export function nextOpen(marketId, ts = Date.now()) {
  const mk = MARKETS[marketId];
  if (!mk?.holidays) return null;
  let ymd = zoned(ts, mk.tz).ymd;
  for (let i = 0; i < 14; i++) {
    const dow = zoned(zonedToUtc(ymd, 12 * 60, mk.tz), mk.tz).dow;
    if (isTradingDay(mk, ymd, dow)) {
      const t = zonedToUtc(ymd, mk.open, mk.tz);
      if (t > ts) return t;
    }
    ymd = addDays(ymd, 1);
  }
  return null;
}

// ---------- instruments ----------
export const FX_CCYS = ["CAD", "USD", "EUR", "GBP", "JPY", "CHF", "AUD", "NZD"];
export const CRYPTO_BASES = ["BTC", "ETH", "SOL", "XRP", "ADA", "DOGE", "AVAX", "LINK", "LTC", "DOT", "BCH", "XLM", "UNI", "ATOM", "AAVE", "SHIB", "NEAR", "ALGO", "FIL", "ETC", "HBAR", "ICP", "APT", "ARB", "OP", "SUI", "POL"];
const SUFFIX = { TO: "TSX", V: "TSX", L: "LSE", DE: "XETRA", PA: "EPA", AS: "AMS" };
const TD_EXCHANGE = { US: null, TSX: "TSX", LSE: "LSE", XETRA: "XETR", EPA: "Euronext", AMS: "Euronext" };

const NAMES = {
  // US
  AAPL: "Apple Inc.", MSFT: "Microsoft Corp.", NVDA: "NVIDIA Corp.", AMZN: "Amazon.com Inc.", GOOGL: "Alphabet Inc. Cl A", META: "Meta Platforms Inc.",
  TSLA: "Tesla Inc.", "BRK.B": "Berkshire Hathaway Cl B", JPM: "JPMorgan Chase & Co.", V: "Visa Inc.", MA: "Mastercard Inc.", UNH: "UnitedHealth Group",
  XOM: "Exxon Mobil Corp.", JNJ: "Johnson & Johnson", PG: "Procter & Gamble", HD: "Home Depot Inc.", COST: "Costco Wholesale", AVGO: "Broadcom Inc.",
  AMD: "Advanced Micro Devices", NFLX: "Netflix Inc.", KO: "Coca-Cola Co.", PEP: "PepsiCo Inc.", DIS: "Walt Disney Co.", BA: "Boeing Co.", INTC: "Intel Corp.",
  CRM: "Salesforce Inc.", ORCL: "Oracle Corp.", WMT: "Walmart Inc.", PLTR: "Palantir Technologies", UBER: "Uber Technologies", GS: "Goldman Sachs",
  SPY: "SPDR S&P 500 ETF", QQQ: "Invesco QQQ Trust", IWM: "iShares Russell 2000 ETF", DIA: "SPDR Dow Jones ETF", GLD: "SPDR Gold Shares", TLT: "iShares 20+ Yr Treasury ETF",
  // TSX
  "RY.TO": "Royal Bank of Canada", "TD.TO": "Toronto-Dominion Bank", "SHOP.TO": "Shopify Inc.", "ENB.TO": "Enbridge Inc.", "CNR.TO": "Canadian National Railway",
  "CP.TO": "Canadian Pacific Kansas City", "BNS.TO": "Bank of Nova Scotia", "BMO.TO": "Bank of Montreal", "CM.TO": "CIBC", "SU.TO": "Suncor Energy",
  "CNQ.TO": "Canadian Natural Resources", "BCE.TO": "BCE Inc.", "T.TO": "TELUS Corp.", "ATD.TO": "Alimentation Couche-Tard", "MFC.TO": "Manulife Financial",
  "SLF.TO": "Sun Life Financial", "BN.TO": "Brookfield Corp.", "TRI.TO": "Thomson Reuters", "CSU.TO": "Constellation Software", "NTR.TO": "Nutrien Ltd.",
  "ABX.TO": "Barrick Mining", "WCN.TO": "Waste Connections", "L.TO": "Loblaw Companies", "DOL.TO": "Dollarama Inc.", "XIU.TO": "iShares S&P/TSX 60 ETF",
  "XEQT.TO": "iShares Core Equity ETF Portfolio", "VFV.TO": "Vanguard S&P 500 Index ETF", "ZSP.TO": "BMO S&P 500 Index ETF",
  // LSE
  "SHEL.L": "Shell plc", "AZN.L": "AstraZeneca plc", "HSBA.L": "HSBC Holdings", "ULVR.L": "Unilever plc", "BP.L": "BP plc", "GSK.L": "GSK plc",
  "RIO.L": "Rio Tinto plc", "BARC.L": "Barclays plc", "LLOY.L": "Lloyds Banking Group", "VOD.L": "Vodafone Group", "BATS.L": "British American Tobacco",
  "DGE.L": "Diageo plc", "REL.L": "RELX plc", "LSEG.L": "London Stock Exchange Group", "RR.L": "Rolls-Royce Holdings", "BA.L": "BAE Systems", "ISF.L": "iShares Core FTSE 100 ETF",
  // XETRA
  "SAP.DE": "SAP SE", "SIE.DE": "Siemens AG", "ALV.DE": "Allianz SE", "DTE.DE": "Deutsche Telekom", "BAS.DE": "BASF SE", "BAYN.DE": "Bayer AG",
  "BMW.DE": "BMW AG", "MBG.DE": "Mercedes-Benz Group", "VOW3.DE": "Volkswagen AG Pref", "ADS.DE": "adidas AG", "DBK.DE": "Deutsche Bank",
  "IFX.DE": "Infineon Technologies", "MUV2.DE": "Munich Re", "RHM.DE": "Rheinmetall AG",
  // Euronext Paris
  "MC.PA": "LVMH", "OR.PA": "L'Oréal", "TTE.PA": "TotalEnergies", "SAN.PA": "Sanofi", "AIR.PA": "Airbus SE", "BNP.PA": "BNP Paribas",
  "SU.PA": "Schneider Electric", "RMS.PA": "Hermès International", "KER.PA": "Kering", "AI.PA": "Air Liquide", "CS.PA": "AXA SA",
  // Euronext Amsterdam
  "ASML.AS": "ASML Holding", "INGA.AS": "ING Groep", "ADYEN.AS": "Adyen N.V.", "PRX.AS": "Prosus N.V.", "HEIA.AS": "Heineken N.V.",
  "PHIA.AS": "Philips N.V.", "AD.AS": "Ahold Delhaize",
  // crypto
  "BTC-USD": "Bitcoin", "ETH-USD": "Ethereum", "SOL-USD": "Solana", "XRP-USD": "XRP", "ADA-USD": "Cardano", "DOGE-USD": "Dogecoin",
  "AVAX-USD": "Avalanche", "LINK-USD": "Chainlink", "LTC-USD": "Litecoin", "DOT-USD": "Polkadot", "BCH-USD": "Bitcoin Cash", "XLM-USD": "Stellar",
  "UNI-USD": "Uniswap", "ATOM-USD": "Cosmos",
  // FX
  "USD/CAD": "US Dollar / Canadian Dollar", "EUR/USD": "Euro / US Dollar", "GBP/USD": "British Pound / US Dollar", "USD/JPY": "US Dollar / Japanese Yen",
  "EUR/CAD": "Euro / Canadian Dollar", "GBP/CAD": "British Pound / Canadian Dollar", "AUD/USD": "Australian Dollar / US Dollar",
  "USD/CHF": "US Dollar / Swiss Franc", "EUR/GBP": "Euro / British Pound", "NZD/USD": "New Zealand Dollar / US Dollar",
  "CAD/JPY": "Canadian Dollar / Japanese Yen", "AUD/CAD": "Australian Dollar / Canadian Dollar", "CAD/CHF": "Canadian Dollar / Swiss Franc",
};

const cache = new Map();

/**
 * Turn user input ("aapl", "shop.to", "btc-usd", "eurusd", "EUR/USD") into an instrument, or null.
 */
export function instrument(input, name) {
  if (!input) return null;
  let s = String(input).trim().toUpperCase().replace(/\s+/g, "");
  if (cache.has(s)) return cache.get(s);
  let inst = null;

  let m = s.match(/^([A-Z0-9]{2,10})[-/](USD|USDC|EUR|GBP)$/);
  if (m && !(FX_CCYS.includes(m[1]) && FX_CCYS.includes(m[2]))) {
    const quote = m[2] === "USDC" ? "USD" : m[2];
    const sym = `${m[1]}-${m[2]}`;
    inst = { sym, type: "crypto", market: "CRYPTO", ccy: quote, base: m[1], quote, lot: 1e-8, tick: 0.01, cb: sym, td: `${m[1]}/${quote}` };
  } else if ((m = s.match(/^([A-Z]{3})[/]?([A-Z]{3})$/)) && FX_CCYS.includes(m[1]) && FX_CCYS.includes(m[2]) && m[1] !== m[2]) {
    const sym = `${m[1]}/${m[2]}`;
    inst = { sym, type: "fx", market: "FX", ccy: m[2], base: m[1], quote: m[2], lot: 1, tick: m[2] === "JPY" ? 0.001 : 0.00001, pip: m[2] === "JPY" ? 0.01 : 0.0001, fh: `OANDA:${m[1]}_${m[2]}`, td: sym };
  } else if ((m = s.match(/^([A-Z0-9]{2,10})(USD)$/)) && CRYPTO_BASES.includes(m[1])) {
    return instrument(`${m[1]}-USD`, name);
  } else if ((m = s.match(/^([A-Z0-9][A-Z0-9.\-]{0,9}?)(?:\.(TO|V|L|DE|PA|AS))?$/))) {
    const root = m[1], market = m[2] ? SUFFIX[m[2]] : "US";
    const sym = m[2] ? `${root}.${m[2]}` : root;
    const mk = MARKETS[market];
    inst = {
      sym, type: "stock", market, ccy: mk.ccy, lot: 1, tick: 0.01, root,
      fh: sym, td: TD_EXCHANGE[market] ? { symbol: root, exchange: TD_EXCHANGE[market] } : { symbol: root },
      pence: market === "LSE", // LSE prices are quoted in pence (GBX) by most feeds
    };
  }
  if (inst) {
    inst.name = name || NAMES[inst.sym] || inst.name || (inst.type === "fx" ? `${inst.base} / ${inst.quote}` : inst.type === "crypto" ? inst.base : inst.sym);
    inst.delayed = MARKETS[inst.market].delayed;
    cache.set(s, inst);
    cache.set(inst.sym, inst);
  }
  return inst;
}

/** Built-in catalogue used for symbol search and default watchlists. */
export const CATALOGUE = Object.keys(NAMES).map(s => instrument(s)).filter(Boolean);

export function searchCatalogue(q, limit = 12) {
  q = String(q || "").trim().toUpperCase();
  if (!q) return [];
  const scored = [];
  for (const inst of CATALOGUE) {
    const sym = inst.sym, nm = inst.name.toUpperCase();
    let score = -1;
    if (sym === q || sym.replace(/[/\-]/, "") === q) score = 100;
    else if (sym.startsWith(q)) score = 80 - sym.length;
    else if (nm.startsWith(q)) score = 50;
    else if (nm.includes(q)) score = 30;
    else if (sym.includes(q)) score = 20;
    if (score >= 0) scored.push([score, inst]);
  }
  return scored.sort((a, b) => b[0] - a[0]).slice(0, limit).map(x => x[1]);
}

export const DEFAULT_WATCHLISTS = [
  { name: "Core", syms: ["SPY", "QQQ", "AAPL", "MSFT", "NVDA", "AMZN", "RY.TO", "TD.TO", "SHOP.TO", "XIU.TO", "BTC-USD", "ETH-USD", "USD/CAD", "EUR/USD"] },
  { name: "Canada", syms: ["RY.TO", "TD.TO", "BNS.TO", "BMO.TO", "CM.TO", "ENB.TO", "CNR.TO", "CP.TO", "SHOP.TO", "SU.TO", "CNQ.TO", "ATD.TO", "CSU.TO", "XIU.TO", "XEQT.TO"] },
  { name: "Europe", syms: ["SHEL.L", "AZN.L", "HSBA.L", "BP.L", "SAP.DE", "SIE.DE", "ALV.DE", "MC.PA", "TTE.PA", "AIR.PA", "ASML.AS", "INGA.AS"] },
  { name: "FX", syms: ["USD/CAD", "EUR/CAD", "GBP/CAD", "EUR/USD", "GBP/USD", "USD/JPY", "AUD/USD", "USD/CHF", "EUR/GBP", "CAD/JPY"] },
  { name: "Crypto", syms: ["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD", "ADA-USD", "DOGE-USD", "AVAX-USD", "LINK-USD", "LTC-USD", "DOT-USD"] },
];
