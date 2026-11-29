// App shell: gallery, new art, templates, settings, sync.
import { $, esc, timeAgo, uid, pickFile, loadImageFile, clamp } from './util.js';
import { icon, PALETTES, DEFAULT_PALETTE, SIZES, BUILTIN_TEMPLATES } from './data.js';
import { SHEET_TEMPLATES } from './sheet-templates.js';
import { newDoc, docFromRows, serialize, deserialize, thumbDataURL, composite, pixelsToCanvas, fitScale, imageToPixels } from './model.js';
import { store, askPersist } from './store.js';
import * as cloud from './cloud.js';
import { syncNow, pushSoon, onSync, setOpenId, syncState, remotePayload } from './sync.js';
import { initSheet, openSheet, closeSheet, toast, confirmSheet, promptSheet, btn, deliverFile } from './ui.js';
import { initEditor, openEditor, openHelp } from './editor.js';
import { exportPNG, exportGIF, defaultScale } from './export.js';

const VERSION = '1.2.1';
let tab = 'art', query = '', sort = localStorage.getItem('pp.sort') || 'recent';
let records = [];
let editing = false;
let lastPull = 0;
// Animations made by stacking sheet sprites that belong together as frames.
const SHEET_ANIMS = [
  ['Kid front (animation)', ['r1c1', 'r1c2', 'r1c3', 'r1c4']],
  ['Kid back (animation)', ['r1c5', 'r1c6', 'r1c7', 'r1c8']],
  ['Kid walk (animation)', ['r2c1', 'r2c2', 'r2c3', 'r2c4']],
  ['Kid cheer (animation)', ['r2c5', 'r2c6']],
  ['Kid sleepy (animation)', ['r2c7', 'r2c8']],
  ['Kid rake (animation)', ['r3c1', 'r3c2']],
  ['Kid rake glow (animation)', ['r3c3', 'r3c4']],
  ['Kid pickaxe (animation)', ['r3c5', 'r3c6']],
  ['Kid pickaxe glow (animation)', ['r3c7', 'r3c8']],
  ['Bed (animation)', ['r4c1', 'r4c2']],
  ['Bed fire (animation)', ['r4c3', 'r4c4']],
];
function sheetBuiltins() {
  const byId = new Map(SHEET_TEMPLATES.map(t => [t.id, t]));
  const singles = SHEET_TEMPLATES.map(t => {
    const d = deserialize(t);
    Object.assign(d, { isTemplate: true, author: 'Sprite sheet', createdAt: 0, updatedAt: 0 });
    return { ...serialize(d), thumb: thumbDataURL(d), builtin: true };
  });
  const anims = SHEET_ANIMS.map(([name, ids], i) => {
    const parts = ids.map(id => byId.get('sheet-' + id)).filter(Boolean).map(deserialize);
    const d = parts[0];
    d.frames = parts.map(p => p.frames[0]);
    Object.assign(d, { id: 'sheet-anim-' + i, name, fps: 4, isTemplate: true, author: 'Sprite sheet', createdAt: 0, updatedAt: 0 });
    return { ...serialize(d), thumb: thumbDataURL(d), builtin: true };
  });
  return [...anims, ...singles];
}
const builtins = [
  ...sheetBuiltins(),
  ...BUILTIN_TEMPLATES.map(t => {
    const d = docFromRows(t, PALETTES[DEFAULT_PALETTE]);
    d.id = t.id; d.isTemplate = true; d.author = 'Pixel Pocket';
    return { ...serialize(d), thumb: thumbDataURL(d), builtin: true };
  }),
];

const myName = () => localStorage.getItem('pp.name') || '';
const lastPalette = () => {
  try { const p = JSON.parse(localStorage.getItem('pp.palette')); if (Array.isArray(p) && p.length) return p; } catch { /* ignore */ }
  return PALETTES[DEFAULT_PALETTE];
};
const localFields = p => (p ? { _path: p._path, _blobSha: p._blobSha, _repo: p._repo, _syncedAt: p._syncedAt } : {});

