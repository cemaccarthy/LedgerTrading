// LedgerTrading — command bar and global keyboard shortcuts.
import { $, esc, fmt, debounce } from "./core.js";
import { instrument, searchCatalogue, MARKETS } from "./markets.js";
import { searchRemote, getQuote } from "./data.js";
import { THEMES } from "./themes.js";
import { app } from "./ctx.js";
import { toast, modalKey, topModal } from "./kit.js";
import { prefill, submit, setSide, setType, T } from "./ticket.js";
import { openConvert, openAlert, openSettings, openHelp, COMMANDS } from "./dialogs.js";
import { setTab, TABS, addToWatch, setInterval_ } from "./ui.js";
import { play } from "./sound.js";

const VERBS = { B: "buy", BUY: "buy", S: "sell", SELL: "sell", SS: "sell", SHORT: "sell", BC: "buy", COVER: "buy" };

/** Parse an order command like "B 100 AAPL @ 199 TP 210 SL 190 GTC". Returns a draft or { error }. */
export function parseOrder(text, currentSym) {
  const t = text.trim().toUpperCase().replace(/,/g, "").split(/\s+/);
  const side = VERBS[t[0]];
  if (!side) return null;
  const d = { side, type: "mkt", tif: "day" };
  let i = 1;
  const num = s => (s != null && /^\d*\.?\d+$/.test(s) ? parseFloat(s) : null);
  d.qty = num(t[i]); if (d.qty == null) return { error: "Expected a quantity after " + t[0] }; i++;
  if (t[i] && num(t[i]) == null && !["@", "LMT", "LIMIT", "MKT", "STP", "STOP", "STPLMT", "TRAIL", "GTC", "DAY", "EXT", "TP", "SL"].includes(t[i]) && !t[i].startsWith("@")) {
    const inst = instrument(t[i]); if (!inst) return { error: "Unknown symbol " + t[i] };
    d.sym = inst.sym; i++;
  } else d.sym = currentSym;
  while (i < t.length) {
    let w = t[i];
    if (w.startsWith("@") && w.length > 1) { d.type = "lmt"; d.limit = num(w.slice(1)); i++; continue; }
    if (w === "@" || w === "LMT" || w === "LIMIT") { d.type = d.type === "stp" ? "stplmt" : "lmt"; d.limit = num(t[i + 1]); i += 2; continue; }
    if (w === "MKT" || w === "MARKET") { d.type = "mkt"; i++; continue; }
    if (w === "STP" || w === "STOP") { d.type = d.type === "lmt" ? "stplmt" : "stp"; d.stop = num(t[i + 1]); i += 2; continue; }
    if (w === "STPLMT") { d.type = "stplmt"; d.stop = num(t[i + 1]); d.limit = num(t[i + 2]); i += 3; continue; }
    if (w === "TRAIL") { d.type = "trail"; const v = t[i + 1] || ""; d.trailPct = v.endsWith("%"); d.trailAmt = num(v.replace("%", "")); i += 2; continue; }
    if (w === "TP") { d.tp = num(t[i + 1]); i += 2; continue; }
    if (w === "SL") { d.sl = num(t[i + 1]); i += 2; continue; }
    if (w === "GTC" || w === "DAY") { d.tif = w.toLowerCase(); i++; continue; }
    if (w === "EXT") { d.ext = true; i++; continue; }
    return { error: "Didn't understand “" + w + "”" };
  }
  if ((d.type === "lmt" || d.type === "stplmt") && d.limit == null) return { error: "Missing limit price" };
  if ((d.type === "stp" || d.type === "stplmt") && d.stop == null) return { error: "Missing stop price" };
  if (d.type === "trail" && d.trailAmt == null) return { error: "Missing trailing amount" };
  return d;
}

