// The drawing editor: canvas, tools, gestures, layers, frames, palette.
import { $, clamp, hexToU32, u32ToHex, normHex, debounce, esc, loadImageFile, pickFile } from './util.js';
import { icon, TOOLS, PALETTES } from './data.js';
import { composite, cloneDoc, pixelsToCanvas, fitScale, colorsUsed, imageToPixels, blend } from './model.js';
import { openSheet, closeSheet, toast, vibrate, promptSheet, pushLayer, popLayer, btn, deliverFile } from './ui.js';
import { exportPNG, exportGIF, exportSheet, exportProject, defaultScale, scaleChoices, preferShare } from './export.js';

let hooks = {};
let doc = null, fi = 0, li = 0;
let tool = 'pencil', prevTool = 'pencil';
let color = '#1a1c2c';
let recent = [];
const OPT_KEY = 'pp.opts';
const opt = Object.assign({
  size: 1, pixelPerfect: false, mirrorX: false, mirrorY: false, filled: false, globalFill: false,
  grid: true, onion: false, tile: false, mini: true, miniBig: false, offset: false,
}, safeJSON(localStorage.getItem(OPT_KEY)));
function safeJSON(s) { try { return JSON.parse(s || '{}'); } catch { return {}; } }
const saveOpt = () => localStorage.setItem(OPT_KEY, JSON.stringify(opt));
// v2: "Clean" used to start switched on and fought against colouring in; switch it off once.
if ((opt.v || 1) < 2) { opt.pixelPerfect = false; opt.offset = false; opt.v = 2; saveOpt(); }

const view = { scale: 1, ox: 0, oy: 0 };
let undoStack = [], redoStack = [];
let canvas, ctx, dpr = 1, cw = 0, ch = 0;
let artCanvas, artCtx, artImg, artPx, onionCanvas, onionCtx, onionImg, onionPx, flat;
let checker;
let needRender = false;
let hover = null;
let playing = false, playTimer = null, playFrame = 0;
let miniTimer = null, miniFrame = 0;
let sel = null;
let clipboard = null;
let panel = null; // which sheet is showing: 'layers' | 'frames' | 'palette'
let fitPending = false;

const DRAW_TOOLS = ['pencil', 'eraser', 'dither', 'line', 'rect', 'ellipse'];
const MIRROR_TOOLS = [...DRAW_TOOLS, 'fill'];
const saveSoon = debounce(() => doc && hooks.save?.(doc), 600);

// ---------------------------------------------------------------- setup
export function initEditor(h) {
  hooks = h;
  canvas = $('#view');
  ctx = canvas.getContext('2d');
  const pc = document.createElement('canvas');
  pc.width = pc.height = 16;
  const p = pc.getContext('2d');
  p.fillStyle = '#c9cbd3'; p.fillRect(0, 0, 16, 16);
  p.fillStyle = '#a3a6b1'; p.fillRect(0, 0, 8, 8); p.fillRect(8, 8, 8, 8);
  checker = ctx.createPattern(pc, 'repeat');

  $('#toolbar').innerHTML = TOOLS.map(t => `<button class="tool" data-tool="${t.id}" title="${t.label} (${t.key.toUpperCase()})" aria-label="${t.label}">${icon(t.icon)}</button>`).join('');
  $('#toolbar').addEventListener('click', e => { const b = e.target.closest('[data-tool]'); if (b) setTool(b.dataset.tool); });
  $('#optRow').addEventListener('click', onOptClick);
  $('#paletteStrip').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.c) setColor(b.dataset.c);
    else if (b.dataset.add !== undefined) openPalette();
  });
  $('#curColor').addEventListener('click', openPalette);
  $('#edBack').addEventListener('click', () => popLayer());
  $('#edName').addEventListener('click', rename);
  $('#undoBtn').addEventListener('click', () => undo());
  $('#redoBtn').addEventListener('click', () => redo());
  $('#layersBtn').addEventListener('click', openLayers);
  $('#framesBtn').addEventListener('click', openFrames);
  $('#menuBtn').addEventListener('click', openMenu);
  $('#fitBtn').addEventListener('click', fit);
  $('#mini').addEventListener('click', () => { opt.miniBig = !opt.miniBig; saveOpt(); drawMini(); });
  $('#frameNav').addEventListener('click', e => {
    const b = e.target.closest('[data-fn]'); if (!b) return;
    const a = b.dataset.fn;
    if (a === 'prev') goFrame(fi - 1);
    else if (a === 'next') goFrame(fi + 1);
    else if (a === 'play') playing ? stopPlay() : startPlay();
    else if (a === 'list') openFrames();
  });
  $('#selBar').addEventListener('click', e => {
    const b = e.target.closest('[data-sel]'); if (!b) return;
    ({ copy: copySel, cut: cutSel, del: deleteSel, fx: () => flipSel('x'), fy: () => flipSel('y'), done: () => { commitSelection(true); refresh(); } })[b.dataset.sel]?.();
  });

  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);
  canvas.addEventListener('lostpointercapture', onUp); // finger lost without a proper "up"
  window.addEventListener('blur', () => doc && resetInput());
  document.addEventListener('visibilitychange', () => { if (document.hidden && doc) resetInput(); });
  canvas.addEventListener('pointerleave', () => { hover = null; requestRender(); });
  canvas.addEventListener('contextmenu', e => e.preventDefault());
  canvas.addEventListener('wheel', onWheel, { passive: false });
  document.addEventListener('gesturestart', e => e.preventDefault());
  window.addEventListener('keydown', onKey);
  window.addEventListener('keyup', e => { if (e.code === 'Space') spaceDown = false; });

  new ResizeObserver(resize).observe($('#stage'));
}

export function openEditor(d) {
  doc = d;
  fi = 0; li = doc.layers.length - 1;
  undoStack = []; redoStack = [];
  sel = null; stroke = null; playing = false;
  pointers.clear(); ignored.clear(); mode = null; gest = null;
  if (doc.palette.length && !doc.palette.includes(color)) color = doc.palette[0];
  $('#gallery').classList.remove('active');
  $('#editor').classList.add('active');
  ensureBuffers();
  resize();
  fitPending = true;
  fit();
  pushLayer(closeEditorNow);
  refresh();
  startMini();
  if (!localStorage.getItem('pp.tips')) { localStorage.setItem('pp.tips', '1'); setTimeout(openHelp, 400); }
}

function closeEditorNow() {
  if (!doc) return;
  resetInput();
  commitSelection(true);
  stopPlay();
  stopMini();
  saveSoon.cancel();
  const d = doc;
  doc = null;
  $('#editor').classList.remove('active');
  $('#gallery').classList.add('active');
  hooks.exit?.(d);
}
export const editorDoc = () => doc;

function ensureBuffers() {
  const { w, h } = doc;
  if (!artCanvas || artCanvas.width !== w || artCanvas.height !== h) {
    artCanvas = document.createElement('canvas'); artCanvas.width = w; artCanvas.height = h;
    artCtx = artCanvas.getContext('2d');
    artImg = artCtx.createImageData(w, h); artPx = new Uint32Array(artImg.data.buffer);
    onionCanvas = document.createElement('canvas'); onionCanvas.width = w; onionCanvas.height = h;
    onionCtx = onionCanvas.getContext('2d');
    onionImg = onionCtx.createImageData(w, h); onionPx = new Uint32Array(onionImg.data.buffer);
    flat = null;
  }
}

function resize() {
  const r = $('#stage').getBoundingClientRect();
  if (!r.width || !r.height) return;
  dpr = window.devicePixelRatio || 1;
  const first = cw === 0;
  cw = r.width; ch = r.height;
  canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr);
  if ((first || fitPending) && doc) fit();
  requestRender();
}

function fit() {
  if (!doc || !cw) return;
  fitPending = false;
  let s = Math.min((cw - 28) / doc.w, (ch - 28) / doc.h);
  s = s >= 1 ? Math.floor(s) : s;
  view.scale = Math.max(0.2, s);
  view.ox = Math.round((cw - doc.w * view.scale) / 2);
  view.oy = Math.round((ch - doc.h * view.scale) / 2);
  requestRender();
}

function zoomAt(px, py, factor) {
  const ns = clamp(view.scale * factor, 0.2, 100);
  const ax = (px - view.ox) / view.scale, ay = (py - view.oy) / view.scale;
  view.scale = ns;
  view.ox = px - ax * ns; view.oy = py - ay * ns;
  requestRender();
}

