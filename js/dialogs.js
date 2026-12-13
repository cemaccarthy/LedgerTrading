// LedgerTrading — dialogs: settings, first-run setup, convert, alerts, modify order, shortcuts.
import { $, esc, fmt, isNum, priceDecimals, VERSION, BASE_CCY, CURRENCIES } from "./core.js";
import { instrument, MARKETS, STOCK_MARKETS } from "./markets.js";
import { getQuote, rateToCad, keys } from "./data.js";
import { DEFAULT_FEES, ORDER_TYPES } from "./engine.js";
import { github } from "./github.js";
import { THEMES, applyTheme } from "./themes.js";
import { SOUND_EVENTS, play, configureSound } from "./sound.js";
import { app, DEFAULT_SETTINGS } from "./ctx.js";
import { modal, confirmBox, toast, topModal } from "./kit.js";

// ---------- convert currency ----------
export function openConvert(from = "CAD", to) {
  const S = app.engine.state;
  if (!to) to = from === "CAD" ? "USD" : "CAD";
  return modal({
    title: "Convert currency", width: 440,
    render(el, close) {
      const opts = sel => CURRENCIES.map(c => `<option ${c === sel ? "selected" : ""}>${c}</option>`).join("");
      el.innerHTML = `<div class="form">
        <div class="f-row two"><label>From<select id="cvFrom">${opts(from)}</select></label><label>To<select id="cvTo">${opts(to)}</select></label></div>
        <label>Amount<input id="cvAmt" inputmode="decimal" autocomplete="off" autofocus placeholder="0.00"></label>
        <div class="f-hint" id="cvAvail"></div>
        <div class="kv-table" id="cvQuote"></div>
        <div class="modal-actions"><button class="btn" data-c>Cancel</button><button class="btn primary" data-ok>Convert <kbd>↩</kbd></button></div></div>`;
      const g = s => el.querySelector(s);
      const upd = () => {
        const f = g("#cvFrom").value, t = g("#cvTo").value, a = parseFloat(g("#cvAmt").value);
        g("#cvAvail").innerHTML = `Available: <a href="#" id="cvMax">${fmt.num(Math.max(0, S.cash[f] || 0))} ${f}</a>`;
        g("#cvMax").onclick = e => { e.preventDefault(); g("#cvAmt").value = Math.max(0, S.cash[f] || 0).toFixed(2); upd(); };
        if (!(a > 0) || f === t) { g("#cvQuote").innerHTML = ""; return; }
        const q = app.engine.convertQuote(a, f, t);
        g("#cvQuote").innerHTML = `<div class="kv"><span>Rate</span><span>1 ${f} = ${fmt.num(q.mid, 4, 6)} ${t}</span></div>
          <div class="kv"><span>Fee (${app.settings.fees.convertPct}%)</span><span>${fmt.num(q.fee)} ${f}</span></div>
          <div class="kv"><span>You receive</span><span><b>${fmt.num(q.receive)} ${t}</b></span></div>`;
      };
      el.addEventListener("input", upd); el.addEventListener("change", upd); upd();
      const go = () => {
        const r = app.engine.convert(g("#cvAmt").value, g("#cvFrom").value, g("#cvTo").value);
        if (!r.ok) { toast(esc(r.error), { kind: "err", sound: "reject" }); return; }
        toast(`Converted ${fmt.num(r.pay)} ${g("#cvFrom").value} → ${fmt.num(r.receive)} ${g("#cvTo").value}`, { kind: "ok", sound: "fill" });
        close(true);
      };
      g("[data-ok]").onclick = go; g("[data-c]").onclick = () => close();
      el.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); go(); } });
    },
  });
}

// ---------- price alert ----------
export function openAlert(sym = app.symbol) {
  const inst = instrument(sym), q = getQuote(inst?.sym);
  return modal({
    title: "New price alert", width: 400,
    render(el, close) {
      const d = priceDecimals(q?.last, inst);
      el.innerHTML = `<div class="form">
        <label>Symbol<input id="alSym" value="${esc(inst?.sym || "")}" autocomplete="off" spellcheck="false"></label>
        <div class="f-row two"><label>When last price<select id="alOp"><option value=">">rises to or above</option><option value="<">falls to or below</option></select></label>
        <label>Price<input id="alPx" inputmode="decimal" autofocus value="${q ? q.last.toFixed(d) : ""}"></label></div>
        <div class="f-hint">${q ? `Last ${fmt.price(q.last, d)}` : ""}</div>
        <div class="modal-actions"><button class="btn" data-c>Cancel</button><button class="btn primary" data-ok>Create alert <kbd>↩</kbd></button></div></div>`;
      const g = s => el.querySelector(s);
      g("#alPx").addEventListener("input", () => { const v = parseFloat(g("#alPx").value); if (q && v) g("#alOp").value = v >= q.last ? ">" : "<"; });
      const go = () => {
        const i = instrument(g("#alSym").value), px = parseFloat(g("#alPx").value);
        if (!i || !(px > 0)) { toast("Enter a symbol and price", { kind: "err" }); return; }
        app.engine.addAlert(i.sym, g("#alOp").value, px);
        app.refreshPriorities();
        toast(`Alert set: ${i.sym} ${g("#alOp").value === ">" ? "≥" : "≤"} ${px}`, { kind: "ok" });
        close(true);
      };
      g("[data-ok]").onclick = go; g("[data-c]").onclick = () => close();
      el.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); go(); } });
    },
  });
}

