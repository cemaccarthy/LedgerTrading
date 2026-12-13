// LedgerTrading — workspace panels: top bar, watchlist, chart, blotter tabs, status bar.
import { $, $$, esc, fmt, isNum, priceDecimals, store, bus, throttle, VERSION, BASE_CCY, CCY_SIGN } from "./core.js";
import { instrument, MARKETS, session, nextOpen, zoned } from "./markets.js";
import { getQuote, rateToCad, rateSource, feeds, history, INTERVAL_MS, credits, dividendInfo, alphaUsed, keys } from "./data.js";
import { ORDER_TYPES } from "./engine.js";
import { github } from "./github.js";
import { createChart } from "./chart.js";
import { app } from "./ctx.js";
import { prefill, setTicketSymbol, renderQuote, update as updateTicket } from "./ticket.js";
import { confirmBox, toast } from "./kit.js";
import { openConvert, openAlert, openModify, openSettings, openWatchlistAdd } from "./dialogs.js";
import { play } from "./sound.js";

export const TABS = [
  ["positions", "Positions"], ["orders", "Orders"], ["trades", "Trades"], ["balances", "Balances"], ["dividends", "Dividends"], ["activity", "Activity"], ["alerts", "Alerts"],
];
let tab = store.get("ui.tab", "positions");
let ordersFilter = "open";
let chart = null, chartReq = 0;

// ---------- layout splitters ----------
export function mountLayout() {
  const L = store.get("layout", { left: 300, right: 330, bottom: 250 });
  const root = document.documentElement;
  const apply = () => { root.style.setProperty("--left-w", L.left + "px"); root.style.setProperty("--right-w", L.right + "px"); root.style.setProperty("--bottom-h", L.bottom + "px"); };
  apply();
  for (const s of $$(".split")) {
    s.addEventListener("pointerdown", e => {
      e.preventDefault(); s.setPointerCapture(e.pointerId); s.classList.add("drag");
      const start = { x: e.clientX, y: e.clientY, ...L }, which = s.dataset.split;
      const move = ev => {
        if (which === "left") L.left = Math.max(220, Math.min(520, start.left + ev.clientX - start.x));
        if (which === "right") L.right = Math.max(290, Math.min(520, start.right - (ev.clientX - start.x)));
        if (which === "bottom") L.bottom = Math.max(120, Math.min(window.innerHeight - 300, start.bottom - (ev.clientY - start.y)));
        apply();
      };
      const up = () => { s.removeEventListener("pointermove", move); s.classList.remove("drag"); store.set("layout", L); };
      s.addEventListener("pointermove", move); s.addEventListener("pointerup", up, { once: true });
    });
  }
}

// ---------- top bar ----------
export function renderTop() {
  const M = app.engine.metrics(), S = app.engine.state;
  const cell = (k, v, cls = "", title = "") => `<div class="m" title="${esc(title)}"><span>${k}</span><b class="${cls}">${v}</b></div>`;
  const pn = v => (v > 0 ? "up" : v < 0 ? "down" : "");
  const margin = S.type === "margin";
  const mc = S.marginCall;
  $("#metrics").innerHTML =
    cell("Net liquidation", fmt.money(M.equity)) +
    cell("Day P&L", `${fmt.signed(M.dayPnl)} <small>${fmt.pct(M.dayPct)}</small>`, pn(M.dayPnl)) +
    cell("Unrealized", fmt.signed(M.unrealizedCad), pn(M.unrealizedCad)) +
    cell("Realized", fmt.signed(M.realizedCad), pn(M.realizedCad)) +
    cell("Total return", `${fmt.signed(M.totalPnl)} <small>${fmt.pct(M.totalPct)}</small>`, pn(M.totalPnl), `Since opening with ${fmt.money(S.startCash)}`) +
    cell("Cash", fmt.money(M.cashCad), M.cashCad < 0 ? "down" : "") +
    cell("Buying power", fmt.money(M.buyingPower)) +
    (margin ? cell("Excess liquidity", fmt.money(M.maintExcess), mc ? "down blink" : M.maintExcess < M.equity * 0.1 ? "warn" : "", `Maintenance requirement ${fmt.money(M.maintReq)}`) : cell("Account", "Cash"));
}
export function renderPills() {
  const now = Date.now();
  $("#mktPills").innerHTML = ["US", "TSX", "LSE", "XETRA", "EPA", "FX", "CRYPTO"].map(id => {
    const mk = MARKETS[id], s = session(id, now);
    const t = id === "CRYPTO" || id === "FX" ? "" : zoned(now, mk.tz);
    const no = s === "closed" && mk.holidays ? nextOpen(id, now) : null;
    const title = `${mk.name} — ${s}${t ? ` · local ${String(t.hour).padStart(2, "0")}:${String(t.minute).padStart(2, "0")}` : ""}${no ? ` · opens ${new Date(no).toLocaleString("en-CA", { weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false })}` : ""}`;
    return `<span class="pill sess-${s}" title="${esc(title)}"><i></i>${mk.short}</span>`;
  }).join("");
}

