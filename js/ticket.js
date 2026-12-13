// LedgerTrading — quote panel and order ticket.
import { $, esc, fmt, isNum, priceDecimals, throttle, CCY_SIGN } from "./core.js";
import { instrument, MARKETS, session } from "./markets.js";
import { getQuote, rateToCad, dividendInfo } from "./data.js";
import { ORDER_TYPES } from "./engine.js";
import { app } from "./ctx.js";
import { confirmBox, toast } from "./kit.js";
import { play } from "./sound.js";

export const T = {
  sym: null, side: "buy", qty: "", type: "lmt", limit: "", stop: "", trailAmt: "", trailPct: true,
  tif: "day", ext: false, tpOn: false, tp: "", slOn: false, sl: "", touchedQty: false,
};

const unitName = inst => inst.type === "fx" ? inst.base : inst.type === "crypto" ? inst.base : "shares";

export function mountTicket() {
  const el = $("#ticket");
  el.innerHTML = `
    <div class="panel-head"><span class="ph-title">Order entry</span><span class="ph-sub" id="tkSym"></span></div>
    <div class="tk-body">
      <div class="seg side" id="tkSide">
        <button data-side="buy" class="buy">Buy <kbd>⌥B</kbd></button>
        <button data-side="sell" class="sell">Sell <kbd>⌥S</kbd></button>
      </div>
      <div class="tk-row"><label>Quantity <span class="tk-unit" id="tkUnit"></span></label>
        <div class="tk-qty"><input id="tkQty" inputmode="decimal" autocomplete="off" spellcheck="false">
        <div class="tk-quick" id="tkQuick"></div></div></div>
      <div class="tk-row"><label>Order type</label>
        <select id="tkType">${Object.entries(ORDER_TYPES).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></div>
      <div class="tk-row tk-price" data-for="stp stplmt"><label>Stop price</label><div class="px-input"><input id="tkStop" inputmode="decimal" autocomplete="off"><span class="px-ccy"></span></div></div>
      <div class="tk-row tk-price" data-for="lmt stplmt"><label>Limit price</label><div class="px-input"><input id="tkLimit" inputmode="decimal" autocomplete="off"><span class="px-ccy"></span></div>
        <div class="tk-nudge"><button data-nudge="bid">Bid</button><button data-nudge="mid">Mid</button><button data-nudge="ask">Ask</button><button data-nudge="last">Last</button></div></div>
      <div class="tk-row tk-price" data-for="trail"><label>Trail by</label><div class="px-input"><input id="tkTrail" inputmode="decimal" autocomplete="off">
        <div class="seg mini" id="tkTrailUnit"><button data-u="pct">%</button><button data-u="amt">Price</button></div></div></div>
      <div class="tk-row two">
        <div><label>Time in force</label><div class="seg mini" id="tkTif"><button data-tif="day">Day</button><button data-tif="gtc">GTC</button></div></div>
        <label class="chk" id="tkExtWrap"><input type="checkbox" id="tkExt"> Extended hours</label>
      </div>
      <div class="tk-attach">
        <div class="tk-attach-row"><label class="chk"><input type="checkbox" id="tkTpOn"> Take profit</label><div class="px-input"><input id="tkTp" inputmode="decimal" autocomplete="off"><span class="px-ccy"></span></div></div>
        <div class="tk-attach-row"><label class="chk"><input type="checkbox" id="tkSlOn"> Stop loss</label><div class="px-input"><input id="tkSl" inputmode="decimal" autocomplete="off"><span class="px-ccy"></span></div></div>
      </div>
      <div class="tk-summary" id="tkSummary"></div>
      <div class="tk-msgs" id="tkMsgs"></div>
      <button class="tk-submit buy" id="tkSubmit">—</button>
      <div class="tk-foot"><span><kbd>⌘</kbd><kbd>↩</kbd> submit</span><span><kbd>⌥M</kbd> market <kbd>⌥L</kbd> limit <kbd>⌥T</kbd> stop</span></div>
    </div>`;

  const q = sel => el.querySelector(sel);
  q("#tkSide").onclick = e => { const b = e.target.closest("[data-side]"); if (b) setSide(b.dataset.side); };
  q("#tkType").onchange = e => setType(e.target.value);
  q("#tkTif").onclick = e => { const b = e.target.closest("[data-tif]"); if (b) { T.tif = b.dataset.tif; sync(); } };
  q("#tkTrailUnit").onclick = e => { const b = e.target.closest("[data-u]"); if (b) { T.trailPct = b.dataset.u === "pct"; sync(); } };
  const bind = (id, key, cb) => q(id).addEventListener("input", e => { T[key] = e.target.value; cb?.(); update(); });
  bind("#tkQty", "qty", () => { T.touchedQty = true; });
  bind("#tkLimit", "limit"); bind("#tkStop", "stop"); bind("#tkTrail", "trailAmt"); bind("#tkTp", "tp"); bind("#tkSl", "sl");
  q("#tkExt").onchange = e => { T.ext = e.target.checked; if (T.ext && T.type !== "lmt") setType("lmt"); update(); };
  q("#tkTpOn").onchange = e => { T.tpOn = e.target.checked; if (T.tpOn && !T.tp) seedExit("tp"); sync(); };
  q("#tkSlOn").onchange = e => { T.slOn = e.target.checked; if (T.slOn && !T.sl) seedExit("sl"); sync(); };
  q("#tkNudge, .tk-nudge").onclick = e => {
    const b = e.target.closest("[data-nudge]"); if (!b) return;
    const qt = getQuote(T.sym); if (!qt) return;
    const inst = instrument(T.sym), d = priceDecimals(qt.last, inst);
    const v = { bid: qt.bid, ask: qt.ask, last: qt.last, mid: (qt.bid + qt.ask) / 2 }[b.dataset.nudge];
    T.limit = v.toFixed(d); sync();
  };
  q("#tkQuick").onclick = e => {
    const b = e.target.closest("[data-q]"); if (!b) return;
    T.touchedQty = true;
    if (b.dataset.q === "max") T.qty = String(maxQty());
    else if (b.dataset.q === "pos") T.qty = String(Math.abs(app.engine.state.pos[T.sym]?.qty || 0));
    else T.qty = b.dataset.q;
    sync();
  };
  q("#tkSubmit").onclick = () => submit();
  for (const inp of el.querySelectorAll("input[inputmode=decimal]")) {
    inp.addEventListener("keydown", e => {
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      e.preventDefault();
      const inst = instrument(T.sym); const cur = parseFloat(inp.value) || 0;
      const isQty = inp.id === "tkQty";
      const step = isQty ? (inst.type === "crypto" ? 0.01 : inst.type === "fx" ? 1000 : 1) * (e.shiftKey ? 10 : 1)
        : (inst.type === "fx" ? inst.pip : (cur < 1 ? 0.0001 : 0.01)) * (e.shiftKey ? 10 : 1);
      const d = isQty ? (inst.type === "crypto" ? 4 : 0) : priceDecimals(cur, inst);
      inp.value = Math.max(0, cur + (e.key === "ArrowUp" ? step : -step)).toFixed(d);
      inp.dispatchEvent(new Event("input"));
    });
  }
}