// ---------------------------------------------------------------- saving
async function saveDoc(doc, extra = {}) {
  const prev = await store.get(doc.id);
  const rec = { ...serialize(doc), thumb: thumbDataURL(doc), ...localFields(prev), _dirty: true, _deletedAt: null, ...extra };
  await store.put(rec);
  if (doc.palette.length) localStorage.setItem('pp.palette', JSON.stringify(doc.palette));
  pushSoon();
  return rec;
}

function isEmpty(doc) {
  return doc.frames.every(f => f.cels.every(c => !c.some(v => v)));
}

function copyOf(doc, patch) {
  const d = deserialize(serialize(doc));
  const now = Date.now();
  return Object.assign(d, { id: uid(), createdAt: now, updatedAt: now, author: myName() || d.author }, patch);
}

const editorHooks = {
  save: doc => saveDoc(doc),
  async exit(doc) {
    editing = false;
    const prev = await store.get(doc.id);
    if (!prev && isEmpty(doc)) { /* never drew anything: don't keep it */ }
    else if (!prev || prev.updatedAt !== doc.updatedAt || prev.name !== doc.name) await saveDoc(doc);
    setOpenId(null);
    await refreshGallery();
    syncNow().then(ch => ch && refreshGallery());
  },
  async saveTemplate(doc) {
    await saveDoc(copyOf(doc, { isTemplate: true, name: doc.name }));
    toast('Saved to Templates â­');
  },
  async duplicate(doc) {
    await saveDoc(copyOf(doc, { name: doc.name + ' copy', isTemplate: false }));
    toast('A copy was added to your gallery');
  },
};

function openDoc(doc) {
  editing = true;
  setOpenId(doc.id);
  openEditor(doc);
}

function startNew(w, h) {
  const d = newDoc(clamp(w, 1, 256), clamp(h, 1, 256), { name: 'Untitled', palette: lastPalette(), author: myName() });
  closeSheet();
  setTimeout(() => openDoc(d), 50);
}

function useTemplate(rec) {
  const d = copyOf(deserialize(rec), { isTemplate: false, name: rec.name });
  closeSheet();
  setTimeout(() => openDoc(d), 50);
}

// ---------------------------------------------------------------- gallery
async function refreshGallery() {
  records = await store.all();
  for (const r of records) {
    if (r.thumb) continue;
    try { r.thumb = thumbDataURL(deserialize(r)); await store.put(r); } catch { /* leave blank */ }
  }
  renderGallery();
}

function renderGallery() {
  const q = query.trim().toLowerCase();
  const visible = records.filter(r => !r._deletedAt);
  const nArt = visible.filter(r => !r.isTemplate).length;
  const nTpl = visible.filter(r => r.isTemplate).length;
  $('#tabArt').innerHTML = `Art <small>${nArt}</small>`;
  $('#tabTpl').innerHTML = `Templates <small>${nTpl + builtins.length}</small>`;
  renderShareBanner();
  let list = visible.filter(r => (tab === 'templates' ? r.isTemplate : !r.isTemplate));
  if (tab === 'templates') list = [...list, ...builtins];
  if (q) list = list.filter(r => (r.name || '').toLowerCase().includes(q) || (r.author || '').toLowerCase().includes(q));
  const by = {
    recent: (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0),
    oldest: (a, b) => (a.createdAt || 0) - (b.createdAt || 0),
    name: (a, b) => (a.name || '').localeCompare(b.name || ''),
    size: (a, b) => b.w * b.h - a.w * a.h,
  }[sort] || (() => 0);
  // Your own templates first (sorted), then built-ins in their fixed sheet order.
  list.sort((a, b) => (a.builtin ? 1 : 0) - (b.builtin ? 1 : 0) || (a.builtin && b.builtin ? 0 : by(a, b)));

  const grid = $('#galleryGrid');
  grid.innerHTML = list.map(card).join('');
  const empty = $('#galleryEmpty');
  empty.classList.toggle('hidden', list.length > 0);
  if (!list.length) {
    empty.innerHTML = q ? `<p>No art matches â€œ${esc(query)}â€.</p>`
      : `<div class="empty-art">${icon('pixel')}</div><p><b>No art yet.</b></p><p class="muted">Tap <b>New</b> to start drawing.${cloud.hasRepo() ? ' Art saved on any connected device shows up here.' : ''}</p>`;
  }
}