// ---------- watchlist ----------
let wlSel = -1;
export function renderWatchTabs() {
  const s = app.settings;
  $("#wlTabs").innerHTML = s.watchlists.map((w, i) => `<button class="${i === s.activeList ? "on" : ""}" data-i="${i}">${esc(w.name)}</button>`).join("") +
    `<button class="add" data-add title="New watchlist">＋</button>`;
}
export function renderWatch() {
  const list = app.settings.watchlists[app.settings.activeList] || app.settings.watchlists[0];
  const body = $("#wlBody");
  body.innerHTML = (list?.syms || []).map((s, i) => {
    const inst = instrument(s); if (!inst) return "";
    return `<tr data-sym="${esc(inst.sym)}" class="${inst.sym === app.symbol ? "sel" : ""}${i === wlSel ? " kb" : ""}">
      <td class="sym"><b>${esc(inst.sym)}</b><small>${esc(inst.name)}</small></td>
      <td class="num last"></td><td class="num chg"></td><td class="num bid"></td><td class="num ask"></td></tr>`;
  }).join("") || `<tr class="empty"><td colspan="5">Type a symbol in the command bar and press ⌥W to add it.</td></tr>`;
  for (const s of list?.syms || []) watchQuote(getQuote(instrument(s)?.sym), true);
}
export function watchQuote(q, noFlash) {
  if (!q) return;
  const row = $(`#wlBody tr[data-sym="${CSS.escape(q.sym)}"]`);
  if (!row) return;
  const inst = instrument(q.sym), d = priceDecimals(q.last, inst);
  const last = row.querySelector(".last");
  last.textContent = fmt.price(q.last, d);
  row.querySelector(".chg").textContent = fmt.pct(q.chgPct);
  row.querySelector(".chg").className = "num chg " + (q.chgPct > 0 ? "up" : q.chgPct < 0 ? "down" : "");
  row.querySelector(".bid").textContent = fmt.price(q.bid, d);
  row.querySelector(".ask").textContent = fmt.price(q.ask, d);
  row.classList.toggle("stale", !!q.ref);
  if (!noFlash && q.dir) {
    last.classList.remove("flash-up", "flash-down"); void last.offsetWidth;
    last.classList.add(q.dir > 0 ? "flash-up" : "flash-down");
  }
}
function watchMove(delta) {
  const rows = $$("#wlBody tr[data-sym]");
  if (!rows.length) return;
  let i = rows.findIndex(r => r.dataset.sym === app.symbol);
  i = Math.max(0, Math.min(rows.length - 1, i + delta));
  app.setSymbol(rows[i].dataset.sym);
  rows[i].scrollIntoView({ block: "nearest" });
}
export function addToWatch(sym) {
  const inst = instrument(sym); if (!inst) return;
  const list = app.settings.watchlists[app.settings.activeList];
  if (list.syms.includes(inst.sym)) { toast(`${inst.sym} is already in ${esc(list.name)}`); return; }
  list.syms.push(inst.sym); app.saveSettings(); renderWatch(); app.refreshPriorities();
  toast(`Added ${inst.sym} to ${esc(list.name)}`);
}
export function removeFromWatch(sym) {
  const list = app.settings.watchlists[app.settings.activeList];
  list.syms = list.syms.filter(s => s !== sym); app.saveSettings(); renderWatch(); app.refreshPriorities();
}
function mountWatch() {
  $("#wlTabs").onclick = async e => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.add != null) { const name = await openWatchlistAdd(); if (name) { app.settings.watchlists.push({ name, syms: [] }); app.settings.activeList = app.settings.watchlists.length - 1; app.saveSettings(); renderWatchTabs(); renderWatch(); } return; }
    app.settings.activeList = +b.dataset.i; app.saveSettings(); renderWatchTabs(); renderWatch(); app.refreshPriorities();
  };
  $("#wlTabs").ondblclick = async e => {
    const b = e.target.closest("button[data-i]"); if (!b) return;
    const i = +b.dataset.i, w = app.settings.watchlists[i];
    const name = await openWatchlistAdd(w.name, true);
    if (name === "__delete__") { if (app.settings.watchlists.length > 1) { app.settings.watchlists.splice(i, 1); app.settings.activeList = 0; } }
    else if (name) w.name = name;
    app.saveSettings(); renderWatchTabs(); renderWatch();
  };
  $("#wlBody").onclick = e => { const r = e.target.closest("tr[data-sym]"); if (r) app.setSymbol(r.dataset.sym); };
  $("#wlBody").oncontextmenu = e => { const r = e.target.closest("tr[data-sym]"); if (!r) return; e.preventDefault(); rowMenu(e, r.dataset.sym); };
  $("#pWatch").addEventListener("keydown", e => {
    if (e.target.matches("input")) return;
    if (e.key === "ArrowDown") { e.preventDefault(); watchMove(1); }
    if (e.key === "ArrowUp") { e.preventDefault(); watchMove(-1); }
    if (e.key === "Backspace" || e.key === "Delete") { e.preventDefault(); removeFromWatch(app.symbol); }
  });
}
function rowMenu(e, sym) {
  closeMenu();
  const m = document.createElement("div");
  m.className = "ctx-menu"; m.id = "ctxMenu";
  const items = [["buy", "Buy " + sym], ["sell", "Sell " + sym], ["alert", "Set price alert…"], ["remove", "Remove from watchlist"]];
  m.innerHTML = items.map(([k, v]) => `<button data-k="${k}">${esc(v)}</button>`).join("");
  m.style.left = Math.min(e.clientX, innerWidth - 200) + "px"; m.style.top = Math.min(e.clientY, innerHeight - 160) + "px";
  document.body.appendChild(m);
  m.onclick = ev => {
    const k = ev.target.closest("button")?.dataset.k; closeMenu();
    if (k === "buy" || k === "sell") { app.setSymbol(sym); prefill({ side: k }); $("#tkQty").focus(); }
    if (k === "alert") openAlert(sym);
    if (k === "remove") removeFromWatch(sym);
  };
  setTimeout(() => window.addEventListener("pointerdown", closeMenuOutside, { once: true }), 0);
}
function closeMenuOutside(e) { if (!e.target.closest("#ctxMenu")) closeMenu(); else window.addEventListener("pointerdown", closeMenuOutside, { once: true }); }
function closeMenu() { $("#ctxMenu")?.remove(); }

