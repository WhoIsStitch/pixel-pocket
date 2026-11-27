// Turning art into files (PNG, GIF, sprite sheet, project file).
import { composite, pixelsToCanvas, serialize } from './model.js';
import { encodeGIF } from './gif.js';
import { canvasToBlob, safeName } from './util.js';
import { deliverFile, canShareFiles, toast } from './ui.js';

export const preferShare = () => matchMedia('(pointer: coarse)').matches && canShareFiles();

export function defaultScale(doc) {
  let s = 1;
  while (Math.max(doc.w, doc.h) * s < 512 && s < 32) s *= 2;
  return s;
}
export function scaleChoices(doc) {
  return [1, 2, 4, 8, 16, 32].filter(s => Math.max(doc.w, doc.h) * s <= 4096);
}

export async function exportPNG(doc, scale, fi = 0) {
  const c = pixelsToCanvas(composite(doc, fi), doc.w, doc.h, scale);
  const blob = await canvasToBlob(c);
  const suffix = doc.frames.length > 1 ? `-frame${fi + 1}` : '';
  await deliverFile(blob, `${safeName(doc.name)}${suffix}.png`, { share: preferShare() });
}

export async function exportGIF(doc, scale) {
  toast('Making GIF…');
  await new Promise(r => setTimeout(r, 30));
  const frames = doc.frames.map((_, i) => composite(doc, i));
  const blob = encodeGIF(frames, doc.w, doc.h, { scale, delayMs: 1000 / (doc.fps || 8) });
  await deliverFile(blob, `${safeName(doc.name)}.gif`, { share: preferShare() });
}

export async function exportSheet(doc, scale) {
  const n = doc.frames.length;
  const c = document.createElement('canvas');
  c.width = doc.w * n * scale; c.height = doc.h * scale;
  const ctx = c.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  for (let i = 0; i < n; i++) ctx.drawImage(pixelsToCanvas(composite(doc, i), doc.w, doc.h, scale), i * doc.w * scale, 0);
  await deliverFile(await canvasToBlob(c), `${safeName(doc.name)}-sheet.png`, { share: preferShare() });
}

export async function exportProject(doc) {
  const blob = new Blob([JSON.stringify(serialize(doc))], { type: 'application/json' });
  await deliverFile(blob, `${safeName(doc.name)}.pixel.json`);
}
