// LedgerTrading — start-up and wiring.
import { $, bus, store, debounce, throttle, fmt, esc, VERSION, BASE_CCY } from "./core.js";
import { instrument, CATALOGUE } from "./markets.js";
import { createEngine, newAccount } from "./engine.js";
import { startData, getQuote, rateToCad, setPriorities, history, barsBetween, RATE_PAIRS, pokeQuote, updateQuote, getDividends, wantDividends } from "./data.js";
import { github } from "./github.js";
import { applyTheme } from "./themes.js";
import { configureSound, unlockAudio, play } from "./sound.js";
import { app, mergeSettings } from "./ctx.js";
import { toast } from "./kit.js";
import { mountTicket, setTicketSymbol, renderQuote, update as updateTicket, syncTicket } from "./ticket.js";
import { mountUI, renderTop, renderPills, renderStatus, renderWatch, watchQuote, renderBlotter, renderTabs, loadChart, chartLive, chartLines, renderChartHead, chartTheme, fillsCsv, dividendsCsv } from "./ui.js";
import { mountCommand } from "./command.js";
import { openOnboarding, resolveConflict } from "./dialogs.js";

// ---------- settings ----------
app.settings = mergeSettings(store.get("settings"));
const pushSoon = debounce(() => pushGithub(), 4000);
app.saveSettings = () => { store.set("settings", app.settings); configureSound(app.settings.sound); pushSoon(); };
app.applyTheme = () => { applyTheme(app.settings.theme); chartTheme(); chartLines(); };
applyTheme(app.settings.theme);
configureSound(app.settings.sound);
unlockAudio();

// ---------- engine ----------
const engine = createEngine({
  getQuote, rateToCad,
  fees: () => app.settings.fees,
  prefs: () => ({ autoConvert: app.settings.autoConvert, drip: app.settings.drip }),
  getDividends,
});
app.engine = engine;

const saveLocal = debounce(() => store.set("account", engine.state), 300);
app.saveAccount = (pushNow) => { store.set("account", engine.state); if (pushNow) pushGithub(); else pushSoon(); };

function repoFiles() {
  const S = engine.state, M = engine.metrics();
  const posRows = Object.values(S.pos).map(p => {
    const q = getQuote(p.sym), inst = instrument(p.sym);
    return `| ${p.sym} | ${fmt.qty(p.qty)} | ${fmt.num(p.avg, 2, 6)} ${inst.ccy} | ${q ? fmt.num(q.last, 2, 6) : "—"} | ${q ? fmt.signed((q.last - p.avg) * p.qty) + " " + inst.ccy : "—"} |`;
  });
  const readme = `# LedgerTrading account

_Paper trading — not real money. Updated ${new Date(S.updated).toISOString().replace("T", " ").slice(0, 19)} UTC._

| | CAD |
|---|---:|
| Net liquidation | ${fmt.num(M.equity)} |
| Starting cash | ${fmt.num(S.startCash)} |
| Total return | ${fmt.signed(M.totalPnl)} (${fmt.pct(M.totalPct)}) |
| Cash | ${fmt.num(M.cashCad)} |
| Unrealized P&L | ${fmt.signed(M.unrealizedCad)} |
| Realized P&L | ${fmt.signed(M.realizedCad)} |

## Positions
${posRows.length ? "| Symbol | Qty | Avg cost | Last | Unrealized |\n|---|---:|---:|---:|---:|\n" + posRows.join("\n") : "_None._"}

## Cash
${Object.entries(S.cash).map(([c, v]) => `- ${c}: ${fmt.num(v)}`).join("\n")}

Dividends received (net, CAD): ${fmt.num(M.dividendsCad)}

Files: \`account.json\` (full account), \`settings.json\` (preferences, no keys), \`fills.csv\` (every trade), \`dividends.csv\` (every dividend).
`;
  const settings = { ...app.settings };
  return {
    "account.json": JSON.stringify(S, null, 1),
    "settings.json": JSON.stringify(settings, null, 2),
    "fills.csv": fillsCsv(),
    "dividends.csv": dividendsCsv(),
    "README.md": readme,
  };
}
let lastWhy = "update";
async function pushGithub() {
  if (!github.ready()) return;
  const S = engine.state;
  const lastFill = S.fills[S.fills.length - 1];
  const lastDiv = (S.divs || []).filter(d => d.status === "paid").sort((a, b) => b.paid - a.paid)[0];
  const msg = lastWhy === "dividend" && lastDiv ? `Dividend ${lastDiv.sym} ${lastDiv.net} ${lastDiv.ccy}` : lastWhy === "fill" && lastFill ? `${lastFill.side === "buy" ? "Bought" : "Sold"} ${fmt.qty(lastFill.qty)} ${lastFill.sym} @ ${lastFill.price}` : `LedgerTrading: ${lastWhy}`;
  await github.push(repoFiles(), msg, { onConflict: resolveConflict });
}