function seedExit(which) {
  const qt = getQuote(T.sym); if (!qt) return;
  const inst = instrument(T.sym), d = priceDecimals(qt.last, inst);
  const base = parseFloat(T.limit) || qt.last;
  const up = T.side === "buy" ? 1 : -1;
  if (which === "tp") T.tp = (base * (1 + 0.05 * up)).toFixed(d);
  else T.sl = (base * (1 - 0.03 * up)).toFixed(d);
}

function maxQty() {
  const inst = instrument(T.sym), qt = getQuote(T.sym);
  if (!qt) return 0;
  const M = app.engine.metrics();
  const px = (T.type === "lmt" || T.type === "stplmt") && parseFloat(T.limit) ? parseFloat(T.limit) : (T.side === "buy" ? qt.ask : qt.bid);
  const r = rateToCad(inst.type === "fx" ? inst.quote : inst.ccy);
  const cad = M.buyingPower * (app.engine.state.type === "cash" ? 1 / (1 + app.settings.fees.convertPct / 100) : 1) * 0.995;
  let q = cad / (px * r);
  if (inst.type === "fx" && app.engine.state.type === "margin") q = M.excess / (px * r * 0.0333) * 0.98;
  if (T.side === "sell" && app.engine.state.type === "cash") q = Math.max(0, app.engine.state.pos[T.sym]?.qty || 0);
  return inst.type === "crypto" ? Math.floor(q * 1e4) / 1e4 : Math.max(0, Math.floor(q - (inst.type === "stock" ? 1 : 0)));
}