function card(r) {
  const frames = r.frames?.length || 1;
  let badge = '';
  if (!r.builtin && cloud.hasRepo()) {
    const up = r._path && !r._dirty;
    badge = up ? `<span class="badge ok" title="In the shared gallery">${icon('cloud')}</span>`
      : `<span class="badge wait" title="Only on this device so far">${icon('upload')}</span>`;
  }
  return `<button class="card" data-id="${esc(r.id)}">
    <div class="thumb">${r.thumb ? `<img src="${r.thumb}" alt="" loading="lazy">` : ''}${frames > 1 ? `<span class="fr">${icon('play')}${frames}</span>` : ''}</div>
    <div class="card-meta">
      <div class="card-name">${esc(r.name || 'Untitled')}</div>
      <div class="card-sub">${r.builtin ? `${r.w}Ã—${r.h} Â· ${r.author === 'Sprite sheet' ? 'From sprite sheet' : 'Built-in'}` : `${r.w}Ã—${r.h} Â· ${timeAgo(r.updatedAt)}`}</div>
      ${r.author && !r.builtin ? `<div class="card-sub">by ${esc(r.author)}</div>` : ''}
    </div>${badge}</button>`;
}

function findRec(id) { return records.find(r => r.id === id) || builtins.find(r => r.id === id); }

function openPreview(rec) {
  const d = deserialize(rec);
  const n = d.frames.length;
  const tpl = !!rec.isTemplate;
  let timer = null, f = 0;
  openSheet(rec.name || 'Untitled', `
    <div class="preview"><canvas id="pv"></canvas></div>
    <p class="muted small center">${d.w}Ã—${d.h}${n > 1 ? ` Â· ${n} frames` : ''}${rec.author ? ` Â· by ${esc(rec.author)}` : ''}${rec.builtin ? '' : ` Â· edited ${timeAgo(rec.updatedAt)}`}</p>
    <div class="btn-grid">
      ${tpl ? btn('plus', 'Use template', 'data-p="use"', 'primary') : btn('edit', 'Open & edit', 'data-p="edit"', 'primary')}
      ${tpl && !rec.builtin ? btn('edit', 'Edit template', 'data-p="edit"') : ''}
      ${btn('share', 'Share PNG', 'data-p="png"')}
      ${n > 1 ? btn('frames', 'Share GIF', 'data-p="gif"') : ''}
      ${!rec.builtin ? btn('copy', 'Duplicate', 'data-p="dup"') : ''}
      ${!tpl ? btn('star', 'Save as template', 'data-p="template"') : ''}
      ${!rec.builtin ? btn('edit', 'Rename', 'data-p="rename"') : ''}
      ${!rec.builtin ? btn('trash', 'Delete', 'data-p="del"', 'danger') : ''}
    </div>`, body => {
    const cv = body.querySelector('#pv');
    const box = Math.min(window.innerWidth - 64, 360);
    const s = fitScale(d.w, d.h, box);
    const draw = () => pixelsToCanvas(composite(d, f % n), d.w, d.h, s, cv);
    draw();
    if (n > 1) timer = setInterval(() => { f++; draw(); }, 1000 / (d.fps || 8));
    body.onclick = async e => {
      const b = e.target.closest('[data-p]'); if (!b) return;
      const a = b.dataset.p;
      if (a === 'use') useTemplate(rec);
      else if (a === 'edit') { closeSheet(); setTimeout(() => openDoc(d), 50); }
      else if (a === 'png') exportPNG(d, defaultScale(d), 0).catch(err => toast(err.message));
      else if (a === 'gif') exportGIF(d, defaultScale(d)).catch(err => toast(err.message));
      else if (a === 'dup') { closeSheet(); await editorHooks.duplicate(d); refreshGallery(); }
      else if (a === 'template') { closeSheet(); await editorHooks.saveTemplate(d); refreshGallery(); }
      else if (a === 'rename') {
        const v = await promptSheet('Rename', rec.name);
        if (v) { d.name = v; d.updatedAt = Date.now(); await saveDoc(d); refreshGallery(); }
      } else if (a === 'del') { closeSheet(); trash(rec.id); }
    };
  }, { onClose: () => clearInterval(timer) });
}

