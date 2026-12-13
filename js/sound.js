// LedgerTrading — interface sounds, synthesised with Web Audio (no recorded samples).
// Short, quiet and tonal, in the style of a professional trading desk.

export const SOUND_EVENTS = {
  placed: "Order placed",
  fill: "Order filled",
  trigger: "Stop triggered",
  cancel: "Order cancelled or expired",
  reject: "Order rejected",
  alert: "Price alert",
  dividend: "Dividend paid",
  margin: "Margin call",
  ui: "Interface clicks",
};

let ctx = null, master = null, comp = null;
let cfg = { enabled: true, volume: 0.6, events: {} };

export function configureSound(c) { cfg = c; if (master) master.gain.value = cfg.volume; }

function ensure() {
  if (ctx) { if (ctx.state === "suspended") ctx.resume(); return ctx; }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  ctx = new AC();
  comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -18; comp.ratio.value = 4;
  master = ctx.createGain(); master.gain.value = cfg.volume;
  master.connect(comp); comp.connect(ctx.destination);
  return ctx;
}
// iPadOS only allows audio after a touch, click or key press.
export function unlockAudio() {
  const go = () => { const c = ensure(); if (c) { const b = c.createBuffer(1, 1, 22050); const s = c.createBufferSource(); s.buffer = b; s.connect(master); s.start(0); } };
  ["pointerdown", "keydown"].forEach(e => window.addEventListener(e, go, { once: true, capture: true }));
}

// A bell-like partial: sine with fast attack and exponential decay.
function partial(t0, freq, dur, gain, type = "sine", dest) {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t0);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(gain, t0 + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g); g.connect(dest || master);
  o.start(t0); o.stop(t0 + dur + 0.02);
}
function bell(t0, f, dur = 0.5, gain = 0.18) {
  partial(t0, f, dur, gain);
  partial(t0, f * 2.0, dur * 0.6, gain * 0.25);
  partial(t0, f * 3.01, dur * 0.3, gain * 0.08);
}
function click(t0, gain = 0.05, freq = 3200) {
  const len = Math.floor(ctx.sampleRate * 0.012);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 4);
  const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
  f.type = "bandpass"; f.frequency.value = freq; f.Q.value = 1.2;
  g.gain.value = gain; s.buffer = buf; s.connect(f); f.connect(g); g.connect(master); s.start(t0);
}
function muted(t0, f, dur, gain) {
  const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 900; lp.connect(master);
  partial(t0, f, dur, gain, "triangle", lp);
}

const DESIGNS = {
  placed(t) { click(t, 0.06, 2600); partial(t + 0.005, 1568, 0.07, 0.07); partial(t + 0.065, 2093, 0.08, 0.06); },
  fill(t) { bell(t, 880, 0.55, 0.16); bell(t + 0.085, 1318.5, 0.75, 0.14); },
  trigger(t) { partial(t, 1174.7, 0.09, 0.08, "triangle"); partial(t + 0.07, 1174.7, 0.12, 0.06, "triangle"); },
  cancel(t) { partial(t, 784, 0.09, 0.07, "triangle"); partial(t + 0.07, 587.3, 0.14, 0.06, "triangle"); },
  reject(t) { muted(t, 196, 0.12, 0.22); muted(t + 0.14, 185, 0.16, 0.2); },
  alert(t) { bell(t, 987.8, 0.35, 0.12); bell(t + 0.12, 1318.5, 0.35, 0.12); bell(t + 0.24, 1760, 0.6, 0.12); },
  dividend(t) { bell(t, 659.3, 0.5, 0.11); bell(t + 0.11, 987.8, 0.7, 0.1); },
  margin(t) { for (let i = 0; i < 3; i++) { partial(t + i * 0.32, 740, 0.14, 0.12, "triangle"); partial(t + i * 0.32 + 0.15, 554.4, 0.14, 0.12, "triangle"); } },
  ui(t) { click(t, 0.035, 4200); },
};

let lastPlay = {};
export function play(name) {
  if (!cfg.enabled || cfg.events?.[name] === false || !DESIGNS[name]) return;
  if (name === "ui" && !cfg.events?.ui) return;
  const now = performance.now();
  if (now - (lastPlay[name] || 0) < 120) return; // avoid stacking identical sounds
  lastPlay[name] = now;
  const c = ensure(); if (!c) return;
  DESIGNS[name](c.currentTime + 0.01);
}
