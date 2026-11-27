// Keeps this device's art and the shared GitHub gallery in step.
import { store } from './store.js';
import * as cloud from './cloud.js';
import { deserialize, composite, pixelsToCanvas, fitScale, thumbDataURL } from './model.js';
import { uid, debounce } from './util.js';

const listeners = new Set();
const state = { status: 'idle', msg: '', last: 0 };
export const onSync = fn => { listeners.add(fn); fn(state); };
export const syncState = () => state;
function set(s) { Object.assign(state, s); listeners.forEach(f => f(state)); }

export const folderOf = rec => (rec.isTemplate ? 'templates' : 'art');
const repoKey = () => { const c = cloud.getConfig(); return `${c.owner}/${c.repo}/${c.branch}`.toLowerCase(); };

export function remotePayload(rec) {
  const o = {};
  for (const k in rec) if (!k.startsWith('_')) o[k] = rec[k];
  return o;
}

let openId = null;
export const setOpenId = id => { openId = id; };

let busy = null, again = false;

export async function syncNow({ pull = true, push = true } = {}) {
  if (busy) { again = true; return busy; }
  busy = (async () => {
    if (!cloud.hasRepo()) { set({ status: 'local', msg: 'Saved on this device only' }); return false; }
    if (!navigator.onLine) { set({ status: 'offline', msg: 'Offline — will sync when back online' }); return false; }
    set({ status: 'syncing', msg: 'Syncing…' });
    let changed = false;
    try {
      if (push && cloud.canWrite()) await doPush();
      if (pull) changed = await doPull();
      set({ status: cloud.canWrite() ? 'ok' : 'readonly', msg: cloud.canWrite() ? 'All art synced' : 'Viewing the shared gallery (read only)', last: Date.now() });
    } catch (e) {
      console.warn(e);
      set({ status: 'error', msg: e.message || String(e) });
    }
    return changed;
  })();
  try { return await busy; }
  finally {
    busy = null;
    if (again) { again = false; pushSoon(); }
  }
}

export const pushSoon = debounce(() => { if (cloud.canWrite()) syncNow({ pull: false }); }, 3500);

function previewBase64(rec) {
  try {
    const d = deserialize(rec);
    const px = composite(d, 0);
    const c = pixelsToCanvas(px, d.w, d.h, fitScale(d.w, d.h, 256));
    return c.toDataURL('image/png').split(',')[1];
  } catch { return null; }
}

async function doPush() {
  const key = repoKey();
  const recs = await store.all();
  const changes = [], done = [];
  for (const r of recs) {
    const mine = r._repo === key ? r._path : null;
    if (r._deletedAt) {
      if (mine) {
        changes.push({ path: mine, delete: true }, { path: mine.replace(/\.json$/, '.png'), delete: true });
        done.push({ id: r.id, del: true });
      }
      continue;
    }
    if (!r._dirty && mine) continue;
    const path = `${folderOf(r)}/${r.id}.json`;
    if (mine && mine !== path) changes.push({ path: mine, delete: true }, { path: mine.replace(/\.json$/, '.png'), delete: true });
    const text = JSON.stringify(remotePayload(r));
    changes.push({ path, content: text });
    const png = previewBase64(r);
    if (png) changes.push({ path: path.replace(/\.json$/, '.png'), base64: png });
    done.push({ id: r.id, path, sha: await cloud.gitBlobSha(text), updatedAt: r.updatedAt, name: r.name });
  }
  if (!changes.length) return false;

  const saved = done.filter(d => !d.del), dels = done.filter(d => d.del);
  const who = localStorage.getItem('pp.name') || 'Pixel Pocket';
  const parts = [];
  if (saved.length === 1) parts.push(`Save "${saved[0].name}"`);
  else if (saved.length) parts.push(`Save ${saved.length} artworks`);
  if (dels.length) parts.push(`delete ${dels.length}`);
  await cloud.commitFiles(changes, `${parts.join(', ')} — by ${who}`);

  for (const d of done) {
    const cur = await store.get(d.id);
    if (!cur) continue;
    if (d.del) { cur._path = null; cur._blobSha = null; }
    else {
      cur._path = d.path; cur._blobSha = d.sha; cur._repo = key; cur._syncedAt = d.updatedAt;
      if (cur.updatedAt === d.updatedAt) cur._dirty = false;
    }
    await store.put(cur);
  }
  return true;
}

async function doPull() {
  const key = repoKey();
  const { commit, items } = await cloud.listRemote();
  const locals = await store.all();
  const byId = new Map(locals.map(r => [r.id, r]));
  const seen = new Set();
  let changed = false;

  for (const it of items) {
    if (seen.has(it.id)) continue;
    seen.add(it.id);
    if (it.id === openId) continue;
    const loc = byId.get(it.id);
    if (loc && loc._repo === key && loc._blobSha === it.sha) {
      if (loc._path !== it.path) { loc._path = it.path; await store.put(loc); }
      continue;
    }
    if (loc && loc._deletedAt && loc._path) continue; // our delete is waiting to upload

    let data;
    try { data = await cloud.fetchItem(it, commit); } catch (e) { console.warn('skip', it.path, e); continue; }
    if (!data || !data.id) continue;
    const incoming = { ...data, id: it.id, _blobSha: it.sha, _path: it.path, _repo: key, _syncedAt: data.updatedAt || 0, _dirty: false };
    if (!incoming.thumb) { try { incoming.thumb = thumbDataURL(deserialize(data)); } catch { /* leave blank */ } }

    if (loc && loc._dirty && !loc._deletedAt) {
      if (loc._path && (data.updatedAt || 0) > (loc._syncedAt || 0)) {
        // Changed here AND on another device: keep both. Ours becomes a copy.
        await store.put({ ...loc, id: uid(), name: loc.name + ' (my edits)', _path: null, _blobSha: null, _repo: null, _syncedAt: 0, _dirty: true });
      } else {
        // Ours is newer; it will overwrite on the next upload.
        loc._blobSha = it.sha; loc._path = it.path; loc._repo = key;
        await store.put(loc);
        continue;
      }
    }
    await store.put(incoming);
    changed = true;
  }

  if (commit) {
    // Files that disappeared from GitHub were deleted on another device.
    for (const loc of locals) {
      if (seen.has(loc.id) || loc._repo !== key || !loc._path || loc.id === openId) continue;
      if (!loc._deletedAt && !loc._dirty) { loc._deletedAt = Date.now(); changed = true; }
      loc._path = null; loc._blobSha = null;
      await store.put(loc);
    }
  }
  return changed;
}
