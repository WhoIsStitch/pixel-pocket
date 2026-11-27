// Document model: layers are shared across frames; each frame holds one "cel" (pixel array) per layer.
import { uid, hexToU32, u32ToHex, encodeCel, decodeCel } from './util.js';

export function newDoc(w, h, { name = 'Untitled', palette = [], author = '' } = {}) {
  const now = Date.now();
  return {
    id: uid(), name, w, h, fps: 8, author,
    palette: [...palette],
    layers: [{ name: 'Layer 1', visible: true, opacity: 1 }],
    frames: [{ cels: [new Uint32Array(w * h)] }],
    createdAt: now, updatedAt: now, isTemplate: false,
  };
}

export function docFromRows(t, palette) {
  const h = t.rows.length, w = t.rows[0].length;
  const d = newDoc(w, h, { name: t.name, palette });
  const cel = d.frames[0].cels[0];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const ch = t.rows[y][x];
    if (t.legend[ch]) cel[y * w + x] = hexToU32(t.legend[ch]);
  }
  const used = Object.values(t.legend);
  d.palette = [...new Set([...used, ...palette])];
  return d;
}

export function serialize(doc) {
  const colors = [], index = new Map();
  return {
    v: 1, id: doc.id, name: doc.name, w: doc.w, h: doc.h, fps: doc.fps, author: doc.author || '',
    palette: [...doc.palette], colors,
    layers: doc.layers.map(l => ({ name: l.name, visible: l.visible, opacity: l.opacity })),
    frames: doc.frames.map(f => ({ cels: f.cels.map(c => encodeCel(c, index, colors)) })),
    createdAt: doc.createdAt, updatedAt: doc.updatedAt, isTemplate: !!doc.isTemplate,
  };
}

export function deserialize(o) {
  const cu = (o.colors || []).map(hexToU32);
  const n = o.w * o.h;
  return {
    id: o.id, name: o.name || 'Untitled', w: o.w, h: o.h, fps: o.fps || 8, author: o.author || '',
    palette: [...(o.palette || [])],
    layers: (o.layers || [{ name: 'Layer 1', visible: true, opacity: 1 }]).map(l => ({ name: l.name, visible: l.visible !== false, opacity: l.opacity ?? 1 })),
    frames: (o.frames || []).map(f => ({ cels: f.cels.map(s => decodeCel(s, n, cu)) })),
    createdAt: o.createdAt || Date.now(), updatedAt: o.updatedAt || Date.now(), isTemplate: !!o.isTemplate,
  };
}

export function cloneDoc(d) {
  return {
    ...d, palette: [...d.palette],
    layers: d.layers.map(l => ({ ...l })),
    frames: d.frames.map(f => ({ cels: f.cels.map(c => c.slice()) })),
  };
}

// Blend layers of one frame into a flat RGBA Uint32 array.
export function composite(doc, fi, out) {
  const n = doc.w * doc.h;
  if (!out || out.length !== n) out = new Uint32Array(n); else out.fill(0);
  const frame = doc.frames[fi];
  if (!frame) return out;
  for (let li = 0; li < doc.layers.length; li++) {
    const L = doc.layers[li];
    if (!L.visible) continue;
    const cel = frame.cels[li];
    const op = L.opacity ?? 1;
    if (op >= 1) {
      for (let i = 0; i < n; i++) {
        const c = cel[i];
        if (c === 0) continue;
        if ((c >>> 24) === 255 || out[i] === 0) out[i] = c;
        else out[i] = blend(out[i], c, 1);
      }
    } else if (op > 0) {
      for (let i = 0; i < n; i++) {
        const c = cel[i];
        if (c !== 0) out[i] = blend(out[i], c, op);
      }
    }
  }
  return out;
}

export function blend(d, s, op) {
  const sa = ((s >>> 24) / 255) * op;
  if (sa <= 0) return d;
  const da = (d >>> 24) / 255;
  const a = sa + da * (1 - sa);
  if (a <= 0) return 0;
  const ch = sh => Math.round((((s >>> sh) & 255) * sa + ((d >>> sh) & 255) * da * (1 - sa)) / a);
  return ((Math.round(a * 255) << 24) | (ch(16) << 16) | (ch(8) << 8) | ch(0)) >>> 0;
}

export function pixelsToCanvas(px, w, h, scale = 1, canvas) {
  const src = document.createElement('canvas');
  src.width = w; src.height = h;
  const ctx = src.getContext('2d');
  const img = ctx.createImageData(w, h);
  new Uint32Array(img.data.buffer).set(px);
  ctx.putImageData(img, 0, 0);
  if (scale === 1 && !canvas) return src;
  const out = canvas || document.createElement('canvas');
  out.width = Math.round(w * scale); out.height = Math.round(h * scale);
  const o = out.getContext('2d');
  o.imageSmoothingEnabled = false;
  o.clearRect(0, 0, out.width, out.height);
  o.drawImage(src, 0, 0, out.width, out.height);
  return out;
}

export function fitScale(w, h, target) {
  const s = target / Math.max(w, h);
  return s >= 1 ? Math.floor(s) : s;
}

export function thumbDataURL(doc, target = 128) {
  const px = composite(doc, 0);
  return pixelsToCanvas(px, doc.w, doc.h, fitScale(doc.w, doc.h, target)).toDataURL('image/png');
}

export function colorsUsed(doc) {
  const set = new Set();
  for (const f of doc.frames) for (const c of f.cels) for (let i = 0; i < c.length; i++) if (c[i]) set.add(c[i] | 0xff000000);
  return [...set].map(c => u32ToHex(c >>> 0));
}

// Turn an image into pixels of size w×h (fit inside, centred), optionally snapped to a palette.
export function imageToPixels(img, w, h, palette, snap) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  const s = Math.min(w / img.width, h / img.height);
  const dw = Math.max(1, Math.round(img.width * s)), dh = Math.max(1, Math.round(img.height * s));
  ctx.drawImage(img, Math.floor((w - dw) / 2), Math.floor((h - dh) / 2), dw, dh);
  const data = new Uint32Array(ctx.getImageData(0, 0, w, h).data.buffer.slice(0));
  const pal = snap && palette.length ? palette.map(hexToU32) : null;
  for (let i = 0; i < data.length; i++) {
    const c = data[i];
    if ((c >>> 24) < 128) { data[i] = 0; continue; }
    let o = (c | 0xff000000) >>> 0;
    if (pal) o = nearest(o, pal);
    data[i] = o;
  }
  return data;
}
function nearest(c, pal) {
  const r = c & 255, g = (c >>> 8) & 255, b = (c >>> 16) & 255;
  let best = pal[0], bd = Infinity;
  for (const p of pal) {
    const dr = r - (p & 255), dg = g - ((p >>> 8) & 255), db = b - ((p >>> 16) & 255);
    const d = dr * dr * 0.3 + dg * dg * 0.59 + db * db * 0.11;
    if (d < bd) { bd = d; best = p; }
  }
  return best;
}