// ---------- modify order ----------
export function openModify(id) {
  const o = app.engine.order(id); if (!o) return;
  const inst = instrument(o.sym);
  return modal({
    title: `Modify order #${o.id}`, width: 420,
    render(el, close) {
      const lim = o.type === "lmt" || o.type === "stplmt", stp = o.type === "stp" || o.type === "stplmt";
      el.innerHTML = `<div class="form">
        <div class="f-hint">${o.side.toUpperCase()} ${esc(o.sym)} · ${ORDER_TYPES[o.type]} · ${o.tif.toUpperCase()}</div>
        <label>Quantity<input id="mdQty" inputmode="decimal" value="${o.qty}" ${o.parent ? "" : ""}></label>
        ${lim ? `<label>Limit price<input id="mdLim" inputmode="decimal" value="${o.limit}"></label>` : ""}
        ${stp && o.status !== "triggered" ? `<label>Stop price<input id="mdStp" inputmode="decimal" value="${o.stop}"></label>` : ""}
        ${o.type === "trail" ? `<label>Trail by ${o.trailPct ? "(%)" : "(price)"}<input id="mdTr" inputmode="decimal" value="${o.trailAmt}"></label>` : ""}
        <label>Time in force<select id="mdTif"><option value="day" ${o.tif === "day" ? "selected" : ""}>Day</option><option value="gtc" ${o.tif === "gtc" ? "selected" : ""}>Good till cancelled</option></select></label>
        <div class="modal-actions"><button class="btn" data-c>Close</button><button class="btn primary" data-ok>Save changes <kbd>↩</kbd></button></div></div>`;
      const g = s => el.querySelector(s);
      const go = () => {
        const ch = { qty: +g("#mdQty").value, tif: g("#mdTif").value };
        if (g("#mdLim")) ch.limit = +g("#mdLim").value;
        if (g("#mdStp")) ch.stop = +g("#mdStp").value;
        if (g("#mdTr")) { ch.trailAmt = +g("#mdTr").value; ch.hwm = null; }
        if (inst.type !== "crypto" && !Number.isInteger(ch.qty)) { toast("Quantity must be a whole number", { kind: "err" }); return; }
        if (ch.tif === "gtc") ch.expires = null;
        const r = app.engine.modify(id, ch);
        if (!r.ok) { toast(esc(r.error), { kind: "err", sound: "reject" }); return; }
        toast(`Order #${id} modified`, { kind: "ok", sound: "placed" }); close(true);
      };
      g("[data-ok]").onclick = go; g("[data-c]").onclick = () => close();
      el.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); go(); } });
    },
  });
}

export function openWatchlistAdd(name = "", editing = false) {
  return modal({
    title: editing ? "Rename watchlist" : "New watchlist", width: 360,
    render(el, close) {
      el.innerHTML = `<div class="form"><label>Name<input id="wlName" value="${esc(name)}" autofocus maxlength="20"></label>
        <div class="modal-actions">${editing ? '<button class="btn danger" data-del>Delete list</button><span class="grow"></span>' : ""}<button class="btn" data-c>Cancel</button><button class="btn primary" data-ok>Save</button></div></div>`;
      const go = () => { const v = el.querySelector("#wlName").value.trim(); if (v) close(v); };
      el.querySelector("[data-ok]").onclick = go; el.querySelector("[data-c]").onclick = () => close();
      el.querySelector("[data-del]")?.addEventListener("click", () => close("__delete__"));
      el.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); go(); } });
    },
  });
}