// ---------- chart panel ----------
function mountChart() {
  chart = createChart($("#chartCanvas"));
  $("#chartIv").onclick = e => { const b = e.target.closest("[data-iv]"); if (b) setInterval_(b.dataset.iv); };
  $("#chartType").onclick = e => {
    const b = e.target.closest("[data-ct]"); if (!b) return;
    app.settings.chart.type = b.dataset.ct; app.saveSettings(); chart.setType(b.dataset.ct); renderChartHead();
  };
  chart.setType(app.settings.chart.type);
}
export function setInterval_(iv) { app.settings.chart.interval = iv; app.saveSettings(); loadChart(); }
export function chartTheme() { chart?.refreshTheme(); }
export function renderChartHead() {
  const inst = instrument(app.symbol); if (!inst) return;
  const q = getQuote(inst.sym), d = priceDecimals(q?.last, inst);
  $("#chartTitle").innerHTML = `<b>${esc(inst.sym)}</b><span class="dim">${esc(q?.name || inst.name)}</span><span class="tag">${MARKETS[inst.market].short}</span>${inst.delayed ? '<span class="tag dly">DLY</span>' : ""}
    <span class="ch-last ${q?.chg > 0 ? "up" : q?.chg < 0 ? "down" : ""}">${q ? fmt.price(q.last, d) + " " + fmt.pct(q.chgPct) : ""}</span>`;
  $$("#chartIv button").forEach(b => b.classList.toggle("on", b.dataset.iv === app.settings.chart.interval));
  $$("#chartType button").forEach(b => b.classList.toggle("on", b.dataset.ct === app.settings.chart.type));
}
export async function loadChart() {
  const sym = app.symbol, iv = app.settings.chart.interval, my = ++chartReq;
  const inst = instrument(sym);
  renderChartHead();
  chart.resetLast();
  chart.setMessage("Loading " + sym + "…");
  try {
    const bars = await history(sym, iv);
    if (my !== chartReq) return;
    if (!bars.length) chart.setMessage("No price history returned for " + sym);
    else chart.setBars(bars.slice(-1500), INTERVAL_MS[iv], priceDecimals(bars[bars.length - 1].c, inst));
  } catch (e) {
    if (my !== chartReq) return;
    chart.setMessage(e.message || "Chart unavailable");
  }
  chartLines();
}
export function chartLive(q) {
  if (!chart || q.sym !== app.symbol) return;
  chart.live(q.last, q.ts || Date.now(), q.lastSize || 0);
}
export function chartLines() {
  if (!chart) return;
  const c = getComputedStyle(document.documentElement);
  const up = c.getPropertyValue("--up").trim(), down = c.getPropertyValue("--down").trim(), acc = c.getPropertyValue("--accent").trim(), warn = c.getPropertyValue("--warn").trim();
  const lines = [];
  const p = app.engine.state.pos[app.symbol];
  if (p) lines.push({ price: p.avg, color: acc, label: `POS ${fmt.qty(p.qty)} @ avg`, dash: false });
  for (const o of app.engine.openOrders().filter(o => o.sym === app.symbol)) {
    const col = o.side === "buy" ? up : down;
    const lbl = `${o.side === "buy" ? "BUY" : "SELL"} ${fmt.qty(o.qty)} ${o.label ? o.label.toUpperCase() : (ORDER_TYPES[o.type] || "").toUpperCase()}${o.status === "pending" ? " (pending)" : ""}`;
    if (o.limit != null && (o.type === "lmt" || o.type === "stplmt")) lines.push({ price: o.limit, color: col, label: lbl, dash: true });
    if (o.stop != null && (o.type === "stp" || o.type === "stplmt" || o.type === "trail")) lines.push({ price: o.stop, color: o.type === "trail" ? warn : col, label: lbl + (o.type === "stplmt" ? " STOP" : ""), dash: true });
  }
  for (const a of app.engine.state.alerts.filter(a => a.active && a.sym === app.symbol)) lines.push({ price: a.price, color: warn, label: `ALERT ${a.op} `, dash: true });
  chart.setLines(lines);
}