async function run(text) {
  const raw = text.trim();
  if (!raw) return;
  const up = raw.toUpperCase(), parts = up.split(/\s+/), cmd = parts[0];
  const E = app.engine;
  const order = parseOrder(raw, app.symbol);
  if (order) {
    if (order.error) { toast(esc(order.error), { kind: "err", sound: "reject" }); return false; }
    if (order.sym !== app.symbol) app.setSymbol(order.sym);
    prefill(order);
    return submit({ ...order, tp: order.tp ?? null, sl: order.sl ?? null });
  }
  switch (cmd) {
    case "HELP": case "?": openHelp(); return true;
    case "SETTINGS": case "PREFS": openSettings(); return true;
    case "SYNC": app.saveAccount(true); toast("Syncing to GitHub…"); return true;
    case "THEME": {
      const name = parts[1]?.toLowerCase();
      const id = Object.keys(THEMES).find(k => k === name || THEMES[k].name.toLowerCase().replace(/\s/g, "") === name);
      if (!id) { toast("Themes: " + Object.values(THEMES).map(t => t.name).join(", ")); return false; }
      app.settings.theme = id; app.saveSettings(); app.applyTheme(); return true;
    }
    case "CXL": case "CANCEL": {
      const a = parts[1];
      if (!a) { const n = E.cancelAll(app.symbol); toast(n ? `Cancelled ${n} order(s) in ${app.symbol}` : "No working orders in " + app.symbol); return true; }
      if (a === "ALL") { const n = E.cancelAll(); toast(`Cancelled ${n} order(s)`); return true; }
      if (/^\d+$/.test(a)) { if (!E.cancel(a)) toast("Order #" + a + " isn't open", { kind: "err" }); return true; }
      const inst = instrument(a); if (inst) { const n = E.cancelAll(inst.sym); toast(`Cancelled ${n} order(s) in ${inst.sym}`); return true; }
      toast("Usage: CXL [id | symbol | ALL]", { kind: "err" }); return false;
    }
    case "CLOSE": case "FLAT": case "FLATTEN": {
      const inst = parts[1] ? instrument(parts[1]) : instrument(app.symbol);
      const r = E.closePosition(inst?.sym);
      if (!r.ok) toast(esc(r.error) + (inst ? " in " + inst.sym : ""), { kind: "err", sound: "reject" });
      return r.ok;
    }
    case "CONV": case "CONVERT": {
      const amt = parseFloat(parts[1]), from = parts[2], to = parts[3] === "TO" ? parts[4] : parts[3];
      if (!(amt > 0) || !from || !to) { openConvert(); return true; }
      const r = E.convert(amt, from, to);
      if (!r.ok) toast(esc(r.error), { kind: "err", sound: "reject" });
      else toast(`Converted ${fmt.num(r.pay)} ${from} → ${fmt.num(r.receive)} ${to}`, { kind: "ok", sound: "fill" });
      return r.ok;
    }
    case "ALERT": {
      const inst = instrument(parts[1]), op = parts[2], px = parseFloat(parts[3]);
      if (!inst || ![">", "<", ">=", "<="].includes(op) || !(px > 0)) { openAlert(inst?.sym || app.symbol); return true; }
      E.addAlert(inst.sym, op[0], px); app.refreshPriorities();
      toast(`Alert set: ${inst.sym} ${op[0] === ">" ? "≥" : "≤"} ${px}`, { kind: "ok" }); return true;
    }
    case "WATCH": case "ADD": addToWatch(parts[1] || app.symbol); return true;
  }
  const inst = instrument(raw);
  if (inst && parts.length === 1) { app.setSymbol(inst.sym); return true; }
  toast("Unknown command. Press ⌘/ for the list.", { kind: "err", sound: "reject" });
  return false;
}

// ---------- suggestions ----------
let sugg = [], sel = 0;
function renderSuggest(list, hint) {
  sugg = list; sel = 0;
  const box = $("#cmdSuggest");
  if (!list.length && !hint) { box.hidden = true; return; }
  box.hidden = false;
  box.innerHTML = (hint ? `<div class="sg-hint">${hint}</div>` : "") + list.map((s, i) => {
    const q = getQuote(s.sym);
    return `<div class="sg ${i === 0 ? "on" : ""}" data-i="${i}"><b>${esc(s.sym)}</b><span>${esc(s.name)}</span><i>${MARKETS[s.market].short}</i>${q ? `<em>${fmt.num(q.last, 2, 5)}</em>` : ""}</div>`;
  }).join("");
}
const remote = debounce(async (q) => {
  const r = await searchRemote(q);
  if ($("#cmd").value.trim().toUpperCase() !== q) return;
  const have = new Set(sugg.map(s => s.sym));
  const merged = [...sugg, ...r.filter(x => !have.has(x.sym))].slice(0, 12);
  renderSuggest(merged);
}, 350);

function onInput() {
  const v = $("#cmd").value.trim();
  const up = v.toUpperCase();
  if (!v) { renderSuggest([]); return; }
  const first = up.split(/\s+/)[0];
  if (VERBS[first]) {
    const p = parseOrder(v, app.symbol);
    renderSuggest([], p?.error ? `<span class="down">${esc(p.error)}</span>` : p ? `${p.side === "buy" ? '<span class="up">BUY</span>' : '<span class="down">SELL</span>'} ${fmt.qty(p.qty)} ${esc(p.sym)} · ${p.type.toUpperCase()}${p.limit ? " " + p.limit : ""}${p.stop ? " stop " + p.stop : ""}${p.tp ? " · TP " + p.tp : ""}${p.sl ? " · SL " + p.sl : ""} · ${p.tif.toUpperCase()} <span class="dim">↩ to review</span>` : "");
    return;
  }
  if (/^(CXL|CANCEL|CLOSE|FLAT|CONV|CONVERT|ALERT|THEME|HELP|SETTINGS|SYNC|WATCH)\b/.test(up)) {
    const m = COMMANDS.find(([k]) => k.toUpperCase().includes(first));
    renderSuggest([], m ? `<span class="mono">${esc(m[0])}</span> <span class="dim">— ${esc(m[1])}</span>` : "");
    return;
  }
  const list = searchCatalogue(up, 10);
  const direct = instrument(up);
  if (direct && !list.some(s => s.sym === direct.sym) && /[.\-/]|^[A-Z]{1,5}$/.test(up)) list.unshift(direct);
  renderSuggest(list);
  if (up.length >= 2 && !/[.\-/]/.test(up)) remote(up);
}

