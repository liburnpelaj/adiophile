// src/ui/toast.js — lightweight, framework-free toasts (live region, hover-to-pause, optional action such as Undo).
const MAX_VISIBLE = 3;
let host = null;
const live = new Map(); // message -> { el, timer }

function ensureHost() {
  if (host && host.isConnected) return host;
  host = document.createElement('div'); host.className = 'toast-host no-drag';
  host.setAttribute('role', 'status'); host.setAttribute('aria-live', 'polite'); host.setAttribute('aria-atomic', 'false');
  document.body.appendChild(host); return host;
}

export function showToast(message, { type = 'info', duration = 3200, actionLabel = '', onAction = null } = {}) {
  const text = String(message || '').trim(); if (!text || typeof document === 'undefined') return { dismiss() {} };
  const h = ensureHost(), existing = live.get(text);
  if (existing) { existing.restart(); return existing.api; } // identical message already showing: just extend it
  while (h.children.length >= MAX_VISIBLE) { const oldest = h.firstElementChild; oldest?._dismiss?.(); if (oldest) oldest.remove(); }
  const el = document.createElement('div'); el.className = `toast toast-${type}`;
  const msg = document.createElement('span'); msg.className = 'toast-msg'; msg.textContent = text; el.appendChild(msg);
  let timer = null, closed = false;
  const dismiss = () => { if (closed) return; closed = true; clearTimeout(timer); live.delete(text); el.classList.add('is-leaving'); setTimeout(() => el.remove(), 180); };
  el._dismiss = () => { closed = true; clearTimeout(timer); live.delete(text); };
  const restart = () => { clearTimeout(timer); if (duration > 0) timer = setTimeout(dismiss, duration); };
  if (actionLabel && typeof onAction === 'function') {
    const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'toast-action'; btn.textContent = actionLabel;
    btn.addEventListener('click', () => { try { onAction(); } finally { dismiss(); } }); el.appendChild(btn);
  }
  const x = document.createElement('button'); x.type = 'button'; x.className = 'toast-close'; x.setAttribute('aria-label', 'Dismiss'); x.textContent = '×'; x.addEventListener('click', dismiss); el.appendChild(x);
  el.addEventListener('mouseenter', () => clearTimeout(timer)); el.addEventListener('mouseleave', restart);
  const api = { dismiss }; live.set(text, { el, restart, api });
  h.appendChild(el); restart(); return api;
}
export const showError = (message, opts = {}) => showToast(message, { type: 'error', duration: 5200, ...opts });
// Undo toast: stays longer so the action is reachable.
export const showUndoToast = (message, onUndo) => showToast(message, { actionLabel: 'Undo', onAction: onUndo, duration: 6500 });