// ---------------------------------------------------------------- UI refresh
function refresh() {
  if (!doc) return;
  ensureBuffers();
  li = clamp(li, 0, doc.layers.length - 1);
  fi = clamp(fi, 0, doc.frames.length - 1);
  $('#edName').textContent = doc.name;
  for (const b of document.querySelectorAll('#toolbar .tool')) b.classList.toggle('on', b.dataset.tool === tool);
  renderOptions();
  renderColors();
  updateUndoUI();
  updateFrameNav();
  $('#selBar').classList.toggle('hidden', !sel);
  $('#mini').classList.toggle('hidden', !opt.mini);
  if (panel === 'layers') mountLayers($('#sheetBody'));
  if (panel === 'frames') mountFrames($('#sheetBody'));
  requestRender();
}

function updateUndoUI() {
  $('#undoBtn').disabled = !undoStack.length;
  $('#redoBtn').disabled = !redoStack.length;
}

function updateFrameNav() {
  const n = doc.frames.length;
  const nav = $('#frameNav');
  nav.classList.toggle('hidden', n < 2);
  if (n < 2) return;
  nav.innerHTML = `
    <button data-fn="prev" aria-label="Previous frame">${icon('left')}</button>
    <button data-fn="list" class="fn-count">${fi + 1}/${n}</button>
    <button data-fn="next" aria-label="Next frame">${icon('right')}</button>
    <button data-fn="play" aria-label="Play">${icon(playing ? 'pause' : 'play')}</button>`;
  $('#framesBtn').querySelector('.badge')?.remove();
}

function renderOptions() {
  const o = [];
  const chip = (key, label, on, ic) => `<button class="chip ${on ? 'on' : ''}" data-opt="${key}" ${label ? '' : `aria-label="${key}"`}>${ic ? icon(ic) : ''}${label ? `<span>${label}</span>` : ''}</button>`;
  if (DRAW_TOOLS.includes(tool)) {
    o.push(`<div class="seg">${[1, 2, 3, 4].map(s => `<button class="seg-b ${opt.size === s ? 'on' : ''}" data-size="${s}" aria-label="Brush size ${s}"><i style="width:${s * 3 + 2}px;height:${s * 3 + 2}px"></i></button>`).join('')}</div>`);
  }
  if (tool === 'pencil') o.push(chip('pixelPerfect', 'Clean lines', opt.pixelPerfect, 'wand'));
  if (tool === 'rect' || tool === 'ellipse') o.push(chip('filled', 'Filled', opt.filled));
  if (tool === 'fill') o.push(chip('globalFill', 'Replace all', opt.globalFill));
  if (MIRROR_TOOLS.includes(tool)) o.push(chip('mirrorX', '', opt.mirrorX, 'mirrorx'), chip('mirrorY', '', opt.mirrorY, 'mirrory'));
  if (tool === 'picker') o.push('<span class="hint">Tap a pixel to grab its colour</span>');
  if (tool === 'select') {
    o.push(`<span class="hint">${sel ? 'Drag inside to move' : 'Drag to select'}</span>`);
    if (clipboard) o.push(chip('paste', 'Paste', false, 'paste'));
  }
  if (tool === 'move') o.push('<span class="hint">Drag to move this layer</span>');
  o.push('<span class="spacer"></span>', chip('grid', '', opt.grid, 'grid'));
  $('#optRow').innerHTML = o.join('');
}

function onOptClick(e) {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.size) { opt.size = +b.dataset.size; }
  else if (b.dataset.opt === 'paste') { paste(); return; }
  else if (b.dataset.opt) { opt[b.dataset.opt] = !opt[b.dataset.opt]; }
  saveOpt(); vibrate(); renderOptions(); requestRender();
}

function renderColors() {
  $('#curColor').style.background = color;
  const pal = doc.palette;
  const rec = recent.filter(c => !pal.includes(c)).slice(0, 4);
  const sw = (c, cls = '') => `<button class="sw ${cls} ${c === color ? 'on' : ''}" data-c="${c}" style="background:${c}" aria-label="${c}"></button>`;
  $('#paletteStrip').innerHTML = [
    ...rec.map(c => sw(c, 'recent')),
    rec.length ? '<span class="sep"></span>' : '',
    ...pal.map(c => sw(c)),
    `<button class="sw add" data-add aria-label="Edit palette">${icon('plus')}</button>`,
  ].join('');
  const on = $('#paletteStrip .sw.on');
  on?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
}

function setColor(c) {
  color = c;
  if (tool === 'eraser' || tool === 'move' || tool === 'picker') setTool('pencil');
  vibrate(4);
  renderColors();
}
function addRecent(c) { recent = [c, ...recent.filter(x => x !== c)].slice(0, 8); }

function setTool(t) {
  if (tool === 'select' && t !== 'select') commitSelection(true);
  if (t === 'picker' && tool !== 'picker') prevTool = tool;
  tool = t;
  vibrate();
  refresh();
}

// ---------------------------------------------------------------- rendering
function requestRender() {
  if (needRender) return;
  needRender = true;
  requestAnimationFrame(render);
}

function render() {
  needRender = false;
  if (!doc || !cw) return;
  const { w, h } = doc, s = view.scale, x0 = view.ox, y0 = view.oy;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#0d0e12';
  ctx.fillRect(0, 0, cw, ch);
  ctx.imageSmoothingEnabled = false;

  flat = composite(doc, playing ? playFrame : fi, flat);
  artPx.set(flat);
  artCtx.putImageData(artImg, 0, 0);

  if (opt.tile) {
    ctx.globalAlpha = 0.5;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (dx || dy) ctx.drawImage(artCanvas, x0 + dx * w * s, y0 + dy * h * s, w * s, h * s);
    }
    ctx.globalAlpha = 1;
  }
  ctx.fillStyle = checker;
  ctx.fillRect(x0, y0, w * s, h * s);

  if (opt.onion && !playing && doc.frames.length > 1) {
    const onion = (i, a) => {
      if (i < 0 || i >= doc.frames.length) return;
      composite(doc, i, onionPx);
      onionCtx.putImageData(onionImg, 0, 0);
      ctx.globalAlpha = a;
      ctx.drawImage(onionCanvas, x0, y0, w * s, h * s);
      ctx.globalAlpha = 1;
    };
    onion(fi - 1, 0.32);
    onion(fi + 1, 0.14);
  }
  ctx.drawImage(artCanvas, x0, y0, w * s, h * s);

  const px = v => Math.round(v * dpr) / dpr + 0.5 / dpr;
  ctx.lineWidth = 1 / dpr;
  if (opt.grid && !playing) {
    if (s >= 6) {
      ctx.strokeStyle = 'rgba(20,20,30,0.16)';
      ctx.beginPath();
      for (let x = 1; x < w; x++) { const X = px(x0 + x * s); ctx.moveTo(X, y0); ctx.lineTo(X, y0 + h * s); }
      for (let y = 1; y < h; y++) { const Y = px(y0 + y * s); ctx.moveTo(x0, Y); ctx.lineTo(x0 + w * s, Y); }
      ctx.stroke();
    }
    const major = Math.max(w, h) >= 64 ? 16 : 8;
    if (s * major >= 20 && (w > major || h > major)) {
      ctx.strokeStyle = 'rgba(124,92,255,0.45)';
      ctx.beginPath();
      for (let x = major; x < w; x += major) { const X = px(x0 + x * s); ctx.moveTo(X, y0); ctx.lineTo(X, y0 + h * s); }
      for (let y = major; y < h; y += major) { const Y = px(y0 + y * s); ctx.moveTo(x0, Y); ctx.lineTo(x0 + w * s, Y); }
      ctx.stroke();
    }
  }
  if (MIRROR_TOOLS.includes(tool) && (opt.mirrorX || opt.mirrorY)) {
    ctx.save();
    ctx.strokeStyle = '#ff4d6d'; ctx.lineWidth = 1.5; ctx.setLineDash([5, 4]);
    ctx.beginPath();
    if (opt.mirrorX) { ctx.moveTo(x0 + w * s / 2, y0 - 8); ctx.lineTo(x0 + w * s / 2, y0 + h * s + 8); }
    if (opt.mirrorY) { ctx.moveTo(x0 - 8, y0 + h * s / 2); ctx.lineTo(x0 + w * s + 8, y0 + h * s / 2); }
    ctx.stroke();
    ctx.restore();
  }
  ctx.strokeStyle = 'rgba(255,255,255,0.18)';
  ctx.strokeRect(px(x0) - 1, px(y0) - 1, w * s + 1, h * s + 1);

  if (sel) {
    ctx.save();
    const r = [px(x0 + sel.x * s), px(y0 + sel.y * s), sel.w * s, sel.h * s];
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 5]);
    ctx.strokeStyle = '#000'; ctx.strokeRect(...r);
    ctx.lineDashOffset = 5; ctx.strokeStyle = '#fff'; ctx.strokeRect(...r);
    ctx.restore();
  }

  const cur = stroke && stroke.ptype !== 'mouse' && opt.offset && stroke.last ? stroke.last : hover;
  if (cur && !playing && (DRAW_TOOLS.includes(tool) || tool === 'fill' || tool === 'picker')) {
    const size = DRAW_TOOLS.includes(tool) ? opt.size : 1;
    const off = -Math.floor((size - 1) / 2);
    ctx.save();
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#fff';
    ctx.strokeRect(px(x0 + (cur.x + off) * s), px(y0 + (cur.y + off) * s), size * s, size * s);
    ctx.strokeStyle = 'rgba(0,0,0,.6)';
    ctx.strokeRect(px(x0 + (cur.x + off) * s) - 1, px(y0 + (cur.y + off) * s) - 1, size * s + 2, size * s + 2);
    ctx.restore();
  }
  if (!miniTimer && !stroke) drawMini(); // skip while drawing to keep strokes smooth
}