// ---------- keyboard shortcuts ----------
export const SHORTCUTS = [
  ["General", [["⌘K  or  /", "Command bar"], ["⌘,", "Settings"], ["⌘/", "This list"], ["Esc", "Close dialog / leave field"], ["⌘1 – ⌘7", "Positions · Orders · Trades · Balances · Dividends · Activity · Alerts"]]],
  ["Trading", [["⌥B / ⌥S", "Buy / Sell side"], ["⌥M ⌥L ⌥T ⌥R", "Market · Limit · Stop · Trailing"], ["⌘↩", "Submit order"], ["⌥Q", "Jump to quantity"], ["⌥F", "Close position in current symbol"], ["⌥C", "Cancel all orders in current symbol"], ["↑ / ↓ in a field", "Step price or size (⇧ ×10)"]]],
  ["Market", [["↑ / ↓ on watchlist", "Move through symbols"], ["⌥W", "Add symbol to watchlist"], ["⌥1 – ⌥5", "Chart interval 1m · 5m · 15m · 1h · 1D"], ["⌥A", "New price alert"], ["⌥X", "Convert currency"]]],
];
export const COMMANDS = [
  ["AAPL  ·  SHOP.TO  ·  VOD.L  ·  SAP.DE  ·  MC.PA  ·  ASML.AS", "Load a symbol (suffix sets the exchange)"],
  ["BTC-USD  ·  EUR/USD  ·  USDCAD", "Crypto and currency pairs"],
  ["B 100 AAPL", "Market buy 100 AAPL"],
  ["S 50 @ 212.40", "Sell 50 of the current symbol, limit 212.40"],
  ["B 10 SHOP.TO LMT 180 GTC", "Limit order, good till cancelled"],
  ["S 100 STP 95  ·  S 100 STPLMT 95 94.5", "Stop / stop-limit"],
  ["S 100 TRAIL 3%  ·  S 100 TRAIL 1.50", "Trailing stop by percent or price"],
  ["B 10 TSLA @ 240 TP 260 SL 230", "Bracket order with take-profit and stop-loss"],
  ["B 100 AAPL @ 199 EXT", "US extended hours (limit orders only)"],
  ["CLOSE  ·  CLOSE AAPL", "Market-close a position"],
  ["CXL 1042  ·  CXL AAPL  ·  CXL ALL", "Cancel orders"],
  ["CONV 5000 CAD USD", "Convert currency"],
  ["ALERT AAPL > 220", "Price alert"],
  ["THEME paper", "Switch theme"],
];
export function openHelp() {
  return modal({
    title: "Keyboard shortcuts and commands", width: 760,
    render(el) {
      el.innerHTML = `<div class="help-grid">${SHORTCUTS.map(([g, rows]) => `<div><div class="help-h">${g}</div>${rows.map(([k, v]) => `<div class="kv"><span><kbd>${esc(k)}</kbd></span><span>${esc(v)}</span></div>`).join("")}</div>`).join("")}</div>
        <div class="help-h">Command bar</div><div class="help-cmds">${COMMANDS.map(([k, v]) => `<div class="kv"><span class="mono">${esc(k)}</span><span>${esc(v)}</span></div>`).join("")}</div>`;
    },
  });
}

// ---------- settings ----------
const SECTIONS = [["account", "Account"], ["trading", "Trading"], ["data", "Market data"], ["github", "GitHub"], ["fees", "Fees"], ["look", "Appearance"], ["sound", "Sounds"], ["about", "About"]];

export function openSettings(section = "account") {
  return modal({
    title: "Settings", width: 820, cls: "settings",
    render(el, close) {
      el.innerHTML = `<div class="set-wrap"><nav class="set-nav">${SECTIONS.map(([k, v]) => `<button data-s="${k}">${v}</button>`).join("")}</nav><div class="set-body" id="setBody"></div></div>`;
      const show = s => { section = s; el.querySelectorAll(".set-nav button").forEach(b => b.classList.toggle("on", b.dataset.s === s)); renderSection(el.querySelector("#setBody"), s, close); };
      el.querySelector(".set-nav").onclick = e => { const b = e.target.closest("[data-s]"); if (b) show(b.dataset.s); };
      show(section);
    },
  });
}