export function setSide(s) { T.side = s; T.tp = T.sl = ""; if (T.tpOn) seedExit("tp"); if (T.slOn) seedExit("sl"); sync(); play("ui"); }
export function setType(t) {
  T.type = t;
  const qt = getQuote(T.sym);
  if (qt && (t === "lmt" || t === "stplmt") && !T.limit) T.limit = (T.side === "buy" ? qt.bid : qt.ask).toFixed(priceDecimals(qt.last, instrument(T.sym)));
  if (qt && (t === "stp" || t === "stplmt") && !T.stop) T.stop = (qt.last * (T.side === "buy" ? 1.01 : 0.99)).toFixed(priceDecimals(qt.last, instrument(T.sym)));
  if (t !== "lmt") T.ext = false;
  sync();
}

export function setTicketSymbol(sym) {
  const inst = instrument(sym); if (!inst) return;
  if (T.sym !== inst.sym) { T.limit = T.stop = T.tp = T.sl = ""; T.tpOn = T.slOn = false; T.ext = false; }
  T.sym = inst.sym;
  if (!T.touchedQty || !T.qty) T.qty = String(app.settings.defaultQty[inst.type] ?? 1);
  if (T.type === "lmt" || T.type === "stplmt") { T.limit = ""; setType(T.type); return; }
  sync();
}

/** Fill the ticket from a parsed command or a click (e.g. "close" from positions). */
export function prefill(d) {
  if (d.sym) setTicketSymbol(d.sym);
  Object.assign(T, {
    side: d.side ?? T.side, qty: d.qty != null ? String(d.qty) : T.qty, type: d.type ?? T.type,
    limit: d.limit != null ? String(d.limit) : (d.type && d.type !== T.type ? "" : T.limit),
    stop: d.stop != null ? String(d.stop) : T.stop, trailAmt: d.trailAmt != null ? String(d.trailAmt) : T.trailAmt,
    trailPct: d.trailPct ?? T.trailPct, tif: d.tif ?? T.tif, ext: d.ext ?? T.ext, touchedQty: d.qty != null || T.touchedQty,
  });
  sync();
}

function draft() {
  return {
    sym: T.sym, side: T.side, qty: T.qty, type: T.type, limit: T.limit, stop: T.stop,
    trailAmt: T.trailAmt, trailPct: T.trailPct, tif: T.tif, ext: T.ext,
    tp: T.tpOn ? T.tp : null, sl: T.slOn ? T.sl : null,
  };
}

/** Push state into the controls, then refresh the summary. */
function sync() {
  const el = $("#ticket"); if (!el || !T.sym) return;
  const inst = instrument(T.sym);
  const q = s => el.querySelector(s);
  q("#tkSym").textContent = T.sym;
  q("#tkUnit").textContent = unitName(inst);
  el.querySelectorAll("#tkSide button").forEach(b => b.classList.toggle("on", b.dataset.side === T.side));
  q("#tkType").value = T.type;
  el.querySelectorAll(".tk-price").forEach(r => r.hidden = !r.dataset.for.split(" ").includes(T.type));
  el.querySelectorAll("#tkTif button").forEach(b => b.classList.toggle("on", b.dataset.tif === T.tif));
  el.querySelectorAll("#tkTrailUnit button").forEach(b => b.classList.toggle("on", (b.dataset.u === "pct") === T.trailPct));
  q("#tkExtWrap").hidden = !(inst.type === "stock" && MARKETS[inst.market].ext);
  q("#tkExt").checked = T.ext;
  q("#tkTpOn").checked = T.tpOn; q("#tkSlOn").checked = T.slOn;
  q("#tkTp").disabled = !T.tpOn; q("#tkSl").disabled = !T.slOn;
  for (const [id, k] of [["#tkQty", "qty"], ["#tkLimit", "limit"], ["#tkStop", "stop"], ["#tkTrail", "trailAmt"], ["#tkTp", "tp"], ["#tkSl", "sl"]]) {
    if (document.activeElement !== q(id)) q(id).value = T[k];
  }
  el.querySelectorAll(".px-ccy").forEach(s => s.textContent = inst.type === "fx" ? inst.quote : inst.ccy);
  const pos = app.engine.state.pos[T.sym]?.qty || 0;
  const presets = inst.type === "fx" ? ["1000", "10000", "100000"] : inst.type === "crypto" ? ["0.01", "0.1", "1"] : ["1", "10", "100"];
  q("#tkQuick").innerHTML = presets.map(p => `<button data-q="${p}">${inst.type === "fx" ? fmt.compact(+p) : p}</button>`).join("") +
    (pos ? `<button data-q="pos" title="Position size">Pos</button>` : "") + `<button data-q="max" title="Largest order your buying power allows">Max</button>`;
  update();
}