function drawMini() {
  const m = $('#mini');
  if (!doc || !opt.mini) return;
  const box = opt.miniBig ? 132 : 68;
  const s = fitScale(doc.w, doc.h, box);
  const f = doc.frames.length > 1 && miniTimer ? miniFrame % doc.frames.length : fi;
  pixelsToCanvas(composite(doc, f), doc.w, doc.h, s, m);
}
function startMini() {
  stopMini();
  drawMini();
  if (doc.frames.length > 1) {
    miniTimer = setInterval(() => { miniFrame++; drawMini(); }, 1000 / (doc.fps || 8));
  }
}
function stopMini() { clearInterval(miniTimer); miniTimer = null; }

// ---------------------------------------------------------------- input
const pointers = new Map();
const ignored = new Set(); // stray touches (palm, thumb holding the phone) we deliberately skip
let mode = null, gest = null, stroke = null, spaceDown = false;
// A 2nd finger within this time of the 1st turns the touch into zoom/move (and wipes the few
// pixels the 1st finger painted). Later than this, mid-stroke, it's a resting thumb: ignored.
const PINCH_WINDOW_MS = 600;
const TAP_SPREAD_MS = 300; // two-finger tap: fingers down within this of each other

// Forget every finger and finish what was happening. Used when the phone may have
// swallowed a "finger lifted" event, so a ghost finger can never get stuck.
function resetInput(why = 'reset') {
  rec(null, why);
  if (stroke) endStroke();
  pointers.clear();
  ignored.clear();
  mode = null; gest = null;
}

// ---- Problem report: remembers the last few hundred touches so a bug can be replayed.
const inputLog = [];
let lastMoveLog = 0;
function rec(e, note) {
  if (e && e.type === 'pointermove') {
    if (e.timeStamp - lastMoveLog < 40) return; // keep moves light
    lastMoveLog = e.timeStamp;
  }
  const t = Math.round(e ? e.timeStamp : performance.now());
  const p = e ? pos(e) : null;
  inputLog.push([t, note || e.type, e ? `${e.pointerType}#${e.pointerId}${e.isPrimary ? '*' : ''}` : '',
    p ? `${Math.round(p.x)},${Math.round(p.y)}` : '', `mode=${mode}`, `tool=${tool}`, `stroke=${stroke ? stroke.kind : '-'}`,
    `fingers=${pointers.size}`, `ignored=${ignored.size}`].join(' '));
  if (inputLog.length > 500) inputLog.splice(0, inputLog.length - 400);
}
export function problemReport() {
  const lines = [
    'Pixel Pocket drawing report',
    `when: ${new Date().toISOString()}`,
    `device: ${navigator.userAgent}`,
    `screen: ${innerWidth}x${innerHeight} @${devicePixelRatio}  touchpoints=${navigator.maxTouchPoints}`,
    doc ? `art: ${doc.w}x${doc.h} frames=${doc.frames.length} frame=${fi + 1} layers=${doc.layers.length} layer=${li + 1} zoom=${view.scale.toFixed(1)}` : 'art: (none open)',
    `tool=${tool} colour=${color} options=${JSON.stringify(opt)}`,
    `undo=${undoStack.length} redo=${redoStack.length} selection=${sel ? `${sel.w}x${sel.h}${sel.float ? ' floating' : ''}` : 'none'}`,
    '--- last touches (time, event, pointer, x,y, state) ---',
    ...inputLog,
  ];
  return lines.join('\n');
}

function pos(e) { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
function toArt(p, touch) {
  const yOff = touch && opt.offset ? 56 : 0;
  return { x: Math.floor((p.x - view.ox) / view.scale), y: Math.floor((p.y - yOff - view.oy) / view.scale) };
}

function onDown(e) {
  if (!doc) return;
  e.preventDefault();
  const touch = e.pointerType === 'touch', mouse = e.pointerType === 'mouse';
  rec(e);
  // A "primary" touch is the first finger on the screen, so any fingers we still
  // remember are ghosts whose lift event got lost. Clear them.
  if (touch && e.isPrimary && (pointers.size || ignored.size)) resetInput('ghost-cleared');
  // Palm rejection: while a stylus is drawing, ignore fingers.
  if (touch && [...pointers.values()].some(q => q.type === 'pen')) { ignored.add(e.pointerId); rec(e, 'ignored-palm'); return; }
  // A finger that lands well after a stroke started is a stray touch, not a pinch.
  if (mode === 'draw' && stroke && e.timeStamp - stroke.t0 > PINCH_WINDOW_MS) { ignored.add(e.pointerId); rec(e, 'ignored-stray'); return; }
  try { canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  const p = pos(e);
  pointers.set(e.pointerId, { ...p, sx: p.x, sy: p.y, lx: p.x, ly: p.y, type: e.pointerType, t: e.timeStamp });
  if (playing) stopPlay();
  if (mouse && (e.button === 1 || spaceDown)) { mode = 'pan'; return; }
  if (mouse && e.button === 2) { const a = toArt(p); pickAt(a.x, a.y); mode = null; pointers.delete(e.pointerId); return; }
  if (pointers.size === 1) {
    mode = 'draw';
    beginStroke(toArt(p, !mouse), e.pointerType, e.timeStamp);
  } else {
    if (mode === 'draw') cancelStroke();
    if (mode !== 'gesture') {
      const times = [...pointers.values()].map(q => q.t);
      mode = 'gesture';
      gest = { t: Math.min(...times), spread: Math.max(...times) - Math.min(...times), maxPts: 0, moved: 0 };
    }
    gest.maxPts = Math.max(gest.maxPts, pointers.size);
    resetPinch();
  }
}

function resetPinch() {
  const ps = [...pointers.values()];
  if (ps.length < 2) { gest.base = null; return; }
  const [a, b] = ps;
  gest.base = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, view: { ...view } };
}

function onMove(e) {
  if (!doc) return;
  const p = pos(e);
  const pt = pointers.get(e.pointerId);
  const mouse = e.pointerType === 'mouse';
  if (mouse) { const a = toArt(p); if (!hover || a.x !== hover.x || a.y !== hover.y) { hover = a; requestRender(); } }
  if (!pt) return;
  rec(e);
  const dx = p.x - pt.lx, dy = p.y - pt.ly;
  pt.x = p.x; pt.y = p.y; pt.lx = p.x; pt.ly = p.y;
  if (mode === 'pan') { view.ox += dx; view.oy += dy; requestRender(); return; }
  if (mode === 'gesture') {
    gest.moved = Math.max(gest.moved, Math.hypot(pt.x - pt.sx, pt.y - pt.sy));
    const b = gest.base;
    if (!b) return;
    const [a, c] = [...pointers.values()];
    const d = Math.hypot(a.x - c.x, a.y - c.y) || 1;
    const mx = (a.x + c.x) / 2, my = (a.y + c.y) / 2;
    const ns = clamp(b.view.scale * d / b.d, 0.2, 100);
    const ax = (b.mx - b.view.ox) / b.view.scale, ay = (b.my - b.view.oy) / b.view.scale;
    view.scale = ns; view.ox = mx - ax * ns; view.oy = my - ay * ns;
    requestRender();
    return;
  }
  if (mode === 'draw') moveStroke(toArt(p, !mouse), p, pt);
}

function onUp(e) {
  if (ignored.delete(e.pointerId)) { rec(e, e.type + '(ignored)'); return; }
  if (!pointers.has(e.pointerId)) return;
  rec(e);
  pointers.delete(e.pointerId);
  if (mode === 'gesture') {
    if (pointers.size === 0) {
      // Only a deliberate tap counts: fingers down together, quick, and still.
      const quick = e.timeStamp - gest.t < 350 && gest.spread < TAP_SPREAD_MS && gest.moved < 14;
      if (quick && e.type === 'pointerup') {
        rec(e, gest.maxPts === 2 ? 'two-finger-undo' : gest.maxPts === 3 ? 'three-finger-redo' : 'tap');
        if (gest.maxPts === 2) undo(true);
        else if (gest.maxPts === 3) redo(true);
      }
      mode = null; gest = null;
    } else resetPinch();
    return;
  }
  if (mode === 'draw') endStroke();
  if (pointers.size === 0) mode = null;
}

function onWheel(e) {
  if (!doc) return;
  e.preventDefault();
  const p = pos(e);
  if (e.ctrlKey || !e.shiftKey) zoomAt(p.x, p.y, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)));
  else { view.ox -= e.deltaY; requestRender(); }
}