async function trash(id) {
  const r = await store.get(id);
  if (!r) return;
  r._deletedAt = Date.now();
  await store.put(r);
  pushSoon();
  await refreshGallery();
  toast(`Moved â€œ${r.name}â€ to Trash`, 4500, { label: 'Undo', fn: () => restore(id) });
}
async function restore(id) {
  const r = await store.get(id);
  if (!r) return;
  r._deletedAt = null; r._dirty = true;
  await store.put(r);
  pushSoon();
  await refreshGallery();
  toast(`Restored â€œ${r.name}â€`);
}

// ---------------------------------------------------------------- new art
function openNew() {
  const tpls = [...records.filter(r => r.isTemplate && !r._deletedAt).sort((a, b) => b.updatedAt - a.updatedAt), ...builtins];
  openSheet('New art', `
    <div class="muted small">Pick a size (pixels)</div>
    <div class="size-grid">${SIZES.map(s => `<button class="size-b" data-size="${s}"><i style="width:${8 + Math.sqrt(s) * 3}px;height:${8 + Math.sqrt(s) * 3}px"></i>${s}Ã—${s}</button>`).join('')}</div>
    <div class="size-inputs">
      <label>Width<input class="field" type="number" id="nw" min="1" max="256" value="${localStorage.getItem('pp.lastW') || 32}" inputmode="numeric"></label>
      <span>Ã—</span>
      <label>Height<input class="field" type="number" id="nh" min="1" max="256" value="${localStorage.getItem('pp.lastH') || 32}" inputmode="numeric"></label>
      <button class="btn primary" id="nCustom">Create</button>
    </div>
    <div class="muted small">Start from a template</div>
    <div class="tpl-strip">${tpls.map(t => `<button class="tpl" data-tpl="${esc(t.id)}"><img src="${t.thumb}" alt=""><span>${esc(t.name)}</span></button>`).join('')}</div>
    <div class="btn-col">
      ${btn('image', 'Turn a picture into pixel art', 'data-n="image"')}
      ${btn('folder', 'Open a project file', 'data-n="file"')}
    </div>`, body => {
    body.onclick = e => {
      const s = e.target.closest('[data-size]');
      if (s) { startNew(+s.dataset.size, +s.dataset.size); return; }
      if (e.target.closest('#nCustom')) {
        const w = +body.querySelector('#nw').value || 32, h = +body.querySelector('#nh').value || 32;
        localStorage.setItem('pp.lastW', w); localStorage.setItem('pp.lastH', h);
        startNew(w, h); return;
      }
      const t = e.target.closest('[data-tpl]');
      if (t) { const rec = findRec(t.dataset.tpl); if (rec) useTemplate(rec); return; }
      const n = e.target.closest('[data-n]');
      if (n?.dataset.n === 'image') fromPicture();
      else if (n?.dataset.n === 'file') openProjectFile();
    };
  });
}

async function fromPicture() {
  const file = await pickFile('image/*');
  if (!file) return;
  let img;
  try { img = await loadImageFile(file); } catch (e) { toast(e.message); return; }
  let size = 32, snap = false;
  openSheet('Picture to pixels', '', function mount(body) {
    const w = img.width >= img.height ? size : Math.max(1, Math.round(size * img.width / img.height));
    const h = img.height >= img.width ? size : Math.max(1, Math.round(size * img.height / img.width));
    body.innerHTML = `
      <div class="preview"><canvas id="pp"></canvas></div>
      <div class="muted small">How many pixels across</div>
      <div class="chips">${[16, 24, 32, 48, 64, 96, 128].map(s => `<button class="chip ${s === size ? 'on' : ''}" data-s="${s}">${s}</button>`).join('')}</div>
      <button class="menu-i" data-snap>${icon('palette')}<span>Use only my palette colours</span><span class="toggle ${snap ? 'on' : ''}"></span></button>
      <div class="row-btns"><button class="btn primary" id="ppGo">Create ${w}Ã—${h}</button></div>`;
    const px = imageToPixels(img, w, h, lastPalette(), snap);
    pixelsToCanvas(px, w, h, fitScale(w, h, Math.min(window.innerWidth - 64, 300)), body.querySelector('#pp'));
    body.onclick = e => {
      const c = e.target.closest('[data-s]'); if (c) { size = +c.dataset.s; mount(body); return; }
      if (e.target.closest('[data-snap]')) { snap = !snap; mount(body); return; }
      if (e.target.closest('#ppGo')) {
        const d = newDoc(w, h, { name: (file.name || 'Picture').replace(/\.[^.]+$/, '').slice(0, 40), palette: lastPalette(), author: myName() });
        d.frames[0].cels[0] = px;
        closeSheet();
        setTimeout(() => openDoc(d), 50);
      }
    };
  });
}