export const update = throttle(() => {
  const el = $("#ticket"); if (!el || !T.sym || !app.engine) return;
  const inst = instrument(T.sym);
  const est = app.engine.estimate(draft());
  const sum = el.querySelector("#tkSummary"), msgs = el.querySelector("#tkMsgs"), btn = el.querySelector("#tkSubmit");
  const pc = est.payCcy || inst.ccy;
  const d = priceDecimals(est.price, inst);
  const rows = [];
  if (est.action) rows.push(["Action", `<b class="${T.side === "buy" ? "up" : "down"}">${est.action}</b>`]);
  if (isNum(est.price)) rows.push([T.type === "mkt" ? "Est. price" : "Price", `${fmt.price(est.price, d)} <span class="dim">${pc}</span>`]);
  if (isNum(est.notional)) rows.push(["Notional", `${fmt.num(est.notional)} <span class="dim">${pc}</span>`]);
  if (est.fee) {
    rows.push(["Commission", `${fmt.num(est.fee.commission)} <span class="dim">${est.fee.ccy}</span>`]);
    if (est.fee.tax) rows.push([inst.market === "LSE" ? "Stamp duty" : "Transaction tax", `${fmt.num(est.fee.tax)} <span class="dim">${est.fee.ccy}</span>`]);
    if (est.fee.reg) rows.push(["Regulatory fees", `${fmt.num(est.fee.reg)} <span class="dim">${est.fee.ccy}</span>`]);
  }
  if (isNum(est.total)) rows.push([T.side === "buy" ? "Total cost" : "Net proceeds", `<b>${fmt.num(est.total)}</b> <span class="dim">${pc}</span>`]);
  if (isNum(est.notionalCad) && pc !== "CAD") rows.push(["≈ CAD", fmt.money((est.total ?? est.notional) * rateToCad(pc))]);
  if (est.conversion) rows.push(["Conversion", `${fmt.num(est.conversion.amount)} ${est.conversion.to} from ≈ ${fmt.money(est.conversion.cad)} <span class="dim">(${app.settings.fees.convertPct}% fee${est.conversion.auto === "ask" ? ", will ask" : ""})</span>`]);
  if (isNum(est.bpAfter)) rows.push(["Buying power after", fmt.money(est.bpAfter)]);
  if (T.tpOn || T.slOn) rows.push(["Attached", [T.tpOn && `TP ${T.tp || "—"}`, T.slOn && `SL ${T.sl || "—"}`].filter(Boolean).join(" · ") + ` <span class="dim">OCO</span>`]);
  sum.innerHTML = rows.map(([k, v]) => `<div class="kv"><span>${k}</span><span>${v}</span></div>`).join("");
  msgs.innerHTML = (est.errors || []).map(e => `<div class="msg err">${esc(e)}</div>`).join("") +
    (est.warnings || []).map(w => `<div class="msg warn">${esc(w)}</div>`).join("");
  const priceTxt = T.type === "lmt" ? ` LMT ${T.limit}` : T.type === "stp" ? ` STP ${T.stop}` : T.type === "stplmt" ? ` STP ${T.stop} LMT ${T.limit}` : T.type === "trail" ? ` TRAIL ${T.trailAmt}${T.trailPct ? "%" : ""}` : " MKT";
  btn.textContent = `${T.side === "buy" ? "BUY" : "SELL"} ${T.qty || 0} ${T.sym}${priceTxt} ${T.tif.toUpperCase()}`;
  btn.className = "tk-submit " + T.side + (est.errors?.length ? " disabled" : "");
}, 120);