function onKey(e) {
  if (!doc || !$('#editor').classList.contains('active')) return;
  if (e.target.closest('input, textarea, select')) return;
  if (document.querySelector('#sheet.open')) return;
  const k = e.key.toLowerCase();
  const mod = e.ctrlKey || e.metaKey;
  if (e.code === 'Space') { spaceDown = true; e.preventDefault(); return; }
  if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (mod && k === 'y') { e.preventDefault(); redo(); return; }
  if (mod && k === 'c') { if (sel) { e.preventDefault(); copySel(); } return; }
  if (mod && k === 'x') { if (sel) { e.preventDefault(); cutSel(); } return; }
  if (mod && k === 'v') { e.preventDefault(); paste(); return; }
  if (mod) return;
  if ((k === 'delete' || k === 'backspace') && sel) { deleteSel(); return; }
  if (k === 'escape') { commitSelection(true); refresh(); return; }
  const t = TOOLS.find(t => t.key === k);
  if (t) { setTool(t.id); return; }
  if (k === '[') { opt.size = Math.max(1, opt.size - 1); saveOpt(); renderOptions(); requestRender(); }
  else if (k === ']') { opt.size = Math.min(4, opt.size + 1); saveOpt(); renderOptions(); requestRender(); }
  else if (k === '=' || k === '+') zoomAt(cw / 2, ch / 2, 1.25);
  else if (k === '-') zoomAt(cw / 2, ch / 2, 0.8);
  else if (k === '0') fit();
  else if (k === ',') goFrame(fi - 1);
  else if (k === '.') goFrame(fi + 1);
  else if (k === 'enter') playing ? stopPlay() : startPlay();
  else if (k === 'x' && doc.palette.length) {
    // jump to the next palette colour
    const i = doc.palette.indexOf(color);
    setColor(doc.palette[(i + 1) % doc.palette.length]);
  }
}

// ---------------------------------------------------------------- drawing
// While a stroke is going, it always paints into the frame/layer it started on,
// even if the frame or layer changes underneath it.
const curCel = () => (stroke && stroke.cel) || doc.frames[fi].cels[li];
const inBounds = (x, y) => x >= 0 && y >= 0 && x < doc.w && y < doc.h;

function beginStroke(a, ptype, t0 = performance.now()) {
  if (tool === 'picker') { stroke = { kind: 'pick', ptype, t0 }; pickAt(a.x, a.y); return; }
  if (tool === 'select') { selDown(a, ptype); if (stroke) stroke.t0 = t0; return; }
  if (!doc.layers[li].visible) { toast('This layer is hidden. Show it in Layers to draw.'); stroke = null; mode = null; return; }
  const cel = doc.frames[fi].cels[li];
  stroke = { kind: tool, ptype, t0, cel, f: fi, l: li, before: cel.slice(), start: a, last: a, pts: [], visited: new Map(), moved: false, cancelled: false };
  if (tool === 'fill') { fillAt(a.x, a.y); requestRender(); return; }
  if (tool === 'move') return;
  if (tool === 'pencil' || tool === 'eraser' || tool === 'dither') drawSegment(a, a);
  else shapePreview(a);
  requestRender();
}

function moveStroke(a, p, pt) {
  if (!stroke) return;
  if (!stroke.moved && Math.hypot(p.x - pt.sx, p.y - pt.sy) > 8) stroke.moved = true;
  if (stroke.kind === 'pick') { pickAt(a.x, a.y); return; }
  if (stroke.kind === 'select') { selMove(a); return; }
  if (stroke.cancelled || stroke.kind === 'fill') return;
  if (a.x === stroke.last.x && a.y === stroke.last.y) return;
  const k = stroke.kind;
  if (k === 'pencil' || k === 'eraser' || k === 'dither') drawSegment(stroke.last, a);
  else if (k === 'move') moveLayer(a);
  else shapePreview(a);
  stroke.last = a;
  requestRender();
}

function endStroke() {
  if (!stroke) return;
  const s = stroke;
  stroke = null;
  if (s.kind === 'pick') { if (tool === 'picker') setTool(prevTool === 'picker' ? 'pencil' : prevTool); return; }
  if (s.kind === 'select') { selUp(s); return; }
  if (s.cancelled) { requestRender(); return; }
  if (commitCel(s.before, s) && s.kind !== 'eraser' && s.kind !== 'move') { addRecent(color); renderColors(); }
  requestRender();
}

function cancelStroke() {
  if (!stroke) return;
  if (stroke.before && stroke.cel) stroke.cel.set(stroke.before);
  stroke = null;
  requestRender();
}

function sameArr(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function commitCel(before, s) {
  const cel = s ? s.cel : curCel();
  if (sameArr(before, cel)) return false;
  pushUndo({ t: 'cel', f: s ? s.f : fi, l: s ? s.l : li, before, after: cel.slice() });
  changed();
  return true;
}

function forMirror(x, y, fn) {
  fn(x, y);
  const mx = doc.w - 1 - x, my = doc.h - 1 - y;
  if (opt.mirrorX) fn(mx, y);
  if (opt.mirrorY) fn(x, my);
  if (opt.mirrorX && opt.mirrorY) fn(mx, my);
}

function put(x, y, c) {
  const cel = curCel();
  const dither = stroke?.kind === 'dither';
  forMirror(x, y, (px, py) => {
    if (!inBounds(px, py)) return;
    if (dither && ((px + py) & 1)) return;
    cel[py * doc.w + px] = c;
  });
}

function brush(x, y, c) {
  const s = opt.size;
  if (s === 1) { put(x, y, c); return; }
  const off = -Math.floor((s - 1) / 2);
  for (let dy = 0; dy < s; dy++) for (let dx = 0; dx < s; dx++) put(x + dx + off, y + dy + off, c);
}

function restorePt(x, y) {
  const cel = curCel();
  forMirror(x, y, (px, py) => { if (inBounds(px, py)) cel[py * doc.w + px] = stroke.before[py * doc.w + px]; });
}

function line(x0, y0, x1, y1, fn) {
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (let guard = 0; guard < 4096; guard++) {
    fn(x0, y0);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
  }
}

function drawSegment(a, b) {
  const c = stroke.kind === 'eraser' ? 0 : hexToU32(color);
  const pp = stroke.kind === 'pencil' && opt.size === 1 && opt.pixelPerfect;
  const pts = stroke.pts, visited = stroke.visited;
  line(a.x, a.y, b.x, b.y, (x, y) => {
    const last = pts[pts.length - 1];
    if (last && last.x === x && last.y === y) return;
    pts.push({ x, y });
    const key = y * doc.w + x;
    const seen = visited.get(key) || 0;
    visited.set(key, seen + 1);
    brush(x, y, c);
    if (pp && pts.length >= 3) {
      const p0 = pts[pts.length - 3], p1 = pts[pts.length - 2], p2 = pts[pts.length - 1];
      const diag = Math.abs(p0.x - p2.x) === 1 && Math.abs(p0.y - p2.y) === 1;
      const corner = (p1.x === p0.x && p1.y === p2.y) || (p1.y === p0.y && p1.x === p2.x);
      // Only trim a corner the finger passed exactly once (a clean outline), never a
      // pixel it scribbled over again while colouring in, and never the pixel under the finger.
      const k1 = p1.y * doc.w + p1.x;
      if (diag && corner && visited.get(k1) === 1 && k1 !== key) { restorePt(p1.x, p1.y); visited.delete(k1); pts.splice(pts.length - 2, 1); }
    }
    if (pts.length > 64) pts.splice(0, pts.length - 8);
  });
}

function shapePreview(a) {
  const cel = curCel();
  cel.set(stroke.before);
  const s = stroke.start;
  const c = hexToU32(color);
  if (stroke.kind === 'line') line(s.x, s.y, a.x, a.y, (x, y) => brush(x, y, c));
  else if (stroke.kind === 'rect') rectShape(s, a, c);
  else if (stroke.kind === 'ellipse') ellipseShape(s, a, c);
}

function rectShape(a, b, c) {
  const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x), y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y);
  if (opt.filled) { for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) put(x, y, c); return; }
  for (let x = x0; x <= x1; x++) { brush(x, y0, c); brush(x, y1, c); }
  for (let y = y0; y <= y1; y++) { brush(x0, y, c); brush(x1, y, c); }
}

