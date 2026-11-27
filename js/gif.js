// Tiny animated GIF encoder for pixel art (no dependencies).
// frames: array of Uint32Array (w*h, ImageData byte order). Returns a Blob.

export function encodeGIF(frames, w, h, { scale = 1, delayMs = 125, loop = true } = {}) {
  // Build a shared palette. Index 0 is reserved for transparency.
  const map = new Map();
  const colors = [0];
  let hasMany = false;
  for (const f of frames) for (let i = 0; i < f.length; i++) {
    const c = f[i];
    if ((c >>> 24) < 128) continue;
    const k = c & 0xffffff;
    if (!map.has(k)) {
      if (colors.length >= 256) { hasMany = true; break; }
      map.set(k, colors.length); colors.push(k);
    }
  }
  // Too many colours: fall back to reduced 3-3-2 bit colour.
  let quant = null;
  if (hasMany) {
    map.clear(); colors.length = 1;
    quant = k => {
      const r = k & 0xe0, g = (k >>> 8) & 0xe0, b = (k >>> 16) & 0xc0;
      return r | (g << 8) | (b << 16);
    };
    for (const f of frames) for (let i = 0; i < f.length; i++) {
      const c = f[i];
      if ((c >>> 24) < 128) continue;
      const k = quant(c & 0xffffff);
      if (!map.has(k)) { map.set(k, colors.length); colors.push(k); }
    }
  }

  let bits = 2;
  while ((1 << bits) < colors.length) bits++;
  const tableSize = 1 << bits;

  const W = w * scale, H = h * scale;
  const out = [];
  const u16 = v => out.push(v & 255, (v >> 8) & 255);
  const str = s => { for (const ch of s) out.push(ch.charCodeAt(0)); };

  str('GIF89a');
  u16(W); u16(H);
  out.push(0x80 | (7 << 4) | (bits - 1), 0, 0);
  for (let i = 0; i < tableSize; i++) {
    const k = colors[i] || 0;
    out.push(k & 255, (k >>> 8) & 255, (k >>> 16) & 255);
  }
  if (loop && frames.length > 1) {
    out.push(0x21, 0xff, 11); str('NETSCAPE2.0'); out.push(3, 1, 0, 0, 0);
  }
  const delay = Math.max(2, Math.round(delayMs / 10));
  const idx = new Uint8Array(W * H);
  for (const f of frames) {
    // Graphic control: dispose to background, transparent index 0.
    out.push(0x21, 0xf9, 4, (2 << 2) | 1); u16(delay); out.push(0, 0);
    out.push(0x2c); u16(0); u16(0); u16(W); u16(H); out.push(0);
    for (let y = 0; y < H; y++) {
      const sy = (y / scale) | 0;
      for (let x = 0; x < W; x++) {
        const c = f[sy * w + ((x / scale) | 0)];
        if ((c >>> 24) < 128) { idx[y * W + x] = 0; continue; }
        const k = quant ? quant(c & 0xffffff) : c & 0xffffff;
        idx[y * W + x] = map.get(k) || 0;
      }
    }
    lzw(idx, bits, out);
  }
  out.push(0x3b);
  return new Blob([new Uint8Array(out)], { type: 'image/gif' });
}

function lzw(indices, minCodeSize, out) {
  out.push(minCodeSize);
  const clear = 1 << minCodeSize, eoi = clear + 1;
  let codeSize = minCodeSize + 1, next = eoi + 1;
  let dict = new Map();
  let buf = 0, cnt = 0;
  let block = [];
  const flushByte = b => {
    block.push(b);
    if (block.length === 255) { out.push(255); for (const v of block) out.push(v); block = []; }
  };
  const emit = code => {
    buf |= code << cnt; cnt += codeSize;
    while (cnt >= 8) { flushByte(buf & 255); buf >>>= 8; cnt -= 8; }
  };
  emit(clear);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = prefix * 256 + k;
    const v = dict.get(key);
    if (v !== undefined) { prefix = v; continue; }
    emit(prefix);
    if (next === 4096) {
      emit(clear);
      dict = new Map(); next = eoi + 1; codeSize = minCodeSize + 1;
    } else {
      if (next >= (1 << codeSize)) codeSize++;
      dict.set(key, next++);
    }
    prefix = k;
  }
  emit(prefix);
  emit(eoi);
  if (cnt > 0) flushByte(buf & 255);
  if (block.length) { out.push(block.length); for (const v of block) out.push(v); }
  out.push(0);
}
