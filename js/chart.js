// LedgerTrading — canvas price chart: candles or line, volume, crosshair, order and position lines.

import { themeColors } from "./themes.js";
import { isNum } from "./core.js";

const AXIS_W = 70, TIME_H = 22, PAD_T = 8;

function niceStep(range, target) {
  const raw = range / target, p = Math.pow(10, Math.floor(Math.log10(raw))), n = raw / p;
  return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * p;
}

export function createChart(canvas) {
  const ctx = canvas.getContext("2d");
  let W = 0, H = 0, dpr = 1;
  let bars = [], intervalMs = 300000, dec = 2, type = "candle";
  let barW = 8, right = 0;          // right = bars scrolled back from the newest
  let cross = null, lines = [], last = null, message = "";
  let colors = themeColors();
  let raf = 0;

  const fmtP = v => v.toLocaleString("en-CA", { minimumFractionDigits: dec, maximumFractionDigits: dec });
  const fmtT = (t, long) => {
    const d = new Date(t);
    if (intervalMs >= 86400000) return d.toLocaleDateString("en-CA", { month: "short", day: "numeric", ...(long ? { year: "numeric" } : {}) });
    const time = d.toLocaleTimeString("en-CA", { hour: "2-digit", minute: "2-digit", hour12: false });
    return long ? d.toLocaleDateString("en-CA", { month: "short", day: "numeric" }) + " " + time : time;
  };

  function resize() {
    const r = canvas.getBoundingClientRect();
    dpr = window.devicePixelRatio || 1;
    W = Math.max(50, r.width); H = Math.max(50, r.height);
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    draw();
  }
  const schedule = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; draw(); }); };

  function visible() {
    const plotW = W - AXIS_W;
    const n = Math.max(5, Math.floor(plotW / barW));
    const end = bars.length - 1 - right;
    const start = Math.max(0, end - n + 1);
    return { start, end, n, plotW };
  }

  function draw() {
    const c = colors;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = c.panel; ctx.fillRect(0, 0, W, H);
    ctx.font = "11px ui-monospace, 'SF Mono', Menlo, monospace";
    ctx.textBaseline = "middle";
    if (!bars.length) {
      ctx.fillStyle = c.text3; ctx.textAlign = "center";
      wrapText(message || "Loading chart…", W / 2, H / 2, W - 60);
      return;
    }
    const { start, end, plotW } = visible();
    const plotH = H - TIME_H - PAD_T;
    const volH = plotH * 0.16;
    let lo = Infinity, hi = -Infinity, vmax = 0;
    for (let i = start; i <= end; i++) { const b = bars[i]; if (!b) continue; lo = Math.min(lo, b.l); hi = Math.max(hi, b.h); vmax = Math.max(vmax, b.v || 0); }
    if (!isFinite(lo)) return;
    if (hi === lo) { hi += hi * 0.001 || 1; lo -= lo * 0.001 || 1; }
    const pad = (hi - lo) * 0.08; hi += pad; lo -= pad;
    const y = p => PAD_T + (hi - p) / (hi - lo) * (plotH - volH * 0.4);
    const x = i => plotW - (end - i + 0.5) * barW;

    // grid + price axis
    const step = niceStep(hi - lo, Math.max(3, plotH / 55));
    ctx.strokeStyle = c.line; ctx.lineWidth = 1; ctx.fillStyle = c.text3; ctx.textAlign = "left";
    ctx.beginPath();
    for (let p = Math.ceil(lo / step) * step; p <= hi; p += step) {
      const yy = Math.round(y(p)) + 0.5;
      ctx.moveTo(0, yy); ctx.lineTo(plotW, yy);
      ctx.fillText(fmtP(p), plotW + 8, yy);
    }
    // time grid
    const every = Math.max(1, Math.round(110 / barW));
    for (let i = end; i >= start; i -= every) {
      const xx = Math.round(x(i)) + 0.5;
      ctx.moveTo(xx, PAD_T); ctx.lineTo(xx, PAD_T + plotH);
    }
    ctx.globalAlpha = 0.55; ctx.stroke(); ctx.globalAlpha = 1;
    ctx.textAlign = "center";
    for (let i = end; i >= start; i -= every) if (bars[i]) ctx.fillText(fmtT(bars[i].t), x(i), H - TIME_H / 2);
    ctx.strokeStyle = c.line; ctx.beginPath(); ctx.moveTo(plotW + 0.5, 0); ctx.lineTo(plotW + 0.5, H); ctx.moveTo(0, H - TIME_H + 0.5); ctx.lineTo(W, H - TIME_H + 0.5); ctx.stroke();

    // volume
    if (vmax > 0) {
      const base = PAD_T + plotH;
      for (let i = start; i <= end; i++) {
        const b = bars[i]; if (!b?.v) continue;
        const h = b.v / vmax * volH;
        ctx.fillStyle = b.c >= b.o ? c.up : c.down; ctx.globalAlpha = 0.22;
        ctx.fillRect(Math.round(x(i) - barW * 0.35), base - h, Math.max(1, Math.round(barW * 0.7)), h);
      }
      ctx.globalAlpha = 1;
    }

    // price
    ctx.save(); ctx.beginPath(); ctx.rect(0, 0, plotW, PAD_T + plotH); ctx.clip();
    if (type === "line") {
      ctx.strokeStyle = c.accent; ctx.lineWidth = 1.5; ctx.beginPath();
      for (let i = start; i <= end; i++) { const b = bars[i]; if (!b) continue; i === start ? ctx.moveTo(x(i), y(b.c)) : ctx.lineTo(x(i), y(b.c)); }
      ctx.stroke();
      ctx.lineTo(x(end), PAD_T + plotH); ctx.lineTo(x(start), PAD_T + plotH); ctx.closePath();
      const g = ctx.createLinearGradient(0, PAD_T, 0, PAD_T + plotH);
      g.addColorStop(0, c.accent + "33"); g.addColorStop(1, c.accent + "00"); ctx.fillStyle = g; ctx.fill();
    } else {
      const bw = Math.max(1, Math.floor(barW * 0.7));
      for (let i = start; i <= end; i++) {
        const b = bars[i]; if (!b) continue;
        const up = b.c >= b.o, col = up ? c.up : c.down;
        const xx = Math.round(x(i));
        ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(xx + 0.5, Math.round(y(b.h))); ctx.lineTo(xx + 0.5, Math.round(y(b.l))); ctx.stroke();
        const top = Math.round(y(Math.max(b.o, b.c))), bot = Math.round(y(Math.min(b.o, b.c)));
        if (bw <= 2) ctx.fillRect(xx, top, 1, Math.max(1, bot - top));
        else ctx.fillRect(xx - Math.floor(bw / 2) + 0.5, top, bw, Math.max(1, bot - top));
      }
    }
    // order / position lines
    for (const L of lines) {
      if (!isNum(L.price) || L.price < lo || L.price > hi) continue;
      const yy = Math.round(y(L.price)) + 0.5;
      ctx.strokeStyle = L.color; ctx.setLineDash(L.dash ? [5, 4] : []); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(plotW, yy); ctx.stroke(); ctx.setLineDash([]);
      ctx.font = "10px ui-monospace, 'SF Mono', Menlo, monospace";
      const tw = ctx.measureText(L.label).width + 10;
      ctx.fillStyle = L.color; ctx.fillRect(6, yy - 8, tw, 16);
      ctx.fillStyle = c.mode === "light" ? "#fff" : "#000"; ctx.textAlign = "left"; ctx.fillText(L.label, 11, yy);
    }
    ctx.restore();
    ctx.font = "11px ui-monospace, 'SF Mono', Menlo, monospace";
    for (const L of lines) if (isNum(L.price) && L.price >= lo && L.price <= hi) tag(plotW, y(L.price), fmtP(L.price), L.color);

    // last price
    const lp = last ?? bars[bars.length - 1]?.c;
    if (isNum(lp)) {
      const yy = Math.round(y(Math.min(hi, Math.max(lo, lp)))) + 0.5;
      const col = bars.length > 1 && lp < (bars[bars.length - 1].o) ? c.down : c.up;
      ctx.strokeStyle = col; ctx.setLineDash([2, 3]); ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(plotW, yy); ctx.stroke(); ctx.setLineDash([]);
      tag(plotW, yy, fmtP(lp), col);
    }

    // crosshair
    if (cross && cross.x < plotW && cross.y < PAD_T + plotH) {
      ctx.strokeStyle = c.text3; ctx.setLineDash([3, 3]); ctx.beginPath();
      const i = Math.round(end - (plotW - cross.x) / barW + 0.5);
      const cx = bars[i] ? Math.round(x(i)) + 0.5 : cross.x;
      ctx.moveTo(cx, PAD_T); ctx.lineTo(cx, PAD_T + plotH); ctx.moveTo(0, cross.y + 0.5); ctx.lineTo(plotW, cross.y + 0.5); ctx.stroke(); ctx.setLineDash([]);
      const p = hi - (cross.y - PAD_T) / (plotH - volH * 0.4) * (hi - lo);
      tag(plotW, cross.y, fmtP(p), c.text2);
      const b = bars[i];
      if (b) {
        const label = fmtT(b.t, true), tw = ctx.measureText(label).width + 12;
        ctx.fillStyle = c.text2; ctx.fillRect(cx - tw / 2, H - TIME_H + 1, tw, TIME_H - 2);
        ctx.fillStyle = c.panel; ctx.textAlign = "center"; ctx.fillText(label, cx, H - TIME_H / 2);
        legend(b);
      }
    } else if (bars.length) legend(bars[bars.length - 1 - right] || bars[bars.length - 1]);
  }
  function legend(b) {
    const c = colors;
    ctx.textAlign = "left"; ctx.font = "11px ui-monospace, 'SF Mono', Menlo, monospace";
    const chg = b.c - b.o, col = chg >= 0 ? c.up : c.down;
    const parts = [["O", b.o], ["H", b.h], ["L", b.l], ["C", b.c]];
    let xx = 8; const yy = PAD_T + 8;
    for (const [k, v] of parts) {
      ctx.fillStyle = c.text3; ctx.fillText(k, xx, yy); xx += ctx.measureText(k).width + 3;
      ctx.fillStyle = col; const s = fmtP(v); ctx.fillText(s, xx, yy); xx += ctx.measureText(s).width + 10;
    }
    if (b.v) { ctx.fillStyle = c.text3; ctx.fillText("V", xx, yy); xx += 10; ctx.fillStyle = c.text2; ctx.fillText(compact(b.v), xx, yy); }
  }
  const compact = v => v >= 1e9 ? (v / 1e9).toFixed(2) + "B" : v >= 1e6 ? (v / 1e6).toFixed(2) + "M" : v >= 1e3 ? (v / 1e3).toFixed(1) + "K" : v.toFixed(v < 10 ? 2 : 0);
  function tag(x0, yy, text, col) {
    ctx.fillStyle = col; ctx.fillRect(x0 + 1, yy - 9, AXIS_W - 2, 18);
    ctx.fillStyle = colors.mode === "light" ? "#fff" : "#000"; ctx.textAlign = "left"; ctx.fillText(text, x0 + 7, yy);
  }
  function wrapText(text, cx, cy, maxW) {
    const words = text.split(" "), rows = []; let row = "";
    for (const w of words) { const t = row ? row + " " + w : w; if (ctx.measureText(t).width > maxW && row) { rows.push(row); row = w; } else row = t; }
    rows.push(row);
    rows.forEach((r, i) => ctx.fillText(r, cx, cy + (i - (rows.length - 1) / 2) * 16));
  }

  // ----- interaction -----
  let drag = null;
  canvas.addEventListener("pointerdown", e => { drag = { x: e.clientX, right }; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener("pointermove", e => {
    const r = canvas.getBoundingClientRect();
    cross = { x: e.clientX - r.left, y: e.clientY - r.top };
    if (drag) right = Math.max(0, Math.min(bars.length - 10, Math.round(drag.right + (e.clientX - drag.x) / barW)));
    schedule();
  });
  canvas.addEventListener("pointerup", () => { drag = null; });
  canvas.addEventListener("pointerleave", () => { cross = null; drag = null; schedule(); });
  canvas.addEventListener("wheel", e => {
    e.preventDefault();
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) right = Math.max(0, Math.min(bars.length - 10, right + Math.round(e.deltaX / barW)));
    else barW = Math.max(2, Math.min(40, barW * (e.deltaY > 0 ? 0.9 : 1.1)));
    schedule();
  }, { passive: false });
  canvas.addEventListener("dblclick", () => { right = 0; barW = 8; schedule(); });
  new ResizeObserver(resize).observe(canvas);

  return {
    setBars(b, ivMs, decimals) { bars = b || []; intervalMs = ivMs; if (decimals != null) dec = decimals; right = 0; message = ""; schedule(); },
    setMessage(m) { message = m; bars = []; schedule(); },
    setType(t) { type = t; schedule(); },
    setLines(l) { lines = l; schedule(); },
    setDecimals(d) { dec = d; schedule(); },
    refreshTheme() { colors = themeColors(); schedule(); },
    /** Feed a live trade price into the newest bar (or start a new one). */
    live(price, ts, vol = 0) {
      if (!isNum(price)) return;
      last = price;
      if (!bars.length) { schedule(); return; }
      const lb = bars[bars.length - 1];
      const bucket = intervalMs >= 86400000 ? lb.t : Math.floor(ts / intervalMs) * intervalMs;
      if (bucket > lb.t && intervalMs < 86400000) bars.push({ t: bucket, o: price, h: price, l: price, c: price, v: vol });
      else { lb.c = price; lb.h = Math.max(lb.h, price); lb.l = Math.min(lb.l, price); lb.v = (lb.v || 0) + vol; }
      schedule();
    },
    resetLast() { last = null; },
    get hasBars() { return bars.length > 0; },
  };
}