function ellipseShape(a, b, c) {
  let x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x), y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y);
  if (x1 - x0 < 2 || y1 - y0 < 2) { rectShape({ x: x0, y: y0 }, { x: x1, y: y1 }, c); return; }
  const rows = new Map();
  const plot = (x, y) => {
    const r = rows.get(y);
    if (!r) rows.set(y, [x, x]); else { r[0] = Math.min(r[0], x); r[1] = Math.max(r[1], x); }
    if (!opt.filled) brush(x, y, c);
  };
  // Zingl's ellipse-in-rectangle algorithm.
  let A = x1 - x0, B = y1 - y0, b1 = B & 1;
  let dx = 4 * (1 - A) * B * B, dy = 4 * (b1 + 1) * A * A;
  let err = dx + dy + b1 * A * A, e2;
  y0 += (B + 1) >> 1; y1 = y0 - b1;
  A *= 8 * A; b1 = 8 * B * B;
  do {
    plot(x1, y0); plot(x0, y0); plot(x0, y1); plot(x1, y1);
    e2 = 2 * err;
    if (e2 <= dy) { y0++; y1--; err += dy += A; }
    if (e2 >= dx || 2 * err > dy) { x0++; x1--; err += dx += b1; }
  } while (x0 <= x1);
  while (y0 - y1 <= B) {
    plot(x0 - 1, y0); plot(x1 + 1, y0++);
    plot(x0 - 1, y1); plot(x1 + 1, y1--);
  }
  if (opt.filled) for (const [y, [l, r]] of rows) for (let x = l; x <= r; x++) put(x, y, c);
}

function fillAt(x, y) {
  if (!inBounds(x, y)) return;
  const c = hexToU32(color);
  const cel = curCel();
  const seeds = [];
  forMirror(x, y, (a, b) => { if (inBounds(a, b)) seeds.push([a, b]); });
  for (const [sx, sy] of seeds) flood(cel, sx, sy, c);
}

function flood(cel, x, y, c) {
  const { w, h } = doc;
  const t = cel[y * w + x];
  if (t === c) return;
  if (opt.globalFill) { for (let i = 0; i < cel.length; i++) if (cel[i] === t) cel[i] = c; return; }
  const st = [y * w + x];
  while (st.length) {
    const i = st.pop();
    if (cel[i] !== t) continue;
    cel[i] = c;
    const px = i % w;
    if (px > 0) st.push(i - 1);
    if (px < w - 1) st.push(i + 1);
    if (i >= w) st.push(i - w);
    if (i < w * (h - 1)) st.push(i + w);
  }
}

function moveLayer(a) {
  const dx = a.x - stroke.start.x, dy = a.y - stroke.start.y;
  const { w, h } = doc;
  const cel = curCel(), b = stroke.before;
  cel.fill(0);
  for (let y = 0; y < h; y++) {
    const sy = y - dy; if (sy < 0 || sy >= h) continue;
    for (let x = 0; x < w; x++) {
      const sx = x - dx; if (sx < 0 || sx >= w) continue;
      cel[y * w + x] = b[sy * w + sx];
    }
  }
}

function pickAt(x, y) {
  if (!inBounds(x, y)) return;
  const c = composite(doc, fi)[y * doc.w + x];
  if (!c) return;
  const hex = u32ToHex(c);
  if (hex !== color) { color = hex; renderColors(); vibrate(4); }
}

// ---------------------------------------------------------------- selection
function selDown(a, ptype) {
  const inside = sel && a.x >= sel.x && a.y >= sel.y && a.x < sel.x + sel.w && a.y < sel.y + sel.h;
  if (inside) {
    if (!sel.float && !lift()) return;
    stroke = { kind: 'select', mode: 'drag', start: a, ox: sel.x, oy: sel.y, ptype };
    return;
  }
  commitSelection(true);
  if (!doc.layers[li].visible) { toast('This layer is hidden'); refresh(); return; }
  const x = clamp(a.x, 0, doc.w - 1), y = clamp(a.y, 0, doc.h - 1);
  stroke = { kind: 'select', mode: 'new', start: { x, y }, ptype, moved: false };
  sel = { x, y, w: 1, h: 1, float: null };
  refresh();
}

function selMove(a) {
  const s = stroke;
  if (s.mode === 'drag') {
    sel.x = s.ox + (a.x - s.start.x);
    sel.y = s.oy + (a.y - s.start.y);
    stampFloat();
  } else {
    const ax = clamp(a.x, 0, doc.w - 1), ay = clamp(a.y, 0, doc.h - 1);
    sel.x = Math.min(s.start.x, ax); sel.y = Math.min(s.start.y, ay);
    sel.w = Math.abs(ax - s.start.x) + 1; sel.h = Math.abs(ay - s.start.y) + 1;
  }
  requestRender();
}

function selUp(s) {
  if (s.mode === 'new' && !s.moved && sel && sel.w * sel.h === 1) sel = null;
  refresh();
}