// ---------- blotter ----------
export function renderTabs() {
  const S = app.engine.state;
  const counts = { orders: app.engine.openOrders().length, positions: Object.keys(S.pos).length, alerts: S.alerts.filter(a => a.active).length, dividends: (S.divs || []).filter(d => d.status === "pending").length };
  $("#bTabs").innerHTML = TABS.map(([k, v], i) => `<button data-tab="${k}" class="${k === tab ? "on" : ""}" title="⌘${i + 1}">${v}${counts[k] ? `<span class="cnt">${counts[k]}</span>` : ""}</button>`).join("");
}
export function setTab(t) { tab = t; store.set("ui.tab", t); renderTabs(); renderBlotter(); }
export const renderBlotter = throttle(() => {
  const el = $("#bBody");
  const fn = { positions: positionsHtml, orders: ordersHtml, trades: tradesHtml, balances: balancesHtml, dividends: dividendsHtml, activity: activityHtml, alerts: alertsHtml }[tab];
  const scroll = el.scrollTop;
  el.innerHTML = fn ? fn() : "";
  el.scrollTop = scroll;
  $("#bTools").innerHTML = toolsHtml();
}, 250);

function toolsHtml() {
  if (tab === "orders") return `<div class="seg mini" id="ordFilter"><button data-f="open" class="${ordersFilter === "open" ? "on" : ""}">Working</button><button data-f="all" class="${ordersFilter === "all" ? "on" : ""}">All today</button><button data-f="hist" class="${ordersFilter === "hist" ? "on" : ""}">History</button></div>
    <button class="btn sm" data-act="cancel-all">Cancel all</button>`;
  if (tab === "positions") return `<button class="btn sm" data-act="flatten-all">Close all</button>`;
  if (tab === "balances") return `<button class="btn sm" data-act="convert">Convert currency <kbd>⌥X</kbd></button>`;
  if (tab === "alerts") return `<button class="btn sm" data-act="alert">New alert <kbd>⌥A</kbd></button>`;
  if (tab === "trades") return `<button class="btn sm" data-act="export">Export CSV</button>`;
  if (tab === "dividends") return `<span class="dim">Reinvest: <b>${app.settings.drip ? "on" : "off"}</b></span><button class="btn sm" data-act="export-divs">Export CSV</button>`;
  return "";
}

const th = cols => `<thead><tr>${cols.map(c => `<th class="${c[1] || ""}">${c[0]}</th>`).join("")}</tr></thead>`;
const empty = (n, msg) => `<tr class="empty"><td colspan="${n}">${msg}</td></tr>`;
const pnCls = v => (v > 0 ? "up" : v < 0 ? "down" : "");

function positionsHtml() {
  const S = app.engine.state, M = app.engine.metrics();
  const rows = Object.values(S.pos).map(p => {
    const inst = instrument(p.sym), q = getQuote(p.sym), d = priceDecimals(q?.last ?? p.avg, inst);
    const last = q?.last ?? null, r = rateToCad(inst.ccy);
    const mv = isNum(last) ? last * p.qty : null, mvCad = isNum(mv) ? mv * r : null;
    const u = isNum(last) ? (last - p.avg) * p.qty : null;
    const uPct = isNum(last) ? (last - p.avg) / p.avg * 100 * Math.sign(p.qty) : null;
    const day = isNum(q?.chg) ? q.chg * p.qty : null;
    const divs = (S.divs || []).filter(d => d.sym === p.sym && d.status === "paid").reduce((a, d) => a + d.net, 0);
    return `<tr data-sym="${esc(p.sym)}"><td class="sym"><b>${esc(p.sym)}</b><small>${esc(inst.name)}</small></td>
      <td>${MARKETS[inst.market].short}</td>
      <td class="num ${p.qty < 0 ? "down" : ""}">${fmt.qty(p.qty)}${p.qty < 0 ? ' <span class="tag sm">SHORT</span>' : ""}</td>
      <td class="num">${fmt.price(p.avg, d)}</td><td class="num">${fmt.price(last, d)}</td>
      <td class="num">${fmt.num(mv)} <span class="dim">${inst.ccy}</span></td><td class="num">${fmt.num(mvCad)}</td>
      <td class="num ${pnCls(u)}">${fmt.signed(u)}</td><td class="num ${pnCls(uPct)}">${fmt.pct(uPct)}</td>
      <td class="num ${pnCls(day)}">${fmt.signed(day)}</td><td class="num ${pnCls(p.realized)}">${fmt.signed(p.realized)}</td>
      <td class="num ${pnCls(divs)}">${divs ? fmt.signed(divs) : ""}</td>
      <td class="num">${isNum(mvCad) && M.equity ? fmt.num(Math.abs(mvCad) / M.equity * 100, 1) + "%" : "—"}</td>
      <td class="act"><button class="btn xs" data-act="close" data-sym="${esc(p.sym)}">Close</button><button class="btn xs ghost" data-act="exit" data-sym="${esc(p.sym)}" title="Prepare an exit order">Exit…</button></td></tr>`;
  });
  return `<table class="grid">${th([["Symbol"], ["Mkt"], ["Qty", "num"], ["Avg cost", "num"], ["Last", "num"], ["Mkt value", "num"], ["Value CAD", "num"], ["Unrl P&L", "num"], ["Unrl %", "num"], ["Day P&L", "num"], ["Realized", "num"], ["Divs", "num"], ["% NLV", "num"], [""]])}
    <tbody>${rows.join("") || empty(14, "No open positions.")}</tbody>
    ${rows.length ? `<tfoot><tr><td colspan="6">Total (CAD)</td><td class="num">${fmt.num(M.longMv - M.shortMv)}</td><td class="num ${pnCls(M.unrealizedCad)}">${fmt.signed(M.unrealizedCad)}</td><td colspan="6"></td></tr></tfoot>` : ""}</table>`;
}