async function openProjectFile() {
  const file = await pickFile('.json,application/json');
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (Array.isArray(data)) { await restoreBackup(data); return; }
    if (!data.frames || !data.w) throw new Error('not a project');
    const d = deserialize(data);
    d.id = uid();
    closeSheet();
    setTimeout(() => openDoc(d), 50);
  } catch { toast('That file is not a Pixel Pocket project'); }
}

async function restoreBackup(list) {
  let n = 0;
  for (const item of list) {
    if (!item?.id || !item.frames) continue;
    const cur = await store.get(item.id);
    if (cur && !cur._deletedAt && (cur.updatedAt || 0) >= (item.updatedAt || 0)) continue;
    const d = deserialize(item);
    await store.put({ ...serialize(d), thumb: thumbDataURL(d), ...localFields(cur), _dirty: true, _deletedAt: null });
    n++;
  }
  closeSheet();
  pushSoon();
  await refreshGallery();
  toast(n ? `Restored ${n} artwork${n > 1 ? 's' : ''}` : 'Everything in that backup is already here');
}

// ---------------------------------------------------------------- settings
function statusText() {
  const c = cloud.getConfig();
  if (!c.owner || !c.repo) return { cls: 'local', text: 'Not set up â€” art stays on this device only.' };
  if (!c.token) return { cls: 'readonly', text: `View only: this device shows art from ${c.owner}/${c.repo} but canâ€™t share its own. To connect it, open the setup link from the gallery owner (or add a token below).` };
  return { cls: 'ok', text: `Connected to ${c.owner}/${c.repo}. Art made here is shared automatically.` };
}