// ---------- engine events → sounds, toasts, saving ----------
const rerender = throttle(() => { renderTop(); renderTabs(); renderBlotter(); renderQuote(); chartLines(); updateTicket(); }, 200);
engine.on((type, d) => {
  if (type === "change") {
    if (d !== "load" && d !== "day") lastWhy = d;
    saveLocal(); if (["place", "fill", "cancel", "convert", "reset", "modify", "alert", "accrue", "expire", "reject", "liquidation", "catchup", "dividend"].includes(d)) pushSoon();
    if (d === "reset" || d === "load") { refreshPriorities(); syncTicket(); }
    rerender();
    return;
  }
  const o = d?.order || d;
  switch (type) {
    case "placed":
      if (o.status !== "filled" && o.status !== "rejected") toast(`#${o.id} ${o.side.toUpperCase()} ${fmt.qty(o.qty)} ${esc(o.sym)} ${o.type === "mkt" ? "MKT" : o.type.toUpperCase()}${o.limit ? " " + o.limit : ""}${o.stop ? " stop " + o.stop : ""} — working`, { kind: "info", title: "Order placed", sound: "placed", ms: 3000 });
      refreshPriorities(); break;
    case "fill": {
      const f = d.fill;
      toast(`${f.side === "buy" ? "Bought" : "Sold"} <b>${fmt.qty(f.qty)} ${esc(f.sym)}</b> @ ${fmt.num(f.price, 2, 6)} ${f.ccy}${f.realized ? ` · P&L <span class="${f.realized >= 0 ? "up" : "down"}">${fmt.signed(f.realized)}</span>` : ""}${f.catchup ? " <span class='dim'>(while closed)</span>" : ""}`, { kind: f.side === "buy" ? "buy" : "sell", title: `Filled #${f.oid}`, sound: "fill" });
      refreshPriorities(); break;
    }
    case "triggered": toast(`#${o.id} ${esc(o.sym)} stop triggered at ${fmt.num(getQuote(o.sym)?.last, 2, 6)}`, { kind: "warn", title: "Stop triggered", sound: "trigger" }); break;
    case "cancelled": toast(`#${o.id} ${esc(o.sym)} — ${esc(o.reason || "cancelled")}`, { kind: "muted", title: "Order cancelled", sound: "cancel", ms: 2500 }); break;
    case "expired": toast(`#${o.id} ${esc(o.sym)} day order expired`, { kind: "muted", title: "Order expired", sound: "cancel", ms: 3000 }); break;
    case "rejected": toast(`#${o.id} ${esc(o.sym)} — ${esc(o.reason)}`, { kind: "err", title: "Order rejected", sound: "reject" }); break;
    case "reject": break; // shown by the caller
    case "alert": toast(`${esc(d.sym)} ${d.op === ">" ? "rose to" : "fell to"} ${fmt.num(d.hit, 2, 6)} (alert ${d.price})`, { kind: "warn", title: "Price alert", sound: "alert", ms: 10000 }); break;
    case "margin-call": toast(`Equity is below the maintenance requirement by ${fmt.money(d.deficit)}. Reduce positions or positions will be sold automatically.`, { kind: "err", title: "MARGIN CALL", sound: "margin", ms: 15000 }); break;
    case "dividend": {
      const v = d.div;
      if (d.stage === "pending") toast(`${esc(v.sym)} went ex-dividend: ${fmt.qty(Math.abs(v.qty))} × ${v.perShare} ${v.ccy}${v.short ? " (owed on your short)" : ""}. ${v.short ? "Charged" : "Paid"} ${v.pay}.`, { kind: "info", title: "Dividend pending", ms: 6000 });
      else toast(v.short ? `${esc(v.sym)} dividend charged on short: <span class="down">${fmt.num(-v.net)} ${v.ccy}</span>`
        : `${esc(v.sym)} ${fmt.qty(v.qty)} × ${v.perShare} = ${fmt.num(v.gross)} ${v.ccy}${v.wht ? `, withholding ${fmt.num(v.wht)}` : ""} · net <b class="up">${fmt.num(v.net)} ${v.ccy}</b>${typeof v.drip === "number" ? ` · reinvested in ${v.drip} share${v.drip > 1 ? "s" : ""}` : ""}`,
        { kind: v.short ? "sell" : "ok", title: v.short ? "Dividend charged" : "Dividend received", sound: v.short ? "cancel" : "dividend", ms: 8000 });
      break;
    }
    case "margin-ok": toast("Margin call resolved", { kind: "ok" }); break;
    case "liquidation": toast(`Forced sale of ${esc(d.sym)} to meet margin`, { kind: "err", title: "Liquidation", sound: "margin", ms: 12000 }); break;
  }
});