const statusLbl = { working: "Working", triggered: "Triggered", pending: "Pending", filled: "Filled", cancelled: "Cancelled", rejected: "Rejected", expired: "Expired" };
function ordersHtml() {
  const S = app.engine.state;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  let list = S.orders.slice().reverse();
  if (ordersFilter === "open") list = list.filter(o => ["working", "triggered", "pending"].includes(o.status));
  else if (ordersFilter === "all") list = list.filter(o => o.updated >= today.getTime() || ["working", "triggered", "pending"].includes(o.status));
  list = list.slice(0, 500);
  const rows = list.map(o => {
    const inst = instrument(o.sym), d = priceDecimals(o.limit ?? o.stop ?? o.avgFill ?? getQuote(o.sym)?.last, inst);
    const open = ["working", "triggered", "pending"].includes(o.status);
    const typeTxt = (o.label ? o.label + " · " : "") + ORDER_TYPES[o.type] + (o.type === "trail" ? ` ${o.trailAmt}${o.trailPct ? "%" : ""}` : "");
    return `<tr class="${o.parent ? "child" : ""} row-${o.status}"><td class="mono">${o.parent ? "↳ " : ""}${o.id}</td><td class="mono">${fmt.dateTime(o.created).slice(5)}</td>
      <td class="sym"><b>${esc(o.sym)}</b></td><td class="${o.side === "buy" ? "up" : "down"}">${o.side.toUpperCase()}</td>
      <td class="num">${fmt.qty(o.qty)}</td><td>${esc(typeTxt)}</td>
      <td class="num">${o.limit != null ? fmt.price(o.limit, d) : ""}</td><td class="num">${o.stop != null ? fmt.price(o.stop, d) : ""}</td>
      <td>${o.tif.toUpperCase()}${o.ext ? "+EXT" : ""}</td>
      <td class="num">${o.avgFill != null ? fmt.price(o.avgFill, d) : ""}</td>
      <td><span class="st st-${o.status}">${statusLbl[o.status]}</span>${o.reason && !open ? ` <span class="dim" title="${esc(o.reason)}">ⓘ</span>` : ""}${o.oco ? ' <span class="tag sm">OCO</span>' : ""}</td>
      <td class="act">${open ? `<button class="btn xs" data-act="modify" data-id="${o.id}">Modify</button><button class="btn xs danger" data-act="cancel" data-id="${o.id}">Cancel</button>` : ""}</td></tr>`;
  });
  return `<table class="grid">${th([["ID"], ["Time"], ["Symbol"], ["Side"], ["Qty", "num"], ["Type"], ["Limit", "num"], ["Stop", "num"], ["TIF"], ["Avg fill", "num"], ["Status"], [""]])}
    <tbody>${rows.join("") || empty(12, ordersFilter === "open" ? "No working orders." : "No orders.")}</tbody></table>`;
}

function tradesHtml() {
  const rows = app.engine.state.fills.slice().reverse().slice(0, 500).map(f => {
    const inst = instrument(f.sym), d = priceDecimals(f.price, inst);
    return `<tr><td class="mono">${fmt.dateTime(f.ts)}</td><td class="mono">${f.oid}</td><td class="sym"><b>${esc(f.sym)}</b></td>
      <td class="${f.side === "buy" ? "up" : "down"}">${f.side.toUpperCase()}</td><td class="num">${fmt.qty(f.qty)}</td>
      <td class="num">${fmt.price(f.price, d)}</td><td>${f.ccy}</td><td class="num">${fmt.num(f.qty * f.price)}</td>
      <td class="num">${fmt.num(f.commission)}</td><td class="num">${fmt.num((f.tax || 0) + (f.reg || 0))}</td><td>${f.feeCcy}</td>
      <td class="num ${pnCls(f.realized)}">${f.realized ? fmt.signed(f.realized) : ""}</td><td class="num">${fmt.num(f.valueCad)}</td>
      <td>${f.catchup ? '<span class="tag sm" title="Filled from price history after the app reopened">Catch-up</span>' : ""}${f.liq ? '<span class="tag sm down">Liquidation</span>' : ""}</td></tr>`;
  });
  return `<table class="grid">${th([["Time"], ["Order"], ["Symbol"], ["Side"], ["Qty", "num"], ["Price", "num"], ["Ccy"], ["Value", "num"], ["Commission", "num"], ["Tax/Reg", "num"], ["Fee ccy"], ["Realized", "num"], ["Value CAD", "num"], [""]])}
    <tbody>${rows.join("") || empty(14, "No trades yet.")}</tbody></table>`;
}

