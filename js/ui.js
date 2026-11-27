// Bottom sheets, toasts and small dialogs. The phone's Back button closes the open sheet.
import { $, esc } from './util.js';
import { icon } from './data.js';

let toastTimer;
export function toast(msg, ms = 2200, action) {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(msg)}</span>${action ? `<button class="toast-act">${esc(action.label)}</button>` : ''}`;
  if (action) t.querySelector('.toast-act').onclick = () => { t.classList.remove('show'); action.fn(); };
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), action ? Math.max(ms, 4500) : ms);
}

export function vibrate(ms = 8) {
  if (localStorage.getItem('pp.haptics') === '0') return;
  try { navigator.vibrate?.(ms); } catch { /* ignore */ }
}

// ---- Back-button aware navigation stack ----
// One "guard" history entry catches the Back button; it is re-armed while layers stay open.
const stack = []; // functions that close layers (sheet, editor)
let armed = false;
function arm() { if (!armed) { history.pushState({ pp: 1 }, ''); armed = true; } }
export function pushLayer(closeFn) { stack.push(closeFn); arm(); }
export function popLayer() { const fn = stack.pop(); fn?.(); }
window.addEventListener('popstate', () => {
  armed = false;
  const fn = stack.pop();
  if (fn) { fn(); if (stack.length) arm(); }
});

// ---- Sheets ----
let sheetOpen = false;
let sheetOnClose = null;

function hideSheet() {
  sheetOpen = false;
  $('#sheet').classList.remove('open');
  $('#backdrop').classList.remove('open');
  const cb = sheetOnClose; sheetOnClose = null;
  cb?.();
}

/** Open a bottom sheet. html is the body; mount(bodyEl) wires it up. */
export function openSheet(title, html, mount, { onClose, wide } = {}) {
  const sheet = $('#sheet');
  $('#sheetTitle').textContent = title;
  const body = $('#sheetBody');
  body.innerHTML = html;
  body.scrollTop = 0;
  sheet.classList.toggle('wide', !!wide);
  if (!sheetOpen) {
    sheetOpen = true;
    sheet.classList.add('open');
    $('#backdrop').classList.add('open');
    pushLayer(hideSheet);
  } else {
    const prev = sheetOnClose; sheetOnClose = null; prev?.();
  }
  sheetOnClose = onClose || null;
  mount?.(body);
  return body;
}
export function closeSheet() { if (sheetOpen) popLayer(); }
export const isSheetOpen = () => sheetOpen;

export function initSheet() {
  $('#backdrop').addEventListener('click', closeSheet);
  $('#sheetClose').addEventListener('click', closeSheet);
  // Swipe the handle down to close.
  const sheet = $('#sheet');
  const grip = $('#sheetGrip');
  let y0 = null, dy = 0;
  const start = e => { y0 = e.clientY; dy = 0; sheet.style.transition = 'none'; grip.setPointerCapture(e.pointerId); };
  const move = e => { if (y0 == null) return; dy = Math.max(0, e.clientY - y0); sheet.style.transform = `translateY(${dy}px)`; };
  const end = () => {
    if (y0 == null) return;
    sheet.style.transition = ''; sheet.style.transform = '';
    if (dy > 70) closeSheet();
    y0 = null;
  };
  grip.addEventListener('pointerdown', start);
  grip.addEventListener('pointermove', move);
  grip.addEventListener('pointerup', end);
  grip.addEventListener('pointercancel', end);
}

export function confirmSheet(title, message, okLabel = 'OK', danger = false) {
  return new Promise(res => {
    let answered = false;
    openSheet(title, `
      <p class="muted">${esc(message)}</p>
      <div class="row-btns">
        <button class="btn" data-a="no">Cancel</button>
        <button class="btn ${danger ? 'danger' : 'primary'}" data-a="yes">${esc(okLabel)}</button>
      </div>`, body => {
      body.querySelector('[data-a=no]').onclick = () => closeSheet();
      body.querySelector('[data-a=yes]').onclick = () => { answered = true; res(true); closeSheet(); };
    }, { onClose: () => { if (!answered) res(false); } });
  });
}

export function promptSheet(title, value = '', { placeholder = '', okLabel = 'Save' } = {}) {
  return new Promise(res => {
    let answered = false;
    openSheet(title, `
      <input class="field" id="promptInput" maxlength="60" placeholder="${esc(placeholder)}" value="${esc(value)}">
      <div class="row-btns">
        <button class="btn" data-a="no">Cancel</button>
        <button class="btn primary" data-a="yes">${esc(okLabel)}</button>
      </div>`, body => {
      const inp = body.querySelector('#promptInput');
      const ok = () => { answered = true; res(inp.value.trim()); closeSheet(); };
      body.querySelector('[data-a=no]').onclick = () => closeSheet();
      body.querySelector('[data-a=yes]').onclick = ok;
      inp.addEventListener('keydown', e => { if (e.key === 'Enter') ok(); });
      setTimeout(() => { inp.focus(); inp.select(); }, 250);
    }, { onClose: () => { if (!answered) res(null); } });
  });
}

export function btn(iconName, label, attrs = '', cls = '') {
  return `<button class="btn ${cls}" ${attrs}>${icon(iconName)}<span>${esc(label)}</span></button>`;
}

export async function deliverFile(blob, filename, { share = false } = {}) {
  const file = new File([blob], filename, { type: blob.type });
  if (share && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: filename }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
export const canShareFiles = () => {
  try { return !!navigator.canShare?.({ files: [new File([''], 'a.png', { type: 'image/png' })] }); } catch { return false; }
};