function openSettings() {
  const c = cloud.getConfig();
  const st = statusText();
  const trashed = records.filter(r => r._deletedAt).length;
  const ss = syncState();
  openSheet('Settings', `
    <label class="lbl">Your name <span class="muted small">(shown on art you make)</span>
      <input class="field" id="sName" maxlength="30" value="${esc(myName())}" placeholder="e.g. Alex">
    </label>

    <div class="menu-h">Shared gallery (GitHub)</div>
    <div class="status ${st.cls}">${icon('cloud')}<span>${esc(st.text)}</span></div>
    ${ss.status === 'error' ? `<div class="status err">${esc(ss.msg)}</div>` : ''}
    <div class="two">
      <label class="lbl">Owner<input class="field" id="sOwner" value="${esc(c.owner)}" placeholder="github-username" autocapitalize="off" spellcheck="false"></label>
      <label class="lbl">Repository<input class="field" id="sRepo" value="${esc(c.repo)}" placeholder="pixel-pocket" autocapitalize="off" spellcheck="false"></label>
    </div>
    ${c.auto ? '<p class="muted small">Filled in automatically from this websiteâ€™s address.</p>' : ''}
    <label class="lbl">Save token <span class="muted small">(only needed on devices that save art)</span>
      <input class="field mono" id="sToken" type="password" value="${esc(c.token)}" placeholder="github_pat_â€¦" autocomplete="off" autocapitalize="off" spellcheck="false">
    </label>
    <details class="help" ${c.token ? '' : 'open'}><summary>How do I get a token? (gallery owner only)</summary>
      <ol>
        <li>Press <b>Make a token</b>. GitHub opens with the name, expiry and <b>Contents: Read and write</b> already filled in (sign in as <b>${esc(c.owner || 'the owner')}</b> if asked).</li>
        <li>Under <b>Repository access</b> choose <b>Only select repositories</b> and pick <b>${esc(c.repo || 'your repo')}</b>.</li>
        <li>Press <b>Generate token</b>, copy it, paste it in the box above and press <b>Save &amp; test</b>.</li>
        <li>Press <b>Send setup link</b> and send it to the artist. Opening it connects their phone in one tap.</li>
      </ol>
      <a class="btn" id="sMake" target="_blank" rel="noopener" href="https://github.com/settings/personal-access-tokens/new?name=Pixel+Pocket&description=Lets+the+Pixel+Pocket+app+save+art+to+${encodeURIComponent(c.repo || 'the gallery')}&target_name=${encodeURIComponent(c.owner)}&expires_in=366&contents=write">${icon('link')}<span>Make a token on GitHub</span></a>
      <p class="muted small">The token is kept only on this device. Anyone with it can change the gallery, so donâ€™t post it publicly.</p>
    </details>
    <div class="btn-grid">
      ${btn('check', 'Save & test', 'id="sSave"', 'primary')}
      ${btn('refresh', 'Sync now', 'id="sSync"')}
      ${c.token ? btn('share', 'Send setup link', 'id="sLink"') : ''}
      ${c.token ? btn('x', 'Remove token', 'id="sForget"', 'danger') : ''}
    </div>

    <div class="menu-h">Your art</div>
    <button class="menu-i" id="sTrash">${icon('trash')}<span>Trash</span><span class="muted">${trashed}</span></button>
    <button class="menu-i" id="sBackup">${icon('download')}<span>Back up everything to a file</span></button>
    <button class="menu-i" id="sRestore">${icon('upload')}<span>Restore from a backup file</span></button>

    <div class="menu-h">App</div>
    <button class="menu-i" id="sHaptic">${icon('pixel')}<span>Vibrate on taps</span><span class="toggle ${localStorage.getItem('pp.haptics') !== '0' ? 'on' : ''}"></span></button>
    <button class="menu-i" id="sTips">${icon('help')}<span>Gestures &amp; tips</span></button>
    <details class="help"><summary>Put it on your home screen</summary>
      <p><b>iPhone/iPad:</b> open this site in Safari, tap Share, then <b>Add to Home Screen</b>.</p>
      <p><b>Android:</b> in Chrome tap â‹® then <b>Add to Home screen</b> / <b>Install app</b>.</p>
      <p class="muted small">It then opens full screen like a normal app and works offline.</p>
    </details>
    <p class="muted small center">Pixel Pocket ${VERSION}</p>`, body => {
    body.querySelector('#sName').onchange = e => { localStorage.setItem('pp.name', e.target.value.trim()); toast('Name saved'); };
    const readFields = () => {
      const auto = cloud.detectRepo();
      const owner = body.querySelector('#sOwner').value.trim(), repo = body.querySelector('#sRepo').value.trim();
      cloud.setConfig({
        owner: owner === auto.owner ? '' : owner,
        repo: repo === auto.repo ? '' : repo,
        token: body.querySelector('#sToken').value.trim(),
      });
    };
    body.querySelector('#sSave').onclick = async () => {
      readFields();
      if (!cloud.hasRepo()) { toast('Fill in owner and repository first'); return; }
      toast('Checkingâ€¦', 8000);
      try {
        const info = await cloud.testConnection();
        const cfg = cloud.getConfig();
        if (cfg.token && !info.canPush) toast('Connected, but this token canâ€™t save. Give it Contents: Read and write.', 6000);
        else if (cfg.token) toast('Connected! This device will save to the shared gallery âœ“', 3500);
        else toast('Connected (view only). Add a token to save from here.', 4000);
        const ch = await syncNow();
        if (ch) refreshGallery();
      } catch (e) { toast(e.status === 404 ? 'Repository not found (or the token canâ€™t see it)' : e.message, 6000); }
      openSettings();
    };
    body.querySelector('#sSync').onclick = async () => { readFields(); await syncNow(); refreshGallery(); toast(syncState().msg); };
    body.querySelector('#sLink')?.addEventListener('click', async () => {
      const cfg = cloud.getConfig();
      const payload = btoa(JSON.stringify({ o: cfg.owner, r: cfg.repo, b: cfg.branch, t: cfg.token }));
      const url = `${location.origin}${location.pathname}#setup=${encodeURIComponent(payload)}`;
      if (navigator.share && matchMedia('(pointer: coarse)').matches) {
        try { await navigator.share({ title: 'Pixel Pocket setup', text: 'Open this to connect your Pixel Pocket to our shared gallery (keep it private):', url }); return; }
        catch (e) { if (e.name === 'AbortError') return; }
      }
      try { await navigator.clipboard.writeText(url); toast('Setup link copied. Send it to the artist and keep it private: it can edit the gallery.', 6000); }
      catch { promptSheet('Copy this link', url, { okLabel: 'Done' }); }
    });
    body.querySelector('#sForget')?.addEventListener('click', async () => {
      if (await confirmSheet('Remove token?', 'This device will only be able to view the shared gallery, not save to it. Art already uploaded stays.', 'Remove', true)) {
        cloud.setConfig({ token: '' }); toast('Token removed'); syncNow();
      }
    });
    body.querySelector('#sTrash').onclick = openTrash;
    body.querySelector('#sBackup').onclick = backupAll;
    body.querySelector('#sRestore').onclick = openProjectFile;
    body.querySelector('#sHaptic').onclick = e => {
      const on = localStorage.getItem('pp.haptics') === '0';
      localStorage.setItem('pp.haptics', on ? '1' : '0');
      e.currentTarget.querySelector('.toggle').classList.toggle('on', on);
    };
    body.querySelector('#sTips').onclick = openHelp;
  });
}