function balancesHtml() {
  const S = app.engine.state, M = app.engine.metrics();
  const rows = Object.entries(S.cash).sort((a, b) => (a[0] === BASE_CCY ? -1 : b[0] === BASE_CCY ? 1 : a[0].localeCompare(b[0]))).map(([c, bal]) => {
    const r = rateToCad(c);
    return `<tr><td><b>${c}</b> <span class="dim">${CCY_SIGN[c] || ""}</span></td><td class="num ${bal < 0 ? "down" : ""}">${fmt.num(bal)}</td>
      <td class="num">${c === BASE_CCY ? "1" : fmt.num(r, 4, 6)}</td><td class="dim">${rateSource(c)}</td><td class="num ${bal < 0 ? "down" : ""}">${fmt.num(bal * r)}</td>
      <td>${bal < 0 ? `<span class="tag sm down">Loan · ${app.settings.fees.marginRate}%</span>` : ""}</td>
      <td class="act"><button class="btn xs" data-act="convert" data-ccy="${c}">Convert</button></td></tr>`;
  });
  const kv = (k, v, cls = "") => `<div class="kv"><span>${k}</span><span class="${cls}">${v}</span></div>`;
  return `<div class="bal-wrap"><table class="grid">${th([["Currency"], ["Balance", "num"], ["CAD rate", "num"], ["Rate source"], ["Value CAD", "num"], [""], [""]])}
    <tbody>${rows.join("")}</tbody><tfoot><tr><td colspan="4">Total cash (CAD)</td><td class="num">${fmt.num(M.cashCad)}</td><td colspan="2"></td></tr></tfoot></table>
    <div class="acct-box"><div class="ab-title">Account · ${S.type === "margin" ? "Margin" : "Cash"}</div>
      ${kv("Net liquidation", fmt.money(M.equity))}${kv("Long market value", fmt.money(M.longMv))}${kv("Short market value", fmt.money(-M.shortMv))}
      ${S.type === "margin" ? kv("Initial requirement", fmt.money(M.initReq)) + kv("Maintenance requirement", fmt.money(M.maintReq)) + kv("Excess liquidity", fmt.money(M.maintExcess), M.maintExcess < 0 ? "down" : "") + kv("Held for open orders", fmt.money(M.reserved)) + kv("Leverage", fmt.num(M.leverage, 2) + "×") : ""}
      ${kv("Buying power", fmt.money(M.buyingPower))}${kv("Dividends received (net)", fmt.money(M.dividendsCad), M.dividendsCad > 0 ? "up" : M.dividendsCad < 0 ? "down" : "")}${kv("Commissions & taxes paid", fmt.money(-M.feesCad))}${kv("Interest, borrow & FX fees", fmt.money(M.carryCad))}
      ${S.marginCall ? `<div class="msg err">Margin call since ${fmt.dateTime(S.marginCall.since)}: deposit or reduce positions by ${fmt.money(S.marginCall.deficit)}. Positions are sold automatically if equity falls below 80% of the requirement or the call lasts 24 hours.</div>` : ""}
    </div></div>`;
}