// ---------- symbol & priorities ----------
app.setSymbol = (sym) => {
  const inst = instrument(sym); if (!inst) return;
  app.symbol = inst.sym; app.settings.symbol = inst.sym; store.set("settings", app.settings);
  setTicketSymbol(inst.sym); renderWatch(); renderQuote(); loadChart(); refreshPriorities(); pokeQuote(inst.sym);
};
function refreshPriorities() {
  const p = new Map();
  const set = (s, v) => { const i = instrument(s); if (i) p.set(i.sym, Math.max(p.get(i.sym) || 0, v)); };
  const wl = app.settings.watchlists[app.settings.activeList];
  for (const s of wl?.syms || []) set(s, 1);
  for (const s of RATE_PAIRS) set(s, 2);
  const S = engine.state;
  for (const c of Object.keys(S.cash)) if (c !== BASE_CCY) set(`${c}/CAD`, 2);
  for (const s of Object.keys(S.pos)) set(s, 2);
  for (const o of engine.openOrders()) set(o.sym, 2);
  for (const a of S.alerts) if (a.active) set(a.sym, 2);
  set(app.symbol, 3);
  setPriorities(p);
  // Dividend data for stocks you hold, or traded in the last 90 days, plus the one on screen.
  const recent = Date.now() - 90 * 86400000;
  const divSyms = new Set([...Object.keys(S.pos), ...S.fills.filter(f => f.ts > recent).map(f => f.sym), app.symbol]);
  wantDividends([...divSyms].filter(s => instrument(s)?.type === "stock"));
}
app.refreshPriorities = refreshPriorities;

// ---------- quotes ----------
bus.on("quote", q => {
  engine.process(q.sym);
  watchQuote(q);
  chartLive(q);
  if (q.sym === app.symbol) { renderQuote(); renderChartHead(); updateTicket(); }
  rerenderLight();
});
const rerenderLight = throttle(() => { renderTop(); renderBlotter(); }, 500);
bus.on("rates", rerenderLight);
bus.on("dividends", sym => { engine.dividends(); if (sym === app.symbol) renderQuote(); rerenderLight(); });

// ---------- GitHub start-up ----------
async function loadFromGithub() {
  if (!github.ready()) return;
  try {
    const r = await github.pull();
    if (r?.settings) { app.settings = mergeSettings({ ...r.settings, symbol: app.settings.symbol }); store.set("settings", app.settings); app.applyTheme(); configureSound(app.settings.sound); }
    const local = store.get("account");
    if (r?.account && (!local || r.account.updated > local.updated)) { engine.load(r.account); store.set("account", r.account); toast("Account loaded from GitHub", { kind: "ok", ms: 2500 }); }
    await github.rememberHead();
    if (!r?.account) pushGithub();
  } catch (e) {
    toast("Couldn't reach GitHub: " + esc(e.message) + ". Using the copy on this iPad.", { kind: "warn" });
  }
}
app.afterLink = async () => {
  const r = await github.pull().catch(() => null);
  if (r?.account && r.account.id !== engine.state.id) {
    const { confirmBox } = await import("./kit.js");
    const useRemote = await confirmBox({ title: "Account found in repository", html: `This repository already has an account (updated ${fmt.dateTime(r.account.updated)}, ${r.account.fills?.length || 0} trades). Load it on this iPad? Choosing <b>Keep this iPad's</b> will overwrite it.`, ok: "Load from GitHub", cancel: "Keep this iPad's" });
    if (useRemote) { engine.load(r.account); store.set("account", r.account); if (r.settings) { app.settings = mergeSettings(r.settings); app.saveSettings(); app.applyTheme(); } await github.rememberHead(); return; }
  }
  await github.rememberHead();
  pushGithub();
};

// ---------- catch-up when the app wakes ----------
async function catchUp() {
  try {
    const n = await engine.catchUp(barsBetween);
    if (n) toast(`${n} order${n > 1 ? "s" : ""} filled while LedgerTrading was closed`, { kind: "info", title: "Orders updated" });
  } catch (e) { console.warn("catch-up", e); }
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") setTimeout(catchUp, 2500);
  else { store.set("account", engine.state); pushGithub(); }
});

// ---------- boot ----------
async function boot() {
  mountUI();
  mountTicket();
  mountCommand();
  const saved = store.get("account");
  if (saved?.cash) engine.load(saved);
  app.symbol = instrument(app.settings.symbol)?.sym || "AAPL";
  await loadFromGithub();
  if (!store.get("account")) {
    const r = await openOnboarding();
    engine.reset(r || { cash: 100000, type: "margin" });
    store.set("account", engine.state);
    if (github.ready()) await app.afterLink();
  }
  startData();
  app.setSymbol(app.symbol);
  syncTicket();
  renderTop(); renderBlotter();
  setInterval(() => engine.tick(), 1000);
  setInterval(() => { renderPills(); renderStatus(); }, 1000);
  setTimeout(catchUp, 4000);
  window.addEventListener("online", () => pushGithub());
  if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
  window.LT = { app, engine, getQuote, updateQuote, instrument, CATALOGUE, VERSION }; // for debugging in the console
}
boot();
void newAccount; void history; void play;