export async function submit(d = draft(), { skipConfirm = false } = {}) {
  const E = app.engine;
  const est = E.estimate(d);
  if (est.errors?.length) { toast(esc(est.errors[0]), { kind: "err", title: "Order not sent", sound: "reject" }); return false; }
  let autoConvert = null;
  if (est.conversion && est.conversion.auto === "ask") {
    const ok = await confirmBox({
      title: "Currency conversion",
      html: `You need <b>${fmt.num(est.conversion.amount)} ${est.conversion.to}</b> for this order.<br>Convert about <b>${fmt.money(est.conversion.cad)}</b> from CAD, including the ${app.settings.fees.convertPct}% conversion fee?`,
      ok: "Convert and continue",
    });
    if (!ok) return false;
    autoConvert = "auto";
  }
  if (app.settings.confirmOrders && !skipConfirm) {
    const inst = est.inst, dec = priceDecimals(est.price, inst);
    const lines = [
      ["Order", `<b class="${d.side === "buy" ? "up" : "down"}">${est.action}</b> ${fmt.qty(+d.qty)} ${esc(inst.sym)}`],
      ["Instrument", esc(inst.name) + ` <span class="dim">${MARKETS[inst.market].short}</span>`],
      ["Type", ORDER_TYPES[d.type] + (d.limit ? ` · limit ${d.limit}` : "") + (d.stop ? ` · stop ${d.stop}` : "") + (d.type === "trail" ? ` · ${d.trailAmt}${d.trailPct ? "%" : ""}` : "")],
      ["Time in force", (d.tif || "day").toUpperCase() + (d.ext ? " · extended hours" : "")],
      ["Est. price", `${fmt.price(est.price, dec)} ${est.payCcy}`],
      ["Fees", `${fmt.num(est.fee.total)} ${est.fee.ccy}`],
      [d.side === "buy" ? "Est. total" : "Est. proceeds", `<b>${fmt.num(est.total)} ${est.payCcy}</b>`],
    ];
    if (d.tp || d.sl) lines.push(["Attached", [d.tp && `Take profit ${d.tp}`, d.sl && `Stop loss ${d.sl}`].filter(Boolean).join(" · ")]);
    const html = `<div class="kv-table">${lines.map(([k, v]) => `<div class="kv"><span>${k}</span><span>${v}</span></div>`).join("")}</div>` +
      (est.warnings.length ? `<div class="tk-msgs">${est.warnings.map(w => `<div class="msg warn">${esc(w)}</div>`).join("")}</div>` : "");
    const ok = await confirmBox({ title: "Confirm order", html, ok: d.side === "buy" ? "Send buy order" : "Send sell order", okCls: d.side });
    if (!ok) return false;
  }
  const r = E.place({ ...d, ...(autoConvert ? { autoConvert } : {}) });
  if (!r.ok) { toast(esc(r.error), { kind: "err", title: "Order rejected", sound: "reject" }); return false; }
  T.tpOn = T.slOn = false; T.tp = T.sl = ""; sync();
  return true;
}