function activityHtml() {
  const kinds = { deposit: "Deposit", commission: "Commission", interest: "Margin interest", borrow: "Borrow fee", convert: "Conversion", "convert-fee": "Conversion fee", dividend: "Dividend", withholding: "Withholding tax", "dividend-short": "Dividend on short" };
  const rows = app.engine.state.ledger.slice().reverse().slice(0, 500).map(l => `<tr><td class="mono">${fmt.dateTime(l.ts)}</td><td>${kinds[l.kind] || l.kind}</td><td>${l.ccy}</td>
    <td class="num ${pnCls(l.amount)}">${fmt.signed(l.amount)}</td><td class="dim">${esc(l.note || "")}</td></tr>`);
  return `<table class="grid">${th([["Time"], ["Type"], ["Ccy"], ["Amount", "num"], ["Description"]])}<tbody>${rows.join("") || empty(5, "No activity.")}</tbody></table>`;
}
function dividendsHtml() {
  const S = app.engine.state, M = app.engine.metrics();
  const today = new Date().toISOString().slice(0, 10);
  const upcoming = [];
  for (const p of Object.values(S.pos)) {
    const inst = instrument(p.sym); if (inst?.type !== "stock") continue;
    const info = dividendInfo(p.sym);
    for (const ev of info?.events || []) if (ev.ex > today && !(S.divs || []).some(d => d.key === `${p.sym}|${ev.ex}`)) {
      const wht = p.qty > 0 ? (app.settings.fees.whtPct?.[inst.market] ?? 0) : 0;
      upcoming.push({ sym: p.sym, ex: ev.ex, pay: ev.pay, amount: ev.amount, qty: p.qty, ccy: inst.ccy, est: p.qty * ev.amount * (1 - wht / 100) });
    }
  }
  upcoming.sort((a, b) => (a.ex < b.ex ? -1 : 1));
  const rows = (S.divs || []).slice().sort((a, b) => (a.ex < b.ex ? 1 : -1)).map(d => {
    const st = d.status === "pending" ? '<span class="st st-working">Pending</span>' : d.short ? '<span class="st st-rejected">Charged</span>' : '<span class="st st-filled">Paid</span>';
    return `<tr data-sym="${esc(d.sym)}"><td class="mono">${d.ex}</td><td class="mono">${d.pay}</td><td class="sym"><b>${esc(d.sym)}</b></td>
      <td class="num ${d.short ? "down" : ""}">${fmt.qty(d.qty)}</td><td class="num">${fmt.num(d.perShare, 2, 6)}</td><td class="num">${fmt.num(d.gross)}</td>
      <td class="num">${d.wht ? fmt.num(-d.wht) + ` <span class="dim">${d.whtPct}%</span>` : ""}</td><td class="num ${pnCls(d.net)}">${fmt.signed(d.net)}</td><td>${d.ccy}</td>
      <td class="num ${pnCls(d.net)}">${fmt.signed(d.net * (rateToCad(d.ccy) || 0))}</td><td>${st}</td>
      <td>${typeof d.drip === "number" ? `+${d.drip} sh` : d.drip ? `<span class="dim">${esc(d.drip)}</span>` : ""}</td></tr>`;
  });
  const up = upcoming.map(u => `<tr data-sym="${esc(u.sym)}"><td class="mono">${u.ex}</td><td class="mono">${u.pay || "—"}</td><td class="sym"><b>${esc(u.sym)}</b></td>
    <td class="num">${fmt.qty(u.qty)}</td><td class="num">${fmt.num(u.amount, 2, 6)}</td><td class="num">${fmt.num(Math.abs(u.qty) * u.amount)}</td><td></td>
    <td class="num ${pnCls(u.est)}">≈ ${fmt.signed(u.est)}</td><td>${u.ccy}</td><td></td><td><span class="st">Upcoming</span></td><td></td></tr>`);
  const head = th([["Ex-date"], ["Pay date"], ["Symbol"], ["Shares", "num"], ["Per share", "num"], ["Gross", "num"], ["Withholding", "num"], ["Net", "num"], ["Ccy"], ["Net CAD", "num"], ["Status"], ["Reinvested"]]);
  const note = !keys.alpha ? `<tr class="empty"><td colspan="12">Add a free Alpha Vantage key in Settings → Market data to track dividends.</td></tr>` : "";
  return `<table class="grid">${head}<tbody>${note}${up.join("")}${rows.join("") || (up.length || note ? "" : empty(12, "No dividends yet. You get a dividend if you hold a stock at the start of its ex-dividend date."))}</tbody>
    ${rows.length ? `<tfoot><tr><td colspan="9">Received, net (CAD)</td><td class="num ${pnCls(M.dividendsCad)}">${fmt.signed(M.dividendsCad)}</td><td colspan="2"></td></tr></tfoot>` : ""}</table>`;
}
export function dividendsCsv() {
  const head = "ex_date,pay_date,symbol,shares,per_share,gross,withholding_pct,withholding,net,currency,status,reinvested_shares";
  return [head, ...(app.engine.state.divs || []).map(d => [d.ex, d.pay, d.sym, d.qty, d.perShare, d.gross, d.whtPct, d.wht, d.net, d.ccy, d.short && d.status === "paid" ? "charged" : d.status, typeof d.drip === "number" ? d.drip : ""].join(","))].join("\n") + "\n";
}

function alertsHtml() {
  const rows = app.engine.state.alerts.slice().reverse().map(a => {
    const inst = instrument(a.sym), d = priceDecimals(a.price, inst), q = getQuote(a.sym);
    return `<tr><td class="sym"><b>${esc(a.sym)}</b></td><td>Last ${a.op === ">" ? "≥" : "≤"} ${fmt.price(a.price, d)}</td><td class="num">${fmt.price(q?.last, d)}</td>
      <td>${a.active ? '<span class="st st-working">Active</span>' : `<span class="st st-filled">Triggered</span> <span class="dim">${fmt.dateTime(a.triggered)}</span>`}</td>
      <td class="mono">${fmt.dateTime(a.created)}</td><td class="act"><button class="btn xs" data-act="del-alert" data-id="${a.id}">Delete</button></td></tr>`;
  });
  return `<table class="grid">${th([["Symbol"], ["Condition"], ["Last", "num"], ["Status"], ["Created"], [""]])}<tbody>${rows.join("") || empty(6, "No alerts. Press ⌥A to create one.")}</tbody></table>`;
}