function openTrash() {
  const list = records.filter(r => r._deletedAt).sort((a, b) => b._deletedAt - a._deletedAt);
  openSheet('Trash', list.length ? `
    <p class="muted small">Items here are removed for good after 30 days.</p>
    <div class="list">${list.map(r => `
      <div class="list-row">
        <img class="thumb-sm" src="${r.thumb || ''}" alt="">
        <span class="grow">${esc(r.name)}<br><small class="muted">deleted ${timeAgo(r._deletedAt)}</small></span>
        <button class="btn small" data-res="${esc(r.id)}">Restore</button>
        <button class="icon-btn danger" data-kill="${esc(r.id)}" aria-label="Delete forever">${icon('x')}</button>
      </div>`).join('')}</div>
    <div class="row-btns"><button class="btn danger" id="tEmpty">Empty trash</button></div>`
    : '<p class="muted center">Trash is empty.</p>', body => {
    body.onclick = async e => {
      const r = e.target.closest('[data-res]');
      if (r) { await restore(r.dataset.res); openTrash(); return; }
      const k = e.target.closest('[data-kill]');
      if (k) {
        if (await confirmSheet('Delete forever?', 'This canâ€™t be undone on this device.', 'Delete', true)) { await store.del(k.dataset.kill); await refreshGallery(); }
        openTrash(); return;
      }
      if (e.target.closest('#tEmpty')) {
        if (await confirmSheet('Empty trash?', `Delete ${list.length} item(s) forever from this device?`, 'Empty', true)) {
          for (const x of list) await store.del(x.id);
          await refreshGallery();
        }
        openTrash();
      }
    };
  });
}

async function backupAll() {
  const all = (await store.all()).filter(r => !r._deletedAt).map(remotePayload);
  const blob = new Blob([JSON.stringify(all)], { type: 'application/json' });
  await deliverFile(blob, `pixel-pocket-backup-${new Date().toISOString().slice(0, 10)}.json`);
}