function renderSection(el, s, close) {
  const S = app.settings, E = app.engine;
  const save = () => app.saveSettings();
  if (s === "account") {
    const st = E.state, M = E.metrics();
    el.innerHTML = `<h3>Account</h3>
      <div class="kv-table"><div class="kv"><span>Type</span><span>${st.type === "margin" ? "Margin" : "Cash"}</span></div>
      <div class="kv"><span>Opened</span><span>${fmt.dateTime(st.created)} with ${fmt.money(st.startCash)}</span></div>
      <div class="kv"><span>Net liquidation</span><span>${fmt.money(M.equity)}</span></div>
      <div class="kv"><span>Total return</span><span class="${M.totalPnl >= 0 ? "up" : "down"}">${fmt.signed(M.totalPnl)} (${fmt.pct(M.totalPct)})</span></div>
      <div class="kv"><span>Trades</span><span>${st.fills.length}</span></div></div>
      <h4>Start a new account</h4>
      <p class="f-hint">Closes everything and starts again with the amount you choose. Your old account stays in your GitHub repository's history.</p>
      <div class="form"><div class="f-row two"><label>Starting cash (CAD)<input id="rsCash" inputmode="decimal" value="${st.startCash}"></label>
        <label>Account type<select id="rsType"><option value="margin" ${st.type === "margin" ? "selected" : ""}>Margin (shorting, leverage)</option><option value="cash" ${st.type === "cash" ? "selected" : ""}>Cash</option></select></label></div>
        <div class="preset" id="rsPre">${[10000, 25000, 50000, 100000, 250000, 1000000].map(v => `<button data-v="${v}">${fmt.compact(v)}</button>`).join("")}</div>
        <div><button class="btn danger" id="rsGo">Reset account…</button></div></div>`;
    el.querySelector("#rsPre").onclick = e => { const b = e.target.closest("[data-v]"); if (b) el.querySelector("#rsCash").value = b.dataset.v; };
    el.querySelector("#rsGo").onclick = async () => {
      const cash = parseFloat(el.querySelector("#rsCash").value), type = el.querySelector("#rsType").value;
      if (!(cash >= 100)) { toast("Starting cash must be at least C$100", { kind: "err" }); return; }
      if (await confirmBox({ title: "Reset account", html: `Close all positions and orders and start a new <b>${type}</b> account with <b>${fmt.money(cash)}</b>?`, ok: "Reset", danger: true })) {
        E.reset({ cash, type }); toast("New account opened", { kind: "ok" }); renderSection(el, s, close);
      }
    };
  }
  if (s === "trading") {
    el.innerHTML = `<h3>Trading</h3><div class="form">
      <label class="chk"><input type="checkbox" id="stConfirm" ${S.confirmOrders ? "checked" : ""}> Confirm every order before sending</label>
      <label>When an order needs a currency you don't hold<select id="stConv">
        <option value="auto" ${S.autoConvert === "auto" ? "selected" : ""}>Convert from CAD automatically</option>
        <option value="ask" ${S.autoConvert === "ask" ? "selected" : ""}>Ask me first</option>
        <option value="never" ${S.autoConvert === "never" ? "selected" : ""}>Never convert (margin accounts borrow the currency)</option></select></label>
      <label class="chk"><input type="checkbox" id="stDrip" ${S.drip ? "checked" : ""}> Reinvest dividends (buys whole shares with each payment, no commission)</label>
      <h4>Default order size</h4>
      <div class="f-row three"><label>Stocks (shares)<input id="dqS" inputmode="decimal" value="${S.defaultQty.stock}"></label>
      <label>Crypto (coins)<input id="dqC" inputmode="decimal" value="${S.defaultQty.crypto}"></label>
      <label>Currency (units)<input id="dqF" inputmode="decimal" value="${S.defaultQty.fx}"></label></div>
      <h4>How orders execute</h4>
      <ul class="f-list"><li>Buys fill at the ask and sells at the bid. For crypto these are Coinbase's live best prices; for stocks and currencies the spread is estimated from the last trade (marked “est.”).</li>
      <li>Orders only execute while their exchange is open. US limit orders can use pre-market (04:00) and after-hours (to 20:00) sessions.</li>
      <li>Day orders expire at the close. GTC orders stay until cancelled.</li>
      <li>When you reopen the app, orders that would have triggered while it was closed are filled from price history at the price they would have received.</li>
      <li>Margin: 50% initial and 30% maintenance for stocks above $5; crypto isn't marginable and can't be shorted. Positions are sold automatically if equity falls below 80% of maintenance or a margin call lasts 24 hours.</li></ul></div>`;
    el.querySelector("#stConfirm").onchange = e => { S.confirmOrders = e.target.checked; save(); };
    el.querySelector("#stConv").onchange = e => { S.autoConvert = e.target.value; save(); };
    el.querySelector("#stDrip").onchange = e => { S.drip = e.target.checked; save(); };
    for (const [id, k] of [["#dqS", "stock"], ["#dqC", "crypto"], ["#dqF", "fx"]]) el.querySelector(id).onchange = e => { const v = parseFloat(e.target.value); if (v > 0) { S.defaultQty[k] = v; save(); } };
  }
  if (s === "data") {
    el.innerHTML = `<h3>Market data</h3>
      <p class="f-hint">Keys are stored only on this iPad, never in your GitHub repository. Crypto works without any key.</p>
      <div class="form">
        <label>Finnhub API key <span class="dim">— live US stocks and currency pairs, quotes for other exchanges</span>
          <input id="kFh" type="password" autocomplete="off" spellcheck="false" value="${esc(keys.finnhub)}" placeholder="Paste key"></label>
        <div class="f-hint">Free key at finnhub.io → Get free API key. Limit: 60 requests a minute.</div>
        <label>Twelve Data API key <span class="dim">— charts for stocks and currencies, backup quotes</span>
          <input id="kTd" type="password" autocomplete="off" spellcheck="false" value="${esc(keys.twelve)}" placeholder="Paste key"></label>
        <div class="f-hint">Free key at twelvedata.com → Sign up. Limit: 8 requests a minute and 800 a day; the app spaces requests out to stay inside it.</div>
        <label>Alpha Vantage API key <span class="dim">— dividends</span>
          <input id="kAv" type="password" autocomplete="off" spellcheck="false" value="${esc(keys.alpha)}" placeholder="Paste key"></label>
        <div class="f-hint">Free key at alphavantage.co → Get free API key. Limit: 25 requests a day; each stock you hold or recently traded is checked every three days.</div>
        <div><button class="btn primary" id="kSave">Save keys</button></div>
        <h4>Coverage on free plans</h4>
        <table class="grid compact"><thead><tr><th>Market</th><th>Live price</th><th>Chart</th><th>Notes</th></tr></thead><tbody>
          <tr><td>Crypto</td><td>Coinbase (live bid/ask)</td><td>Coinbase</td><td>No key needed</td></tr>
          <tr><td>US stocks</td><td>Finnhub (live trades)</td><td>Twelve Data</td><td>Bid/ask estimated from the last trade</td></tr>
          <tr><td>TSX · LSE · Xetra · Euronext</td><td>Finnhub or Twelve Data</td><td>Twelve Data if your plan includes it</td><td>Delayed about 15 minutes; some free plans don't include these exchanges</td></tr>
          <tr><td>Currency pairs</td><td>Finnhub (OANDA)</td><td>Twelve Data</td><td>ECB daily rate is used only to value balances until a live rate arrives</td></tr>
          <tr><td>Dividends</td><td colspan="2">Alpha Vantage</td><td>Best coverage for US stocks; other exchanges where available</td></tr>
        </tbody></table></div>`;
    el.querySelector("#kSave").onclick = () => { keys.set("finnhub", el.querySelector("#kFh").value); keys.set("twelve", el.querySelector("#kTd").value); keys.set("alpha", el.querySelector("#kAv").value); toast("Market data keys saved", { kind: "ok" }); app.refreshPriorities(); };
  }
  if (s === "github") renderGithub(el);
  if (s === "fees") {
    const F = S.fees;
    const num = (id, v, step = "0.01") => `<input id="${id}" type="number" step="${step}" min="0" value="${v}">`;
    el.innerHTML = `<h3>Fees</h3><p class="f-hint">Modelled on a typical Canadian discount broker. Commissions are charged in the trade's currency.</p>
      <div class="form"><table class="grid compact"><thead><tr><th>Exchange</th><th>Per trade</th><th>Per share</th><th>Minimum</th></tr></thead><tbody>
      ${STOCK_MARKETS.map(m => `<tr><td>${MARKETS[m].name} <span class="dim">${MARKETS[m].ccy}</span></td><td>${num("fs_" + m + "_flat", F.stock[m].flat)}</td><td>${num("fs_" + m + "_perShare", F.stock[m].perShare, "0.0001")}</td><td>${num("fs_" + m + "_min", F.stock[m].min)}</td></tr>`).join("")}
      </tbody></table>
      <div class="f-row three">
        <label>Crypto (% of trade)${num("f_cryptoPct", F.cryptoPct)}</label>
        <label>Currency pairs (%)${num("f_fxPct", F.fxPct, "0.001")}</label>
        <label>Currency pair minimum (CAD)${num("f_fxMin", F.fxMin)}</label>
        <label>Currency conversion (%)${num("f_convertPct", F.convertPct)}</label>
        <label>Margin interest (% a year)${num("f_marginRate", F.marginRate)}</label>
        <label>Short borrow fee (% a year)${num("f_borrowRate", F.borrowRate)}</label>
        <label>UK stamp duty on buys (%)${num("f_ukStampPct", F.ukStampPct)}</label>
        <label>French transaction tax on buys (%)${num("f_frFttPct", F.frFttPct)}</label>
        <label>SEC fee on US sales ($ per $1M)${num("f_usSecPerMillion", F.usSecPerMillion)}</label>
        <label>FINRA TAF per share sold${num("f_finraTafPerShare", F.finraTafPerShare, "0.000001")}</label>
        <label>FINRA TAF maximum ($)${num("f_finraTafMax", F.finraTafMax)}</label>
      </div>
      <h4>Dividend withholding tax</h4>
      <p class="f-hint">Tax taken at source from dividends before they reach you, at the rates a Canadian resident pays. Short positions are charged the full dividend.</p>
      <div class="f-row three">${STOCK_MARKETS.map(m => `<label>${MARKETS[m].short} (%)${num("fw_" + m, F.whtPct?.[m] ?? 0, "0.001")}</label>`).join("")}</div>
      <label>Borrow fee overrides <span class="dim">— one per line, e.g. GME 25</span><textarea id="f_bo" rows="3">${Object.entries(F.borrowOverrides || {}).map(([k, v]) => `${k} ${v}`).join("\n")}</textarea></label>
      <div><button class="btn" id="fReset">Restore defaults</button></div></div>`;
    el.addEventListener("change", e => {
      const id = e.target.id;
      if (id.startsWith("fs_")) { const [, m, k] = id.split("_"); F.stock[m][k] = parseFloat(e.target.value) || 0; }
      else if (id.startsWith("fw_")) { F.whtPct = { ...(F.whtPct || {}), [id.slice(3)]: parseFloat(e.target.value) || 0 }; }
      else if (id === "f_bo") { F.borrowOverrides = Object.fromEntries(e.target.value.split("\n").map(l => l.trim().split(/\s+/)).filter(p => p.length === 2 && +p[1] >= 0).map(([k, v]) => [instrument(k)?.sym || k.toUpperCase(), +v])); }
      else if (id.startsWith("f_")) F[id.slice(2)] = parseFloat(e.target.value) || 0;
      save();
    });
    el.querySelector("#fReset").onclick = () => { S.fees = structuredClone(DEFAULT_FEES); save(); renderSection(el, s, close); };
  }
  if (s === "look") {
    const card = (id, t) => `<button class="theme-card ${S.theme === id ? "on" : ""}" data-t="${id}" style="--c-bg:${t.bg};--c-panel:${t.panel};--c-line:${t.line};--c-text:${t.text};--c-acc:${t.accent};--c-up:${t.up};--c-down:${t.down}">
      <div class="tc-prev"><i class="a"></i><i class="b"></i><i class="u"></i><i class="d"></i></div><span>${t.name}</span></button>`;
    const grp = mode => Object.entries(THEMES).filter(([, t]) => t.mode === mode).map(([id, t]) => card(id, t)).join("");
    el.innerHTML = `<h3>Appearance</h3><h4>Dark</h4><div class="theme-grid">${grp("dark")}</div><h4>Light</h4><div class="theme-grid">${grp("light")}</div>`;
    el.onclick = e => { const b = e.target.closest("[data-t]"); if (!b) return; S.theme = b.dataset.t; save(); app.applyTheme(); el.querySelectorAll(".theme-card").forEach(c => c.classList.toggle("on", c === b)); };
  }
  if (s === "sound") {
    const so = S.sound;
    el.innerHTML = `<h3>Sounds</h3><div class="form">
      <label class="chk"><input type="checkbox" id="snOn" ${so.enabled ? "checked" : ""}> Play sounds</label>
      <label>Volume<input type="range" id="snVol" min="0" max="1" step="0.05" value="${so.volume}"></label>
      <div class="snd-list">${Object.entries(SOUND_EVENTS).map(([k, v]) => `<div class="snd-row"><label class="chk"><input type="checkbox" data-ev="${k}" ${so.events[k] !== false && (k !== "ui" || so.events.ui) ? "checked" : ""}> ${v}</label><button class="btn xs" data-play="${k}">▶ Preview</button></div>`).join("")}</div></div>`;
    const apply = () => { configureSound(so); save(); };
    el.querySelector("#snOn").onchange = e => { so.enabled = e.target.checked; apply(); };
    el.querySelector("#snVol").oninput = e => { so.volume = +e.target.value; apply(); };
    el.querySelectorAll("[data-ev]").forEach(c => c.onchange = () => { so.events[c.dataset.ev] = c.checked; apply(); });
    el.querySelectorAll("[data-play]").forEach(b => b.onclick = () => { const was = so.events[b.dataset.play]; so.events[b.dataset.play] = true; const en = so.enabled; so.enabled = true; configureSound(so); play(b.dataset.play); so.events[b.dataset.play] = was; so.enabled = en; configureSound(so); });
  }
  if (s === "about") {
    el.innerHTML = `<h3>LedgerTrading ${VERSION}</h3>
      <p>A paper trading terminal: real market prices, pretend money. Nothing here places real trades.</p>
      <ul class="f-list"><li>Your account is stored on this iPad and, when linked, as readable files in your GitHub repository: <code>account.json</code>, <code>settings.json</code>, <code>fills.csv</code>, <code>dividends.csv</code> and a <code>README.md</code> summary.</li>
      <li>Market data keys and your GitHub access key stay on this device.</li>
      <li>Holidays and trading hours are built in for 2026–2027.</li>
      <li>Not included: options, stock splits and other corporate actions, partial fills and order book depth.</li></ul>
      <div class="form"><div class="f-row two"><button class="btn" id="abExport">Download account backup</button><button class="btn" id="abImport">Restore from backup…</button></div></div>`;
    el.querySelector("#abExport").onclick = () => {
      const blob = new Blob([JSON.stringify({ account: E.state, settings: S }, null, 2)], { type: "application/json" });
      const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "ledgertrading-backup.json"; a.click();
    };
    el.querySelector("#abImport").onclick = () => {
      const inp = document.createElement("input"); inp.type = "file"; inp.accept = "application/json,.json";
      inp.onchange = async () => {
        try {
          const d = JSON.parse(await inp.files[0].text());
          if (!d.account?.cash) throw new Error("Not a LedgerTrading backup");
          if (await confirmBox({ title: "Restore backup", html: "Replace the current account with this backup?", ok: "Restore", danger: true })) { E.load(d.account); if (d.settings) { Object.assign(S, d.settings); save(); } app.saveAccount(true); toast("Backup restored", { kind: "ok" }); }
        } catch (e) { toast(esc(e.message), { kind: "err" }); }
      };
      inp.click();
    };
  }
}