// ---------- quote panel ----------
export function renderQuote() {
  const el = $("#quoteBox"); if (!el) return;
  const sym = app.symbol, inst = instrument(sym);
  if (!inst) { el.innerHTML = ""; return; }
  const q = getQuote(sym), d = priceDecimals(q?.last, inst);
  const sess = session(inst.market), mk = MARKETS[inst.market];
  const pos = app.engine.state.pos[sym];
  const sessLbl = { open: "Open", pre: "Pre-market", post: "After hours", closed: "Closed" }[sess];
  const chgCls = q?.chg > 0 ? "up" : q?.chg < 0 ? "down" : "";
  const age = q?.ts ? Math.round((Date.now() - q.ts) / 1000) : null;
  el.innerHTML = `
    <div class="qb-top">
      <div class="qb-id"><div class="qb-sym">${esc(inst.sym)}</div><div class="qb-name">${esc(q?.name || inst.name)}</div></div>
      <div class="qb-tags"><span class="tag sess-${sess}">${mk.short} · ${sessLbl}</span>
        ${inst.delayed ? `<span class="tag dly" title="Free data for this exchange is delayed about 15 minutes">Delayed 15m</span>` : ""}
        ${q?.ref ? `<span class="tag dly" title="Daily reference rate. Orders wait for a live price.">Ref. rate</span>` : ""}</div>
    </div>
    <div class="qb-price"><span class="qb-last ${q?.dir > 0 ? "tick-up" : q?.dir < 0 ? "tick-down" : ""}">${q ? fmt.price(q.last, d) : "—"}</span>
      <span class="qb-ccy">${inst.type === "fx" ? inst.quote : inst.ccy}</span>
      <span class="qb-chg ${chgCls}">${q ? fmt.signed(q.chg, d) + " (" + fmt.pct(q.chgPct) + ")" : ""}</span></div>
    <div class="qb-book">
      <div class="bk bid"><span>Bid</span><b>${q ? fmt.price(q.bid, d) : "—"}</b>${q?.bidSize ? `<i>${fmt.qty(q.bidSize)}</i>` : ""}</div>
      <div class="bk spr"><span>Spread${q?.est ? " (est.)" : ""}</span><b>${q ? fmt.price(q.ask - q.bid, d) : "—"}</b></div>
      <div class="bk ask"><span>Ask</span><b>${q ? fmt.price(q.ask, d) : "—"}</b>${q?.askSize ? `<i>${fmt.qty(q.askSize)}</i>` : ""}</div>
    </div>
    <div class="qb-grid">
      <div><span>Open</span><b>${fmt.price(q?.open, d)}</b></div><div><span>High</span><b>${fmt.price(q?.high, d)}</b></div>
      <div><span>Low</span><b>${fmt.price(q?.low, d)}</b></div><div><span>${inst.type === "crypto" ? "24h open" : "Prev close"}</span><b>${fmt.price(q?.prevClose, d)}</b></div>
      <div><span>Volume</span><b>${fmt.compact(q?.volume)}</b></div>${divCell(inst)}<div><span>Source</span><b class="dim" title="${q?.ts ? fmt.dateTime(q.ts) : ""}">${q ? esc(q.source || "") + (age != null && age > 90 ? ` · ${age > 3600 ? Math.round(age / 3600) + "h" : Math.round(age / 60) + "m"}` : "") : "waiting"}</b></div>
    </div>
    ${pos ? `<div class="qb-pos"><span>Position</span><b class="${pos.qty > 0 ? "up" : "down"}">${fmt.qty(pos.qty)}</b><span>@ ${fmt.price(pos.avg, d)}</span>
      <span class="${q && (q.last - pos.avg) * pos.qty >= 0 ? "up" : "down"}">${q ? fmt.signed((q.last - pos.avg) * pos.qty) + " " + inst.ccy : ""}</span></div>` : ""}`;
}
function divCell(inst) {
  if (inst.type !== "stock") return "";
  const ev = dividendInfo(inst.sym)?.events;
  if (!ev) return "";
  const today = new Date().toISOString().slice(0, 10);
  const next = ev.filter(e => e.ex > today).sort((a, b) => (a.ex < b.ex ? -1 : 1))[0];
  const e = next || ev[0];
  if (!e) return `<div><span>Dividend</span><b class="dim">none</b></div>`;
  return `<div title="${next ? "Next" : "Last"} ex-dividend date ${e.ex}${e.pay ? ", paid " + e.pay : ""}"><span>${next ? "Next div" : "Last div"}</span><b>${fmt.num(e.amount, 2, 4)} · ${e.ex.slice(5)}</b></div>`;
}
export { sync as syncTicket };
export const ccySign = c => CCY_SIGN[c] || c;
