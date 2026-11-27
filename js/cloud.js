// GitHub storage. Art lives as files on a separate branch ("gallery") of the site's own repo,
// so anyone opening the site can see it, and saving needs a GitHub token on that device.

const API = 'https://api.github.com';
const KEY = 'pp.cloud';

export function detectRepo() {
  const m = location.hostname.match(/^([^.]+)\.github\.io$/i);
  if (!m) return {};
  const seg = location.pathname.split('/').filter(Boolean)[0];
  const repo = seg && !seg.includes('.') ? seg : location.hostname;
  return { owner: m[1], repo };
}

export function getConfig() {
  let s = {};
  try { s = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { /* ignore */ }
  const auto = detectRepo();
  return {
    owner: s.owner || auto.owner || '',
    repo: s.repo || auto.repo || '',
    branch: s.branch || 'gallery',
    token: s.token || '',
    auto: !s.owner && !!auto.owner,
  };
}

export function setConfig(patch) {
  let s = {};
  try { s = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { /* ignore */ }
  Object.assign(s, patch);
  for (const k of Object.keys(s)) if (s[k] === '' || s[k] == null) delete s[k];
  localStorage.setItem(KEY, JSON.stringify(s));
}

export const hasRepo = () => { const c = getConfig(); return !!(c.owner && c.repo); };
export const canWrite = () => { const c = getConfig(); return !!(c.owner && c.repo && c.token); };

export class CloudError extends Error {
  constructor(msg, status) { super(msg); this.status = status; }
}

async function api(path, { method = 'GET', body, raw } = {}) {
  const c = getConfig();
  const headers = { Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  if (c.token) headers.Authorization = 'Bearer ' + c.token;
  if (body) headers['Content-Type'] = 'application/json';
  let r;
  try {
    r = await fetch(API + path, { method, headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
  } catch {
    throw new CloudError('No internet connection', 0);
  }
  if (r.ok) return raw ? r.text() : r.status === 204 ? null : r.json();
  let msg = '';
  try { msg = (await r.json()).message || ''; } catch { /* ignore */ }
  if (r.status === 401) throw new CloudError('GitHub token is wrong or expired', 401);
  if ((r.status === 403 || r.status === 429) && r.headers.get('x-ratelimit-remaining') === '0') {
    const reset = +r.headers.get('x-ratelimit-reset') * 1000;
    const mins = Math.max(1, Math.round((reset - Date.now()) / 60000));
    throw new CloudError(`GitHub is busy — try again in ${mins} min`, 429);
  }
  if (r.status === 403) throw new CloudError('This token is not allowed to save to the repo', 403);
  throw new CloudError(msg || `GitHub error ${r.status}`, r.status);
}

const repoPath = () => { const c = getConfig(); return `/repos/${c.owner}/${c.repo}`; };

// Check that the repo exists and whether we can write to it.
export async function testConnection() {
  const info = await api(repoPath());
  return { canPush: !!info.permissions?.push, isPrivate: info.private, defaultBranch: info.default_branch };
}

async function headCommit() {
  const c = getConfig();
  try {
    const ref = await api(`${repoPath()}/git/ref/heads/${encodeURIComponent(c.branch)}`);
    return ref.object.sha;
  } catch (e) {
    if (e.status === 404 || e.status === 409) return null;
    throw e;
  }
}

// List art files. Returns { commit, items: [{ path, sha, id, folder }] }.
export async function listRemote() {
  const commit = await headCommit();
  if (!commit) return { commit: null, items: [] };
  const tree = await api(`${repoPath()}/git/trees/${commit}?recursive=1`);
  const items = [];
  for (const t of tree.tree || []) {
    const m = t.type === 'blob' && t.path.match(/^(art|templates)\/([\w-]+)\.json$/);
    if (m) items.push({ path: t.path, sha: t.sha, folder: m[1], id: m[2] });
  }
  return { commit, items, paths: new Set((tree.tree || []).map(t => t.path)) };
}

export async function fetchItem(item, commit) {
  const c = getConfig();
  let text;
  if (c.token) {
    text = await api(`${repoPath()}/git/blobs/${item.sha}`, { raw: true });
  } else {
    // Public read without using API rate limit: raw file at an exact commit (never stale).
    const r = await fetch(`https://raw.githubusercontent.com/${c.owner}/${c.repo}/${commit}/${item.path}`);
    if (!r.ok) throw new CloudError('Could not download art', r.status);
    text = await r.text();
  }
  return JSON.parse(text);
}

export function rawUrl(path) {
  const c = getConfig();
  return `https://raw.githubusercontent.com/${c.owner}/${c.repo}/${encodeURIComponent(c.branch)}/${path}`;
}

// Same hash git uses, so we know a file's sha without asking GitHub.
export async function gitBlobSha(text) {
  const enc = new TextEncoder();
  const body = enc.encode(text);
  const head = enc.encode(`blob ${body.length}\0`);
  const all = new Uint8Array(head.length + body.length);
  all.set(head); all.set(body, head.length);
  const h = await crypto.subtle.digest('SHA-1', all);
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
}

const GALLERY_README = '# Pixel Pocket gallery\n\nThis branch holds the art saved from the Pixel Pocket app: `art/` and `templates/`, each as a `.json` file (the art) plus a `.png` preview.\nIt is written by the app; the website itself lives on the main branch.\n';

// Write several files (and deletes) as ONE commit on the gallery branch.
// changes: [{ path, content } | { path, base64 } | { path, delete: true }]
export async function commitFiles(changes, message) {
  const c = getConfig();
  const rp = repoPath();
  for (let attempt = 0; attempt < 4; attempt++) {
    const parent = await headCommit();
    let baseTree = null, keep = null;
    const dels = new Set(changes.filter(ch => ch.delete).map(ch => ch.path));
    const writes = changes.filter(ch => !ch.delete);
    if (parent) {
      const cm = await api(`${rp}/git/commits/${parent}`);
      baseTree = cm.tree.sha;
      if (dels.size) {
        // GitHub can't delete the last file of a folder on top of a base tree,
        // so with deletes we send the complete new file list instead.
        const t = await api(`${rp}/git/trees/${baseTree}?recursive=1`);
        const all = (t.tree || []).filter(e => e.type === 'blob');
        if (!all.some(e => dels.has(e.path)) && !writes.length) return parent; // nothing to do
        const written = new Set(writes.map(w => w.path));
        keep = all.filter(e => !dels.has(e.path) && !written.has(e.path)).map(e => ({ path: e.path, mode: e.mode, type: 'blob', sha: e.sha }));
      }
    }
    if (!writes.length && !keep) return parent;
    const tree = keep || [];
    if (!parent) tree.push({ path: 'README.md', mode: '100644', type: 'blob', content: GALLERY_README });
    for (const ch of writes) {
      if (ch.base64 != null) {
        const blob = await api(`${rp}/git/blobs`, { method: 'POST', body: { content: ch.base64, encoding: 'base64' } });
        tree.push({ path: ch.path, mode: '100644', type: 'blob', sha: blob.sha });
      } else {
        tree.push({ path: ch.path, mode: '100644', type: 'blob', content: ch.content });
      }
    }
    if (!tree.length) tree.push({ path: 'README.md', mode: '100644', type: 'blob', content: GALLERY_README });
    const newTree = await api(`${rp}/git/trees`, { method: 'POST', body: baseTree && !keep ? { base_tree: baseTree, tree } : { tree } });
    const commit = await api(`${rp}/git/commits`, { method: 'POST', body: { message, tree: newTree.sha, parents: parent ? [parent] : [] } });
    try {
      if (parent) await api(`${rp}/git/refs/heads/${encodeURIComponent(c.branch)}`, { method: 'PATCH', body: { sha: commit.sha } });
      else await api(`${rp}/git/refs`, { method: 'POST', body: { ref: `refs/heads/${c.branch}`, sha: commit.sha } });
      return commit.sha;
    } catch (e) {
      // Someone else saved at the same moment: rebuild on top of their commit and retry.
      if (e.status === 422 || e.status === 409) continue;
      throw e;
    }
  }
  throw new CloudError('Another device saved at the same time — try again', 409);
}