function renderGithub(el) {
  const c = github.cfg, linked = github.ready();
  el.innerHTML = `<h3>GitHub</h3>
    <p class="f-hint">Your account is saved as files in a GitHub repository you own, one commit per change. The app also keeps a copy on this iPad, so it works offline and syncs when you're back online.</p>
    ${linked ? `<div class="kv-table"><div class="kv"><span>Repository</span><span><b>${esc(c.owner)}/${esc(c.repo)}</b> <span class="dim">${esc(c.branch)} · ${c.visibility || ""}</span></span></div>
      <div class="kv"><span>Status</span><span>${esc(github.state.status)}${github.state.info ? " — " + esc(github.state.info) : ""}</span></div></div>
      <div class="form"><div class="f-row two"><button class="btn" id="ghSync">Sync now</button><button class="btn danger" id="ghUnlink">Unlink</button></div></div>` : ""}
    <div class="form">
      <label>Access key<input id="ghTok" type="password" autocomplete="off" spellcheck="false" placeholder="github_pat_…" value="${esc(c.token || "")}"></label>
      <label>Repository<input id="ghRepo" list="ghRepos" autocomplete="off" spellcheck="false" placeholder="owner/LedgerTrading-data" value="${c.owner ? esc(c.owner + "/" + c.repo) : ""}"><datalist id="ghRepos"></datalist></label>
      <label>Branch <span class="dim">— leave empty for the default branch</span><input id="ghBranch" autocomplete="off" spellcheck="false" value="${esc(c.branch || "")}"></label>
      <div class="f-row two"><button class="btn primary" id="ghLink">${linked ? "Re-link" : "Link repository"}</button><button class="btn" id="ghCreate">Create repository…</button></div>
      <details class="f-help"><summary>How to make an access key</summary><ol>
        <li>On github.com open <b>Settings → Developer settings → Personal access tokens → Fine-grained tokens</b> and choose <b>Generate new token</b>.</li>
        <li>Under <b>Repository access</b> choose <b>Only select repositories</b> and pick your data repository (for example LedgerTrading-data).</li>
        <li>Under <b>Repository permissions</b> set <b>Contents</b> to <b>Read and write</b>.</li>
        <li>To let the app create the repository for you, choose <b>All repositories</b> and also set <b>Administration</b> to <b>Read and write</b>. You can narrow the key afterwards.</li>
        <li>Generate the key, copy it (it starts with <code>github_pat_</code>) and paste it above.</li></ol></details>
    </div>`;
  const g = s => el.querySelector(s);
  g("#ghTok").addEventListener("change", async () => {
    const list = await github.listRepos(g("#ghTok").value.trim());
    g("#ghRepos").innerHTML = list.map(r => `<option value="${esc(r)}">`).join("");
  });
  g("#ghLink").onclick = async () => {
    try {
      const cfg = await github.link({ token: g("#ghTok").value, repo: g("#ghRepo").value, branch: g("#ghBranch").value });
      toast(`Linked ${esc(cfg.owner)}/${esc(cfg.repo)}`, { kind: "ok" });
      await app.afterLink();
      renderGithub(el);
    } catch (e) { toast(esc(e.message), { kind: "err", title: "Couldn't link" }); }
  };
  g("#ghCreate").onclick = async () => {
    const tok = g("#ghTok").value.trim();
    if (!tok) { toast("Paste an access key first", { kind: "err" }); return; }
    const res = await modal({
      title: "Create data repository", width: 400,
      render(m, close) {
        m.innerHTML = `<div class="form"><label>Name<input id="crName" value="LedgerTrading-data" autofocus></label>
          <label>Visibility<select id="crVis"><option value="public" selected>Public — anyone can see your trades and balances</option><option value="private">Private</option></select></label>
          <div class="modal-actions"><button class="btn" data-c>Cancel</button><button class="btn primary" data-ok>Create</button></div></div>`;
        m.querySelector("[data-c]").onclick = () => close();
        m.querySelector("[data-ok]").onclick = () => close({ name: m.querySelector("#crName").value.trim(), priv: m.querySelector("#crVis").value === "private" });
      },
    });
    if (!res?.name) return;
    try {
      const full = await github.createRepo(tok, res.name, res.priv);
      g("#ghRepo").value = full;
      toast(`Created ${esc(full)}`, { kind: "ok" });
      g("#ghLink").click();
    } catch (e) {
      toast(esc(e.message) + (e.status === 403 ? "<br>The key needs Administration: Read and write on All repositories, or create the repository on github.com." : ""), { kind: "err", title: "Couldn't create repository", ms: 9000 });
    }
  };
  g("#ghSync")?.addEventListener("click", () => app.saveAccount(true));
  g("#ghUnlink")?.addEventListener("click", async () => { if (await confirmBox({ title: "Unlink GitHub", html: "Stop syncing? Your account stays on this iPad and in the repository.", ok: "Unlink", danger: true })) { github.unlink(); renderGithub(el); } });
}