export function mountCommand() {
  const inp = $("#cmd");
  inp.addEventListener("input", onInput);
  inp.addEventListener("focus", onInput);
  inp.addEventListener("blur", () => setTimeout(() => ($("#cmdSuggest").hidden = true), 150));
  inp.addEventListener("keydown", async e => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!sugg.length) return;
      e.preventDefault();
      sel = (sel + (e.key === "ArrowDown" ? 1 : -1) + sugg.length) % sugg.length;
      document.querySelectorAll("#cmdSuggest .sg").forEach((el, i) => el.classList.toggle("on", i === sel));
    } else if (e.key === "Tab" && sugg.length) {
      e.preventDefault(); inp.value = sugg[sel].sym; onInput();
    } else if (e.key === "Enter") {
      e.preventDefault();
      const v = inp.value.trim();
      const isCmd = VERBS[v.toUpperCase().split(/\s+/)[0]] || /\s/.test(v);
      const text = !isCmd && sugg.length ? sugg[sel].sym : v;
      const ok = await run(text);
      if (ok !== false) { inp.value = ""; renderSuggest([]); inp.blur(); }
    } else if (e.key === "Escape") { inp.value = ""; renderSuggest([]); inp.blur(); }
  });
  $("#cmdSuggest").addEventListener("pointerdown", e => {
    const r = e.target.closest(".sg"); if (!r) return;
    e.preventDefault(); app.setSymbol(sugg[+r.dataset.i].sym); inp.value = ""; renderSuggest([]); inp.blur();
  });
  window.addEventListener("keydown", globalKeys, true);
}

function globalKeys(e) {
  if (topModal()) { if (modalKey(e)) e.preventDefault(); return; }
  const inField = e.target.matches?.("input, select, textarea");
  const mod = e.metaKey || e.ctrlKey;
  const k = e.code;
  if (mod && k === "KeyK") { e.preventDefault(); $("#cmd").focus(); $("#cmd").select(); return; }
  if (mod && e.key === "Enter") { e.preventDefault(); submit(); return; }
  if (mod && e.key === ",") { e.preventDefault(); openSettings(); return; }
  if (mod && (e.key === "/" || k === "Slash")) { e.preventDefault(); openHelp(); return; }
  if (mod && !e.shiftKey && /^Digit[1-6]$/.test(k)) { e.preventDefault(); setTab(TABS[+k.slice(5) - 1][0]); return; }
  if (e.key === "Escape" && inField) { e.target.blur(); return; }
  if (e.altKey && !mod) {
    const map = {
      KeyB: () => setSide("buy"), KeyS: () => setSide("sell"),
      KeyM: () => setType("mkt"), KeyL: () => setType("lmt"), KeyT: () => setType("stp"), KeyR: () => setType("trail"),
      KeyQ: () => { $("#tkQty").focus(); $("#tkQty").select(); },
      KeyF: () => { const r = app.engine.closePosition(app.symbol); if (!r.ok) toast(esc(r.error), { kind: "err", sound: "reject" }); },
      KeyC: () => { const n = app.engine.cancelAll(app.symbol); toast(n ? `Cancelled ${n} order(s) in ${app.symbol}` : "No working orders in " + app.symbol); },
      KeyW: () => addToWatch(app.symbol), KeyA: () => openAlert(app.symbol), KeyX: () => openConvert(),
      Digit1: () => setInterval_("1m"), Digit2: () => setInterval_("5m"), Digit3: () => setInterval_("15m"), Digit4: () => setInterval_("1h"), Digit5: () => setInterval_("1D"),
    };
    if (map[k]) { e.preventDefault(); map[k](); return; }
  }
  if (!inField && !mod && !e.altKey && e.key === "/") { e.preventDefault(); $("#cmd").focus(); return; }
  // Typing a letter anywhere starts a command, like a terminal.
  if (!inField && !mod && !e.altKey && /^[a-zA-Z]$/.test(e.key) && !e.target.closest?.("#pWatch")) {
    $("#cmd").focus();
  }
}
export { run as runCommand };
void T; void play;