function lift() {
  // Clip the selection to the canvas first.
  const x0 = Math.max(0, sel.x), y0 = Math.max(0, sel.y);
  const x1 = Math.min(doc.w, sel.x + sel.w), y1 = Math.min(doc.h, sel.y + sel.h);
  if (x1 <= x0 || y1 <= y0) { sel = null; refresh(); return false; }
  Object.assign(sel, { x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
  const cel = curCel(), w = doc.w;
  sel.before = cel.slice();
  const px = new Uint32Array(sel.w * sel.h);
  for (let y = 0; y < sel.h; y++) for (let x = 0; x < sel.w; x++) {
    const i = (sel.y + y) * w + sel.x + x;
    px[y * sel.w + x] = cel[i];
    cel[i] = 0;
  }
  sel.base = cel.slice();
  sel.float = { px, w: sel.w, h: sel.h };
  sel.layer = li; sel.frame = fi;
  return true;
}

function stampFloat() {
  const cel = doc.frames[sel.frame]?.cels[sel.layer];
  if (!cel) return;
  cel.set(sel.base);
  const f = sel.float, { w, h } = doc;
  for (let y = 0; y < f.h; y++) for (let x = 0; x < f.w; x++) {
    const c = f.px[y * f.w + x];
    if (!c) continue;
    const X = sel.x + x, Y = sel.y + y;
    if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
    cel[Y * w + X] = c;
  }
}

function commitSelection(clear) {
  if (!sel) return;
  if (sel.float) {
    const cel = doc.frames[sel.frame]?.cels[sel.layer];
    if (cel && !sameArr(sel.before, cel)) {
      pushUndo({ t: 'cel', f: sel.frame, l: sel.layer, before: sel.before, after: cel.slice() });
      changed();
    }
    sel.float = null; sel.before = null; sel.base = null;
  }
  if (clear) sel = null;
}

function selRegion() {
  if (sel.float) return { px: sel.float.px.slice(), w: sel.float.w, h: sel.float.h };
  const x0 = Math.max(0, sel.x), y0 = Math.max(0, sel.y);
  const w = Math.min(doc.w, sel.x + sel.w) - x0, h = Math.min(doc.h, sel.y + sel.h) - y0;
  const px = new Uint32Array(Math.max(0, w * h));
  const cel = curCel();
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px[y * w + x] = cel[(y0 + y) * doc.w + x0 + x];
  return { px, w, h };
}

function copySel() {
  if (!sel) return;
  clipboard = { ...selRegion(), x: sel.x, y: sel.y };
  toast('Copied — use Paste on any frame or layer');
  renderOptions();
}
function cutSel() { if (!sel) return; copySel(); deleteSel(); }
function deleteSel() {
  if (!sel) return;
  if (!sel.float && !lift()) return;
  sel.float.px.fill(0);
  stampFloat();
  commitSelection(true);
  refresh();
}
function flipSel(axis) {
  if (!sel) return;
  if (!sel.float && !lift()) return;
  const f = sel.float, out = new Uint32Array(f.px.length);
  for (let y = 0; y < f.h; y++) for (let x = 0; x < f.w; x++) {
    const sx = axis === 'x' ? f.w - 1 - x : x, sy = axis === 'y' ? f.h - 1 - y : y;
    out[y * f.w + x] = f.px[sy * f.w + sx];
  }
  f.px = out;
  stampFloat();
  requestRender();
}
function paste() {
  if (!clipboard) { toast('Nothing copied yet'); return; }
  commitSelection(true);
  if (!doc.layers[li].visible) { toast('This layer is hidden'); return; }
  if (tool !== 'select') { tool = 'select'; }
  const cel = curCel();
  const x = clamp(clipboard.x, 0, Math.max(0, doc.w - clipboard.w)), y = clamp(clipboard.y, 0, Math.max(0, doc.h - clipboard.h));
  sel = { x, y, w: clipboard.w, h: clipboard.h, float: { px: clipboard.px.slice(), w: clipboard.w, h: clipboard.h }, before: cel.slice(), base: cel.slice(), layer: li, frame: fi };
  stampFloat();
  refresh();
  toast('Pasted — drag it into place');
}

// ---------------------------------------------------------------- undo
function pushUndo(e) {
  undoStack.push(e);
  if (undoStack.length > 150) undoStack.shift();
  redoStack.length = 0;
  updateUndoUI();
}
const snap = () => ({ doc: cloneDoc(doc), fi, li });
function restoreSnap(s) {
  const d = cloneDoc(s.doc);
  const sizeChanged = d.w !== doc.w || d.h !== doc.h;
  Object.assign(doc, { w: d.w, h: d.h, layers: d.layers, frames: d.frames, fps: d.fps });
  fi = s.fi; li = s.li;
  if (sizeChanged) { ensureBuffers(); fit(); }
}
function apply(e, which) {
  if (e.t === 'cel') {
    const f = doc.frames[e.f];
    if (f && f.cels[e.l] && f.cels[e.l].length === e[which].length) { f.cels[e.l].set(e[which]); fi = e.f; li = e.l; }
  } else restoreSnap(e[which]);
}
function undo(gesture) {
  if (stroke) cancelStroke();
  commitSelection(true);
  const e = undoStack.pop();
  if (!e) { if (gesture) toast('Nothing to undo'); refresh(); return; }
  apply(e, 'before');
  redoStack.push(e);
  vibrate(10);
  if (gesture) toast('Undo', 700);
  changed();
  refresh();
  startMini();
}
function redo(gesture) {
  if (stroke) cancelStroke();
  commitSelection(true);
  const e = redoStack.pop();
  if (!e) { if (gesture) toast('Nothing to redo'); return; }
  apply(e, 'after');
  undoStack.push(e);
  vibrate(10);
  if (gesture) toast('Redo', 700);
  changed();
  refresh();
  startMini();
}
function structural(fn) {
  if (stroke) cancelStroke();
  commitSelection(true);
  const before = snap();
  fn();
  pushUndo({ t: 'doc', before, after: snap() });
  changed();
  refresh();
  startMini();
}

function changed() {
  doc.updatedAt = Date.now();
  saveSoon();
  updateUndoUI();
}

// ---------------------------------------------------------------- frames / play
function goFrame(i) {
  const n = doc.frames.length;
  if (n < 2) return;
  commitSelection(true);
  fi = (i + n) % n;
  refresh();
}
function startPlay() {
  if (doc.frames.length < 2) return;
  stopPlay();
  playing = true; playFrame = fi;
  playTimer = setInterval(() => { playFrame = (playFrame + 1) % doc.frames.length; requestRender(); }, 1000 / (doc.fps || 8));
  updateFrameNav(); requestRender();
}
function stopPlay() {
  if (!playing) return;
  clearInterval(playTimer); playTimer = null; playing = false;
  if (doc) { updateFrameNav(); requestRender(); }
}

// ---------------------------------------------------------------- sheets
function rename() {
  promptSheet('Name this art', doc.name, { placeholder: 'My art' }).then(v => {
    if (v) { doc.name = v; changed(); refresh(); }
  });
}

function drawThumb(canvasEl, px, box = 44) {
  pixelsToCanvas(px, doc.w, doc.h, fitScale(doc.w, doc.h, box), canvasEl);
}

function openLayers() {
  panel = 'layers';
  openSheet('Layers', '', mountLayers, { onClose: () => { if (panel === 'layers') panel = null; } });
}
function mountLayers(body) {
  const rows = doc.layers.map((L, i) => ({ L, i })).reverse().map(({ L, i }) => `
    <div class="list-row ${i === li ? 'on' : ''}" data-li="${i}">
      <button class="icon-btn" data-vis="${i}" aria-label="Show or hide">${icon(L.visible ? 'eye' : 'eyeoff')}</button>
      <canvas class="thumb-sm" data-lt="${i}"></canvas>
      <span class="grow">${esc(L.name)}</span>
      <span class="muted small">${Math.round((L.opacity ?? 1) * 100)}%</span>
    </div>`).join('');
  body.innerHTML = `
    <div class="list">${rows}</div>
    <label class="slider-row"><span>Opacity</span><input type="range" min="0" max="100" value="${Math.round((doc.layers[li].opacity ?? 1) * 100)}" id="layerOp"><b id="layerOpV">${Math.round((doc.layers[li].opacity ?? 1) * 100)}%</b></label>
    <div class="btn-grid">
      ${btn('plus', 'New layer', 'data-la="add"')}
      ${btn('copy', 'Duplicate', 'data-la="dup"')}
      ${btn('up', 'Move up', 'data-la="up"')}
      ${btn('down', 'Move down', 'data-la="down"')}
      ${btn('merge', 'Merge down', 'data-la="merge"')}
      ${btn('edit', 'Rename', 'data-la="rename"')}
      ${btn('trash', 'Delete', 'data-la="del"', 'danger')}
    </div>`;
  for (const c of body.querySelectorAll('[data-lt]')) drawThumb(c, doc.frames[fi].cels[+c.dataset.lt]);
  body.onclick = e => {
    const vis = e.target.closest('[data-vis]');
    if (vis) { const L = doc.layers[+vis.dataset.vis]; L.visible = !L.visible; changed(); refresh(); return; }
    const row = e.target.closest('[data-li]');
    if (row) { commitSelection(true); li = +row.dataset.li; refresh(); return; }
    const b = e.target.closest('[data-la]');
    if (b) layerAction(b.dataset.la);
  };
  const op = body.querySelector('#layerOp');
  op.oninput = () => { doc.layers[li].opacity = op.value / 100; body.querySelector('#layerOpV').textContent = op.value + '%'; requestRender(); };
  op.onchange = () => { changed(); refresh(); };
}

function layerAction(a) {
  const n = doc.w * doc.h;
  const swap = (arr, i, j) => { [arr[i], arr[j]] = [arr[j], arr[i]]; };
  if (a === 'add') structural(() => {
    doc.layers.splice(li + 1, 0, { name: `Layer ${doc.layers.length + 1}`, visible: true, opacity: 1 });
    doc.frames.forEach(f => f.cels.splice(li + 1, 0, new Uint32Array(n)));
    li++;
  });
  else if (a === 'dup') structural(() => {
    doc.layers.splice(li + 1, 0, { ...doc.layers[li], name: doc.layers[li].name + ' copy' });
    doc.frames.forEach(f => f.cels.splice(li + 1, 0, f.cels[li].slice()));
    li++;
  });
  else if (a === 'up') { if (li < doc.layers.length - 1) structural(() => { swap(doc.layers, li, li + 1); doc.frames.forEach(f => swap(f.cels, li, li + 1)); li++; }); }
  else if (a === 'down') { if (li > 0) structural(() => { swap(doc.layers, li, li - 1); doc.frames.forEach(f => swap(f.cels, li, li - 1)); li--; }); }
  else if (a === 'merge') {
    if (li === 0) { toast('Nothing below to merge into'); return; }
    structural(() => {
      const op = doc.layers[li].visible ? (doc.layers[li].opacity ?? 1) : 0;
      doc.frames.forEach(f => {
        const top = f.cels[li], bot = f.cels[li - 1];
        for (let i = 0; i < n; i++) if (top[i]) bot[i] = op >= 1 && (top[i] >>> 24) === 255 ? top[i] : blend(bot[i], top[i], op);
        f.cels.splice(li, 1);
      });
      doc.layers.splice(li, 1);
      li--;
    });
  } else if (a === 'rename') {
    const L = doc.layers[li];
    promptSheet('Layer name', L.name).then(v => { if (v) { L.name = v; changed(); } openLayers(); });
  } else if (a === 'del') {
    if (doc.layers.length < 2) { toast('Art needs at least one layer'); return; }
    structural(() => {
      doc.layers.splice(li, 1);
      doc.frames.forEach(f => f.cels.splice(li, 1));
      li = Math.max(0, li - 1);
    });
    toast('Layer deleted — Undo brings it back');
  }
}

function openFrames() {
  panel = 'frames';
  openSheet('Animation frames', '', mountFrames, { onClose: () => { if (panel === 'frames') panel = null; } });
}
function mountFrames(body) {
  const n = doc.frames.length;
  body.innerHTML = `
    <div class="frame-strip">${doc.frames.map((f, i) => `<button class="fthumb ${i === fi ? 'on' : ''}" data-fi="${i}"><canvas data-ft="${i}"></canvas><span>${i + 1}</span></button>`).join('')}
      <button class="fthumb add" data-fa="add" aria-label="Add frame">${icon('plus')}</button></div>
    <div class="btn-grid">
      ${btn('plus', 'Blank frame', 'data-fa="add"')}
      ${btn('copy', 'Duplicate', 'data-fa="dup"')}
      ${btn('left', 'Move left', 'data-fa="left"')}
      ${btn('right', 'Move right', 'data-fa="right"')}
      ${btn('trash', 'Delete', 'data-fa="del"', 'danger')}
    </div>
    <label class="slider-row"><span>Speed</span><input type="range" min="1" max="30" value="${doc.fps}" id="fps"><b id="fpsV">${doc.fps} fps</b></label>
    <div class="row-btns">
      <button class="btn ${opt.onion ? 'primary' : ''}" data-fa="onion">${icon('onion')}<span>Onion skin ${opt.onion ? 'on' : 'off'}</span></button>
      <button class="btn" data-fa="play" ${n < 2 ? 'disabled' : ''}>${icon(playing ? 'pause' : 'play')}<span>${playing ? 'Stop' : 'Play'}</span></button>
    </div>
    <p class="muted small">Onion skin shows the frame before (and after) faintly so you can line things up.</p>`;
  for (const c of body.querySelectorAll('[data-ft]')) drawThumb(c, composite(doc, +c.dataset.ft), 56);
  body.querySelector('.fthumb.on')?.scrollIntoView({ inline: 'center', block: 'nearest' });
  body.onclick = e => {
    const t = e.target.closest('[data-fi]');
    if (t) { goFrame(+t.dataset.fi); return; }
    const b = e.target.closest('[data-fa]');
    if (b) frameAction(b.dataset.fa);
  };
  const fps = body.querySelector('#fps');
  fps.oninput = () => { doc.fps = +fps.value; body.querySelector('#fpsV').textContent = fps.value + ' fps'; if (playing) startPlay(); startMini(); };
  fps.onchange = () => changed();
}

function frameAction(a) {
  const n = doc.w * doc.h;
  const swap = (i, j) => { [doc.frames[i], doc.frames[j]] = [doc.frames[j], doc.frames[i]]; };
  if (a === 'add') structural(() => { doc.frames.splice(fi + 1, 0, { cels: doc.layers.map(() => new Uint32Array(n)) }); fi++; });
  else if (a === 'dup') structural(() => { doc.frames.splice(fi + 1, 0, { cels: doc.frames[fi].cels.map(c => c.slice()) }); fi++; });
  else if (a === 'left') { if (fi > 0) structural(() => { swap(fi, fi - 1); fi--; }); }
  else if (a === 'right') { if (fi < doc.frames.length - 1) structural(() => { swap(fi, fi + 1); fi++; }); }
  else if (a === 'del') {
    if (doc.frames.length < 2) { toast('Art needs at least one frame'); return; }
    structural(() => { doc.frames.splice(fi, 1); fi = Math.min(fi, doc.frames.length - 1); });
  } else if (a === 'onion') { opt.onion = !opt.onion; saveOpt(); refresh(); }
  else if (a === 'play') { playing ? stopPlay() : startPlay(); refresh(); }
}

function openPalette() {
  panel = 'palette';
  openSheet('Colours', '', mountPalette, { onClose: () => { if (panel === 'palette') panel = null; } });
}
function mountPalette(body) {
  body.innerHTML = `
    <div class="pal-top">
      <label class="big-swatch" style="background:${color}"><input type="color" id="pColor" value="${color}"></label>
      <input class="field mono" id="pHex" value="${color}" maxlength="7" spellcheck="false" autocomplete="off">
      <button class="btn primary" id="pAdd">${icon('plus')}<span>Add</span></button>
    </div>
    <div class="pal-grid">${doc.palette.map((c, i) => `<button class="sw big ${c === color ? 'on' : ''}" data-pi="${i}" style="background:${c}" aria-label="${c}"></button>`).join('')}</div>
    <p class="muted small">Tap a colour to use it · Hold a colour to remove it</p>
    <select class="field" id="pPreset">
      <option value="">Load a ready-made palette…</option>
      ${Object.keys(PALETTES).map(k => `<option>${esc(k)}</option>`).join('')}
    </select>
    <div class="btn-grid">
      ${btn('wand', 'Grab colours from art', 'id="pExtract"')}
      ${btn('trash', 'Empty palette', 'id="pClear"', 'danger')}
    </div>`;
  const pc = body.querySelector('#pColor'), ph = body.querySelector('#pHex');
  const live = c => { color = c; body.querySelector('.big-swatch').style.background = c; renderColors(); };
  pc.oninput = () => { ph.value = pc.value; live(pc.value); };
  ph.oninput = () => { const c = normHex(ph.value); if (c) { pc.value = c; live(c); } };
  body.querySelector('#pAdd').onclick = () => {
    if (!doc.palette.includes(color)) { doc.palette.push(color); changed(); }
    mountPalette(body); renderColors();
  };
  body.querySelector('#pPreset').onchange = e => {
    const p = PALETTES[e.target.value]; if (!p) return;
    doc.palette = [...p]; color = p[0]; changed(); mountPalette(body); renderColors();
    toast(`Loaded ${e.target.value}`);
  };
  body.querySelector('#pExtract').onclick = () => {
    const used = colorsUsed(doc);
    doc.palette = [...new Set([...doc.palette, ...used])].slice(0, 256);
    changed(); mountPalette(body); renderColors();
    toast(`${used.length} colours in this art`);
  };
  body.querySelector('#pClear').onclick = () => { doc.palette = []; changed(); mountPalette(body); renderColors(); };
  const grid = body.querySelector('.pal-grid');
  let holdT = null, held = false;
  grid.addEventListener('pointerdown', e => {
    const b = e.target.closest('[data-pi]'); if (!b) return;
    held = false;
    holdT = setTimeout(() => {
      held = true;
      doc.palette.splice(+b.dataset.pi, 1);
      changed(); vibrate(20); mountPalette(body); renderColors();
    }, 550);
  });
  const cancel = () => clearTimeout(holdT);
  grid.addEventListener('pointerup', cancel);
  grid.addEventListener('pointerleave', cancel);
  grid.addEventListener('pointercancel', cancel);
  grid.addEventListener('click', e => {
    const b = e.target.closest('[data-pi]'); if (!b || held) return;
    setColor(doc.palette[+b.dataset.pi]);
    mountPalette(body);
  });
}

function openMenu() {
  const t = (on) => `<span class="toggle ${on ? 'on' : ''}"></span>`;
  openSheet('More', `
    <div class="menu">
      <div class="menu-h">Share</div>
      <button class="menu-i" data-m="export">${icon('share')}<span>Export / share image</span></button>
      <button class="menu-i" data-m="template">${icon('star')}<span>Save a copy as template</span></button>
      <button class="menu-i" data-m="dup">${icon('copy')}<span>Duplicate this art</span></button>
      <div class="menu-h">Image</div>
      <button class="menu-i" data-m="import">${icon('image')}<span>Import a picture as a layer</span></button>
      <button class="menu-i" data-m="resize">${icon('resize')}<span>Resize canvas (${doc.w}×${doc.h})</span></button>
      <button class="menu-i" data-m="flipx">${icon('flipx')}<span>Flip whole image sideways</span></button>
      <button class="menu-i" data-m="flipy">${icon('flipy')}<span>Flip whole image upside down</span></button>
      <button class="menu-i" data-m="rotate">${icon('rotate')}<span>Rotate 90°</span></button>
      <button class="menu-i" data-m="clear">${icon('trash')}<span>Clear this layer</span></button>
      <div class="menu-h">View</div>
      <button class="menu-i" data-m="grid">${icon('grid')}<span>Pixel grid</span>${t(opt.grid)}</button>
      <button class="menu-i" data-m="onion">${icon('onion')}<span>Onion skin (animation)</span>${t(opt.onion)}</button>
      <button class="menu-i" data-m="tile">${icon('tile')}<span>Tile preview (for patterns)</span>${t(opt.tile)}</button>
      <button class="menu-i" data-m="mini">${icon('image')}<span>Small preview window</span>${t(opt.mini)}</button>
      <button class="menu-i" data-m="offset">${icon('crosshair')}<span>Draw above finger (see under it)</span>${t(opt.offset)}</button>
      <div class="menu-h">Help</div>
      <button class="menu-i" data-m="help">${icon('help')}<span>Gestures &amp; tips</span></button>
      <button class="menu-i" data-m="report">${icon('share')}<span>Report a drawing problem</span></button>
    </div>`, body => {
    body.onclick = e => {
      const b = e.target.closest('[data-m]'); if (!b) return;
      const m = b.dataset.m;
      if (['grid', 'onion', 'tile', 'mini', 'offset'].includes(m)) {
        opt[m] = !opt[m]; saveOpt();
        b.querySelector('.toggle').classList.toggle('on', opt[m]);
        refresh(); return;
      }
      if (m === 'export') openExport();
      else if (m === 'template') { closeSheet(); hooks.saveTemplate?.(doc); }
      else if (m === 'dup') { closeSheet(); hooks.duplicate?.(doc); }
      else if (m === 'import') { closeSheet(); importPicture(); }
      else if (m === 'resize') openResize();
      else if (m === 'flipx' || m === 'flipy') { closeSheet(); transformAll(m); }
      else if (m === 'rotate') { closeSheet(); transformAll('rotate'); }
      else if (m === 'clear') { closeSheet(); if (stroke) cancelStroke(); commitSelection(true); const b4 = curCel().slice(); curCel().fill(0); commitCel(b4); refresh(); }
      else if (m === 'help') openHelp();
      else if (m === 'report') sendReport();
    };
  });
}

function transformAll(kind) {
  structural(() => {
    const { w, h } = doc;
    for (const f of doc.frames) f.cels = f.cels.map(c => {
      const o = new Uint32Array(w * h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const v = c[y * w + x];
        if (kind === 'flipx') o[y * w + (w - 1 - x)] = v;
        else if (kind === 'flipy') o[(h - 1 - y) * w + x] = v;
        else o[x * h + (h - 1 - y)] = v; // rotate clockwise: new width = h
      }
      return o;
    });
    if (kind === 'rotate') { doc.w = h; doc.h = w; ensureBuffers(); fit(); }
  });
}

function openExport() {
  let scale = defaultScale(doc);
  const n = doc.frames.length;
  const share = preferShare();
  openSheet('Export', '', function mount(body) {
    body.innerHTML = `
      <div class="muted small">Size</div>
      <div class="chips">${scaleChoices(doc).map(s => `<button class="chip ${s === scale ? 'on' : ''}" data-s="${s}">${s}× <small>${doc.w * s}px</small></button>`).join('')}</div>
      <div class="btn-col">
        ${btn(share ? 'share' : 'download', `PNG image${n > 1 ? ' (this frame)' : ''}`, 'data-x="png"', 'primary')}
        ${n > 1 ? btn('frames', 'Animated GIF', 'data-x="gif"', 'primary') : ''}
        ${n > 1 ? btn('tile', 'Sprite sheet (all frames in a row)', 'data-x="sheet"') : ''}
        ${btn('folder', 'Project file (to open later or back up)', 'data-x="json"')}
      </div>`;
    body.onclick = async e => {
      const c = e.target.closest('[data-s]');
      if (c) { scale = +c.dataset.s; mount(body); return; }
      const b = e.target.closest('[data-x]'); if (!b) return;
      const x = b.dataset.x;
      try {
        if (x === 'png') await exportPNG(doc, scale, fi);
        else if (x === 'gif') await exportGIF(doc, scale);
        else if (x === 'sheet') await exportSheet(doc, scale);
        else if (x === 'json') await exportProject(doc);
      } catch (err) { toast('Export failed: ' + err.message); }
    };
  });
}

function openResize() {
  let mode = 'canvas', anchor = 4;
  openSheet('Resize', '', function mount(body) {
    body.innerHTML = `
      <div class="seg wide">
        <button class="seg-b ${mode === 'canvas' ? 'on' : ''}" data-mode="canvas">Change canvas</button>
        <button class="seg-b ${mode === 'scale' ? 'on' : ''}" data-mode="scale">Stretch pixels</button>
      </div>
      <div class="size-inputs">
        <label>Width<input class="field" type="number" id="rw" min="1" max="256" value="${doc.w}" inputmode="numeric"></label>
        <span>×</span>
        <label>Height<input class="field" type="number" id="rh" min="1" max="256" value="${doc.h}" inputmode="numeric"></label>
      </div>
      ${mode === 'canvas' ? `<div class="muted small">Keep the art at:</div><div class="anchor">${[...Array(9)].map((_, i) => `<button class="${i === anchor ? 'on' : ''}" data-an="${i}"></button>`).join('')}</div>`
        : `<div class="row-btns"><button class="btn" data-q="0.5">Half size</button><button class="btn" data-q="2">Double size</button></div>`}
      <div class="row-btns"><button class="btn primary" id="rApply">Apply</button></div>`;
    body.onclick = e => {
      const m = e.target.closest('[data-mode]'); if (m) { mode = m.dataset.mode; mount(body); return; }
      const a = e.target.closest('[data-an]'); if (a) { anchor = +a.dataset.an; mount(body); return; }
      const q = e.target.closest('[data-q]');
      if (q) { body.querySelector('#rw').value = clamp(Math.round(doc.w * q.dataset.q), 1, 256); body.querySelector('#rh').value = clamp(Math.round(doc.h * q.dataset.q), 1, 256); return; }
      if (e.target.closest('#rApply')) {
        const nw = clamp(Math.round(+body.querySelector('#rw').value || doc.w), 1, 256);
        const nh = clamp(Math.round(+body.querySelector('#rh').value || doc.h), 1, 256);
        closeSheet();
        resizeDoc(nw, nh, mode, anchor);
      }
    };
  });
}

function resizeDoc(nw, nh, mode, anchor) {
  if (nw === doc.w && nh === doc.h) return;
  structural(() => {
    const { w, h } = doc;
    const ax = (anchor % 3) / 2, ay = Math.floor(anchor / 3) / 2;
    const dx = Math.round((nw - w) * ax), dy = Math.round((nh - h) * ay);
    for (const f of doc.frames) f.cels = f.cels.map(c => {
      const o = new Uint32Array(nw * nh);
      for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
        let sx, sy;
        if (mode === 'scale') { sx = Math.floor(x * w / nw); sy = Math.floor(y * h / nh); }
        else { sx = x - dx; sy = y - dy; if (sx < 0 || sy < 0 || sx >= w || sy >= h) continue; }
        o[y * nw + x] = c[sy * w + sx];
      }
      return o;
    });
    doc.w = nw; doc.h = nh;
    ensureBuffers();
  });
  fit();
}

async function importPicture() {
  const file = await pickFile('image/*');
  if (!file) return;
  let img;
  try { img = await loadImageFile(file); } catch (e) { toast(e.message); return; }
  openSheet('Import picture', `
    <p class="muted">The picture will be shrunk to fit ${doc.w}×${doc.h} and added as a new layer.</p>
    <div class="btn-col">
      ${btn('image', 'Keep its colours', 'data-snap="0"', 'primary')}
      ${btn('palette', 'Match to my palette', 'data-snap="1"')}
    </div>`, body => {
    body.onclick = e => {
      const b = e.target.closest('[data-snap]'); if (!b) return;
      const px = imageToPixels(img, doc.w, doc.h, doc.palette, b.dataset.snap === '1');
      closeSheet();
      structural(() => {
        doc.layers.splice(li + 1, 0, { name: 'Picture', visible: true, opacity: 1 });
        doc.frames.forEach((f, i) => f.cels.splice(li + 1, 0, i === fi ? px : new Uint32Array(doc.w * doc.h)));
        li++;
      });
      toast('Picture added as a new layer');
    };
  });
}

// Saves the touch log where it can be read: on the shared gallery if this device is
// connected (reports/ folder), otherwise as a text file to share.
async function sendReport() {
  closeSheet();
  const text = problemReport();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  try {
    const cloud = await import('./cloud.js');
    if (cloud.canWrite()) {
      toast('Sending report…', 8000);
      await cloud.commitFiles([{ path: `reports/report-${stamp}.txt`, content: text }], 'Drawing problem report');
      toast('Report sent to the shared gallery. Thanks!', 3500);
      return;
    }
  } catch (e) { console.warn('report upload failed', e); }
  const blob = new Blob([text], { type: 'text/plain' });
  await deliverFile(blob, `pixel-pocket-report-${stamp}.txt`, { share: preferShare() });
}

export function openHelp() {
  openSheet('Tips', `
    <ul class="tips">
      <li><b>One finger</b> draws.</li>
      <li><b>Two fingers</b> pinch to zoom and drag to move around.</li>
      <li><b>Tap with two fingers</b> to undo, <b>three fingers</b> to redo.</li>
      <li>To grab a colour from the art, use the <b>picker</b> tool (the dropper). It switches back to your pencil after one tap.</li>
      <li>Resting a thumb or palm on the screen while drawing is ignored.</li>
      <li>With a stylus, the pen draws and one finger moves the canvas.</li>
      <li><b>Clean lines</b> (on the pencil, off by default) trims the extra corner pixels from outlines. Leave it off for colouring in.</li>
      <li>If drawing ever acts strangely, open <b>⋮ → Report a drawing problem</b> straight away and send the report.</li>
      <li>The <b>mirror</b> buttons draw both sides at once.</li>
      <li><b>Select</b> a box, then drag it to move it. Copy and paste work across frames.</li>
      <li>Everything saves by itself. With the cloud connected it uploads too.</li>
      <li>On a computer: B pencil, E eraser, G fill, I picker, L line, U rectangle, O circle, D dither, S select, M move, [ ] brush size, Ctrl+Z undo, Space+drag or middle-drag to pan, scroll to zoom, right-click to pick a colour.</li>
    </ul>`);
}
