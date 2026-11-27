// Small shared helpers.

export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Colours are stored in memory as Uint32 in ImageData byte order (ABGR on little-endian).
// 0 means fully transparent.
export function hexToU32(hex) {
  hex = String(hex).replace('#', '');
  if (hex.length === 3) hex = hex.split('').map(c => c + c).join('');
  const r = parseInt(hex.slice(0, 2), 16) || 0;
  const g = parseInt(hex.slice(2, 4), 16) || 0;
  const b = parseInt(hex.slice(4, 6), 16) || 0;
  const a = hex.length >= 8 ? parseInt(hex.slice(6, 8), 16) : 255;
  return ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
}
export function u32ToHex(c) {
  const r = c & 255, g = (c >>> 8) & 255, b = (c >>> 16) & 255;
  return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
}
export function normHex(h) {
  h = String(h || '').trim().replace('#', '').toLowerCase();
  if (/^[0-9a-f]{3}$/.test(h)) h = h.split('').map(c => c + c).join('');
  return /^[0-9a-f]{6}$/.test(h) ? '#' + h : null;
}
export function rgbOf(hex) {
  const c = hexToU32(hex);
  return [c & 255, (c >>> 8) & 255, (c >>> 16) & 255];
}

// Run-length encoding of one layer's pixels using a shared colour table.
// Token "run*idx" or "idx" (idx in base36, 0 = transparent, n = colors[n-1]).
export function encodeCel(px, colorIndex, colors) {
  const out = [];
  const n = px.length;
  let i = 0;
  while (i < n) {
    const c = px[i];
    let j = i + 1;
    while (j < n && px[j] === c) j++;
    let idx = 0;
    if (c !== 0) {
      idx = colorIndex.get(c);
      if (idx === undefined) {
        colors.push(u32ToHex(c) + ((c >>> 24) !== 255 ? ((c >>> 24).toString(16).padStart(2, '0')) : ''));
        idx = colors.length;
        colorIndex.set(c, idx);
      }
    }
    const run = j - i;
    out.push(run > 1 ? run + '*' + idx.toString(36) : idx.toString(36));
    i = j;
  }
  return out.join(',');
}
export function decodeCel(str, n, colorsU32) {
  const px = new Uint32Array(n);
  if (!str) return px;
  let p = 0;
  for (const tok of str.split(',')) {
    const s = tok.indexOf('*');
    let run = 1, idx;
    if (s >= 0) { run = +tok.slice(0, s); idx = parseInt(tok.slice(s + 1), 36); }
    else idx = parseInt(tok, 36);
    const c = idx === 0 ? 0 : (colorsU32[idx - 1] || 0);
    px.fill(c, p, Math.min(n, p + run));
    p += run;
    if (p >= n) break;
  }
  return px;
}

export function debounce(fn, ms) {
  let t;
  const d = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  d.flush = (...a) => { clearTimeout(t); return fn(...a); };
  d.cancel = () => clearTimeout(t);
  return d;
}

export function timeAgo(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 45) return 'just now';
  const m = s / 60; if (m < 60) return Math.round(m) + 'm ago';
  const h = m / 60; if (h < 24) return Math.round(h) + 'h ago';
  const d = h / 24; if (d < 30) return Math.round(d) + 'd ago';
  return new Date(ms).toLocaleDateString();
}

export function bytesToBase64(bytes) {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  return btoa(s);
}
export function base64ToUtf8(b64) {
  const bin = atob(b64.replace(/\s/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}
export function utf8ToBase64(str) { return bytesToBase64(new TextEncoder().encode(str)); }

export function canvasToBlob(canvas, type = 'image/png') {
  return new Promise(res => canvas.toBlob(res, type));
}
export function safeName(s) {
  return (String(s || 'pixel-art').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'pixel-art').slice(0, 60);
}

export function loadImageFile(file) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { res(img); setTimeout(() => URL.revokeObjectURL(url), 1000); };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('Could not read that image')); };
    img.src = url;
  });
}

export function pickFile(accept) {
  return new Promise(res => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = accept;
    inp.style.display = 'none';
    document.body.appendChild(inp);
    inp.onchange = () => { res(inp.files[0] || null); inp.remove(); };
    inp.click();
  });
}