// ---------------------------------------------------------------- sync UI
function renderSync(s) {
  const b = $('#syncBtn');
  b.dataset.state = s.status;
  b.title = s.msg || '';
  const line = $('#syncLine');
  const map = {
    local: 'Saved on this device Â· tap to set up the shared gallery',
    readonly: 'Viewing the shared gallery Â· tap to connect this device',
    syncing: 'Syncingâ€¦',
    ok: `Shared gallery Â· synced ${s.last ? timeAgo(s.last) : ''}`,
    offline: 'Offline â€” art is saved here and will upload later',
    error: `Sync problem: ${s.msg}`,
  };
  line.textContent = map[s.status] || '';
  line.dataset.state = s.status;
  renderShareBanner();
}

// Loud warning when this device holds art nobody else can see.
function renderShareBanner() {
  const el = $('#shareBanner');
  const s = syncState();
  const n = records.filter(r => !r._deletedAt && (r._dirty || !r._path)).length;
  const art = n === 1 ? '1 artwork is' : `${n} artworks are`;
  let html = '', err = false;
  if (n && cloud.hasRepo() && !cloud.canWrite()) {
    html = `${icon('cloud')}<span><b>${art} only on this device.</b> Other devices canâ€™t see ${n === 1 ? 'it' : 'them'} until this device is connected.</span><span class="go">Connect</span>`;
  } else if (n && cloud.canWrite() && s.status === 'error') {
    err = true;
    html = `${icon('cloud')}<span><b>${art} not uploaded yet.</b> ${esc(s.msg)}</span><span class="go">Fix</span>`;
  }
  el.innerHTML = html;
  el.classList.toggle('err', err);
  el.classList.toggle('hidden', !html);
}

async function pull() {
  lastPull = Date.now();
  const changed = await syncNow();
  if (changed) await refreshGallery();
  else renderGallery();
}

function handleSetupLink() {
  const m = location.hash.match(/setup=([^&]+)/);
  if (!m) return;
  try {
    const s = JSON.parse(atob(decodeURIComponent(m[1])));
    cloud.setConfig({ owner: s.o, repo: s.r, branch: s.b, token: s.t });
    setTimeout(() => toast('This device is now connected to the shared gallery âœ“', 4000), 300);
  } catch { toast('That setup link is broken'); }
  history.replaceState(null, '', location.pathname + location.search);
}

async function purgeTrash() {
  const old = Date.now() - 30 * 86400000;
  for (const r of await store.all()) if (r._deletedAt && r._deletedAt < old && !r._path) await store.del(r.id);
}

// ---------------------------------------------------------------- boot
async function boot() {
  handleSetupLink();
  initSheet();
  initEditor(editorHooks);
  askPersist();

  $('#newBtn').onclick = openNew;
  $('#settingsBtn').onclick = openSettings;
  $('#syncBtn').onclick = async () => { await pull(); toast(syncState().msg); };
  $('#shareBanner').onclick = openSettings;
  $('#syncLine').onclick = () => (['local', 'readonly', 'error'].includes(syncState().status) ? openSettings() : pull());
  $('#search').oninput = e => { query = e.target.value; renderGallery(); };
  const sortSel = $('#sort');
  sortSel.value = sort;
  sortSel.onchange = () => { sort = sortSel.value; localStorage.setItem('pp.sort', sort); renderGallery(); };
  for (const t of document.querySelectorAll('[data-tab]')) t.onclick = () => {
    tab = t.dataset.tab;
    document.querySelectorAll('[data-tab]').forEach(x => x.classList.toggle('on', x === t));
    renderGallery();
  };
  $('#galleryGrid').addEventListener('click', e => {
    const c = e.target.closest('.card'); if (!c) return;
    const rec = findRec(c.dataset.id);
    if (rec) openPreview(rec);
  });

  onSync(renderSync);
  await purgeTrash();
  await refreshGallery();
  pull();

  setInterval(() => {
    if (document.visibilityState !== 'visible' || editing) return;
    const every = cloud.canWrite() ? 45000 : 180000;
    if (Date.now() - lastPull > every) pull();
    else renderSync(syncState());
  }, 15000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !editing && Date.now() - lastPull > 20000) pull();
    if (document.visibilityState === 'hidden') syncNow({ pull: false });
  });
  window.addEventListener('online', () => syncNow({ pull: !editing }).then(c => c && refreshGallery()));

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

boot();