function mountBlotter() {
  $("#bTabs").onclick = e => { const b = e.target.closest("[data-tab]"); if (b) setTab(b.dataset.tab); };
  $("#pBottom").addEventListener("click", async e => {
    const f = e.target.closest("[data-f]"); if (f) { ordersFilter = f.dataset.f; renderBlotter(); return; }
    const row = e.target.closest("tr[data-sym]");
    const b = e.target.closest("[data-act]");
    if (!b) { if (row) app.setSymbol(row.dataset.sym); return; }
    const E = app.engine, act = b.dataset.act;
    if (act === "cancel") { E.cancel(b.dataset.id); }
    if (act === "modify") openModify(b.dataset.id);
    if (act === "cancel-all") { const n = E.openOrders().length; if (n && await confirmBox({ title: "Cancel all orders", html: `Cancel all ${n} working orders?`, ok: "Cancel all", danger: true })) E.cancelAll(); }
    if (act === "close") {
      const p = E.state.pos[b.dataset.sym];
      if (await confirmBox({ title: "Close position", html: `Send a market order to ${p.qty > 0 ? "sell" : "buy back"} <b>${fmt.qty(Math.abs(p.qty))} ${esc(p.sym)}</b>? Working orders for ${esc(p.sym)} will be cancelled.`, ok: "Close position", danger: true })) {
        const r = E.closePosition(b.dataset.sym); if (!r.ok) toast(esc(r.error), { kind: "err", sound: "reject" });
      }
    }
    if (act === "exit") { const p = E.state.pos[b.dataset.sym]; app.setSymbol(p.sym); prefill({ side: p.qty > 0 ? "sell" : "buy", qty: Math.abs(p.qty), type: "lmt" }); $("#tkLimit").focus(); }
    if (act === "flatten-all") {
      const n = Object.keys(E.state.pos).length;
      if (n && await confirmBox({ title: "Close all positions", html: `Send market orders to close all ${n} positions and cancel every working order?`, ok: "Close all", danger: true })) {
        E.cancelAll(); for (const s of Object.keys(E.state.pos)) E.closePosition(s);
      }
    }
    if (act === "convert") openConvert(b.dataset.ccy);
    if (act === "alert") openAlert(app.symbol);
    if (act === "del-alert") E.removeAlert(b.dataset.id);
    if (act === "export") exportCsv();
    if (act === "export-divs") download(dividendsCsv(), "ledgertrading-dividends.csv");
  });
}
export function fillsCsv() {
  const head = "time,order,symbol,side,qty,price,currency,value,commission,tax,regulatory,fee_currency,realized,fx_rate_to_cad,value_cad";
  return [head, ...app.engine.state.fills.map(f => [new Date(f.ts).toISOString(), f.oid, f.sym, f.side, f.qty, f.price, f.ccy, (f.qty * f.price).toFixed(2), f.commission, f.tax, f.reg, f.feeCcy, f.realized, f.rate, f.valueCad].join(","))].join("\n") + "\n";
}
function download(text, name) {
  const blob = new Blob([text], { type: "text/csv" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const exportCsv = () => download(fillsCsv(), "ledgertrading-trades.csv");

// ---------- status bar ----------
export function renderStatus() {
  const dot = s => ({ live: "ok", connecting: "busy", idle: "idle", nokey: "off", down: "bad", error: "bad" }[s] || "idle");
  const f = feeds, c = credits();
  const sync = github.state;
  const syncTxt = { off: "GitHub: not linked", idle: sync.lastSync ? "Synced " + new Date(sync.lastSync).toLocaleTimeString("en-CA", { hour: "2-digit", minute: "2-digit", hour12: false }) : "GitHub linked", syncing: "Syncing…", error: "Sync error: " + sync.info, offline: "Offline — saved on this iPad" }[sync.status];
  const toronto = zoned(Date.now(), "America/Toronto");
  $("#statusbar").innerHTML = `
    <span class="sb-item" title="${esc(f.coinbase.info)}"><i class="dot ${dot(f.coinbase.state)}"></i>Coinbase</span>
    <span class="sb-item" title="${esc(f.finnhub.info || (f.finnhub.state === "nokey" ? "Add a Finnhub key in Settings → Market data" : ""))}"><i class="dot ${dot(f.finnhub.state)}"></i>Finnhub</span>
    <span class="sb-item" title="${esc(f.twelve.info || "")}"><i class="dot ${dot(f.twelve.state)}"></i>Twelve Data <span class="dim">${f.twelve.state === "nokey" ? "" : c.twelve + "/" + c.twelveMax}</span></span>
    <span class="sb-item" title="${esc(f.alpha.info || (f.alpha.state === "nokey" ? "Add an Alpha Vantage key in Settings → Market data for dividends" : "Dividend data"))}"><i class="dot ${dot(f.alpha.state)}"></i>Dividends <span class="dim">${f.alpha.state === "nokey" ? "" : alphaUsed() + "/25"}</span></span>
    <span class="sb-item" title="${esc(f.rates.info)}"><i class="dot ${dot(f.rates.state)}"></i>FX ref</span>
    <span class="sb-sep"></span>
    <span class="sb-item sync-${sync.status}" data-open="github">${esc(syncTxt)}</span>
    <span class="sb-sep"></span>
    <span class="sb-item dim">Toronto ${String(toronto.hour).padStart(2, "0")}:${String(toronto.minute).padStart(2, "0")}:${String(toronto.second).padStart(2, "0")}</span>
    <span class="sb-item dim"><kbd>⌘K</kbd> command <kbd>⌘/</kbd> shortcuts</span>
    <span class="sb-item dim">LedgerTrading ${VERSION}</span>`;
}

export function mountUI() {
  mountLayout(); mountWatch(); mountChart(); mountBlotter();
  $("#statusbar").addEventListener("click", e => { if (e.target.closest("[data-open=github]")) openSettings("github"); });
  $("#btnSettings").onclick = () => openSettings();
  $("#btnConvert").onclick = () => openConvert();
  renderWatchTabs(); renderWatch(); renderTabs(); renderBlotter(); renderPills(); renderStatus();
  bus.on("feed", throttle(renderStatus, 500));
  bus.on("sync", renderStatus);
}
export { watchMove };