// ---------- first run ----------
export function openOnboarding() {
  return modal({
    title: "Welcome to LedgerTrading", width: 600, cls: "onboard",
    render(el, close) {
      let step = 0, cash = 100000, type = "margin";
      const draw = () => {
        el.innerHTML = [
          `<div class="ob-step"><div class="ob-hero"><div class="logo-mark big"></div><div><h2>LedgerTrading</h2><p class="dim">A professional paper trading terminal. Real market prices, pretend money.</p></div></div>
            <div class="form"><label>Starting cash (CAD)<input id="obCash" inputmode="decimal" value="${cash}" autofocus></label>
            <div class="preset" id="obPre">${[10000, 25000, 50000, 100000, 250000, 1000000].map(v => `<button data-v="${v}" class="${v === cash ? "on" : ""}">${fmt.money(v, "CAD", 0)}</button>`).join("")}</div>
            <label>Account type</label><div class="ob-types">
              <button data-type="margin" class="${type === "margin" ? "on" : ""}"><b>Margin</b><span>Short selling, leverage up to 2:1 on stocks, margin interest and margin calls.</span></button>
              <button data-type="cash" class="${type === "cash" ? "on" : ""}"><b>Cash</b><span>Buy only with the money you have. No shorting, no borrowing.</span></button></div></div>`,
          `<div class="ob-step"><h3>Market data</h3><p class="f-hint">Crypto works straight away. For stocks and currency pairs, add free keys (you can do this later in Settings → Market data). Keys stay on this iPad.</p>
            <div class="form"><label>Finnhub API key <span class="dim">— finnhub.io</span><input id="obFh" type="password" autocomplete="off" value="${esc(keys.finnhub)}"></label>
            <label>Twelve Data API key <span class="dim">— twelvedata.com</span><input id="obTd" type="password" autocomplete="off" value="${esc(keys.twelve)}"></label>
            <label>Alpha Vantage API key <span class="dim">— alphavantage.co, for dividends</span><input id="obAv" type="password" autocomplete="off" value="${esc(keys.alpha)}"></label>
            <p class="f-hint">Prices for Toronto, London and European exchanges are delayed about 15 minutes on free plans and are marked “Delayed”.</p></div></div>`,
          `<div class="ob-step"><h3>Save to GitHub</h3><p class="f-hint">Link a repository to keep your account as files on GitHub. You can skip this and link later in Settings → GitHub.</p><div id="obGh"></div></div>`,
        ][step] + `<div class="modal-actions">${step ? '<button class="btn" data-back>Back</button>' : ""}<span class="grow"></span>
          ${step === 2 ? '<button class="btn" data-skip>Skip for now</button>' : ""}<button class="btn primary" data-next>${step === 2 ? "Open terminal" : "Continue"}</button></div>`;
        const g = s => el.querySelector(s);
        if (step === 0) {
          g("#obPre").onclick = e => { const b = e.target.closest("[data-v]"); if (b) { cash = +b.dataset.v; draw(); } };
          g("#obCash").oninput = e => { cash = parseFloat(e.target.value) || 0; };
          el.querySelectorAll("[data-type]").forEach(b => b.onclick = () => { type = b.dataset.type; draw(); });
        }
        if (step === 2) renderGithub(g("#obGh"));
        g("[data-back]")?.addEventListener("click", () => { step--; draw(); });
        g("[data-skip]")?.addEventListener("click", () => finish());
        g("[data-next]").onclick = () => {
          if (step === 0) { if (!(cash >= 100)) { toast("Starting cash must be at least C$100", { kind: "err" }); return; } }
          if (step === 1) { keys.set("finnhub", g("#obFh").value); keys.set("twelve", g("#obTd").value); keys.set("alpha", g("#obAv").value); }
          if (step < 2) { step++; draw(); } else finish();
        };
      };
      const finish = () => close({ cash, type });
      draw();
    },
  });
}

export async function resolveConflict(remote) {
  const M = app.engine.metrics();
  const r = await modal({
    title: "Account changed on GitHub", width: 480,
    render(el, close) {
      el.innerHTML = `<p>The account in your repository was changed somewhere else since this iPad last synced.</p>
        <div class="kv-table"><div class="kv"><span>This iPad</span><span>updated ${fmt.dateTime(app.engine.state.updated)} · ${app.engine.state.fills.length} trades · ${fmt.money(M.equity)}</span></div>
        <div class="kv"><span>GitHub</span><span>${remote ? `updated ${fmt.dateTime(remote.updated)} · ${remote.fills?.length || 0} trades` : "no account file"}</span></div></div>
        <div class="modal-actions"><button class="btn" data-r>Use GitHub's</button><button class="btn primary" data-l>Keep this iPad's</button></div>`;
      el.querySelector("[data-r]").onclick = () => close("remote");
      el.querySelector("[data-l]").onclick = () => close("local");
    },
  });
  if (r === "remote" && remote) { app.engine.load(remote); app.saveAccount(false); }
  return r || "local";
}
export { DEFAULT_SETTINGS, topModal };
