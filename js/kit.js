// LedgerTrading — small UI kit: modals, toasts, confirmation.
import { $, esc } from "./core.js";
import { play } from "./sound.js";

let stack = [];

/**
 * Open a modal. `render(el, close)` fills the body. Returns a promise resolved with close(value).
 */
export function modal({ title, width = 520, render, onKey, cls = "" }) {
  return new Promise(resolve => {
    const root = $("#modalRoot");
    const wrap = document.createElement("div");
    wrap.className = "modal-wrap";
    wrap.innerHTML = `<div class="modal ${cls}" role="dialog" aria-modal="true" style="width:min(${width}px, calc(100vw - 32px))">
      <div class="modal-head"><span>${esc(title)}</span><button class="icon-btn" data-close title="Close (Esc)">✕</button></div>
      <div class="modal-body"></div></div>`;
    root.appendChild(wrap);
    const body = wrap.querySelector(".modal-body");
    const entry = { wrap, onKey, close: null };
    const close = v => {
      if (!wrap.isConnected) return;
      wrap.classList.add("closing");
      setTimeout(() => wrap.remove(), 120);
      stack = stack.filter(s => s !== entry);
      resolve(v);
    };
    entry.close = close;
    stack.push(entry);
    wrap.addEventListener("pointerdown", e => { if (e.target === wrap) close(undefined); });
    wrap.querySelector("[data-close]").onclick = () => close(undefined);
    render(body, close);
    requestAnimationFrame(() => { wrap.classList.add("open"); const f = body.querySelector("[autofocus], input, select, button.primary"); f?.focus(); });
  });
}
export const topModal = () => stack[stack.length - 1];
export function closeTopModal() { const t = topModal(); if (t) { t.close(undefined); return true; } return false; }
export function modalKey(e) {
  const t = topModal();
  if (!t) return false;
  if (e.key === "Escape") { t.close(undefined); return true; }
  if (t.onKey) return t.onKey(e) === true;
  return false;
}

export function confirmBox({ title, html, ok = "Confirm", cancel = "Cancel", danger = false, okCls = "" }) {
  return modal({
    title, width: 440,
    render(el, close) {
      el.innerHTML = `<div class="confirm-text">${html}</div>
        <div class="modal-actions"><button class="btn" data-c>${esc(cancel)}</button>
        <button class="btn primary ${danger ? "danger" : ""} ${okCls}" data-ok>${esc(ok)} <kbd>↩</kbd></button></div>`;
      el.querySelector("[data-c]").onclick = () => close(false);
      el.querySelector("[data-ok]").onclick = () => close(true);
    },
    onKey(e) { if (e.key === "Enter") { topModal().close(true); return true; } },
  });
}

export function toast(msg, { kind = "info", title = "", ms = 4500, sound } = {}) {
  const root = $("#toasts");
  const t = document.createElement("div");
  t.className = "toast " + kind;
  t.innerHTML = (title ? `<div class="toast-title">${esc(title)}</div>` : "") + `<div class="toast-msg">${msg}</div>`;
  root.appendChild(t);
  while (root.children.length > 5) root.firstElementChild.remove();
  requestAnimationFrame(() => t.classList.add("in"));
  const kill = () => { t.classList.remove("in"); setTimeout(() => t.remove(), 200); };
  t.onclick = kill;
  setTimeout(kill, ms);
  if (sound) play(sound);
}
