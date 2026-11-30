// Optional NotebookLM (Gemini Notebook API, Early Access Public Preview) connector. Independent of the tutor: nothing in Smarto waits for it.
// Official API only: notebook.googleapis.com/v1, OAuth 2.0 (Desktop/installed app: loopback redirect + PKCE). No cookies, no scraping.
// Supported here: list/create notebooks, upload files as sources, read source state. NOT available in the API (Google roadmap, checked
// 2026-11-30): asking a notebook, generating artifacts, deleting, Drive files, Workspace accounts.
// Tokens and a user-owned client live in the OS credential store (server/vault.js): never in the database, backups, exports, logs or API responses.
// Non-secret connection state (last error) is a settings row.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const SCOPE = 'https://www.googleapis.com/auth/notebook';
// The shared Smarto OAuth client (one app, every student signs in to their own account). Empty until the Cloud project, consent
// screen and verification are done; until then the UI says so and offers the advanced own-project setup. Never fake a sign-in.
export const SHARED_CLIENT_ID = '';
const MAX_UPLOAD = 200 * 1048576;
export const NB_ERRORS = {
  not_connected: 'NotebookLM לא מחובר.',
  no_client: 'חסר OAuth client. בגרסת הפיילוט צריך client משלך (פרויקט Google Cloud) או client משותף של Smarto כשיהיה.',
  auth: 'ההרשאה פגה או בוטלה. צריך להתחבר מחדש.',
  not_eligible: 'החשבון הזה לא יכול להשתמש ב-API: חשבונות Workspace (מוסדיים) לא נתמכים בתצוגה המקדימה. אפשר להעלות קבצים ידנית ב-NotebookLM, או להתחבר עם חשבון Google אישי.',
  account_not_found: 'החשבון עוד לא נכנס ל-NotebookLM אף פעם. פתחו את NotebookLM פעם אחת בדפדפן ונסו שוב.',
  permission: 'אין הרשאה לפעולה הזו (scope חסר או מחברת שאינה שלך).',
  rate_limited: 'Google מגביל קצב. הקבצים נשארו בתור וינסו שוב בהמשך.',
  unavailable: 'NotebookLM לא זמין כרגע. שום דבר ב-Smarto לא נפגע; אפשר לנסות שוב.',
  invalid: 'Google דחה את הבקשה.',
};
export class NotebookError extends Error { constructor(code, detail = '', retryAfter = 0) { super(`${NB_ERRORS[code] || code}${detail ? ` (${detail})` : ''}`); this.code = code; this.status = code === 'not_connected' || code === 'no_client' ? 400 : 502; this.retryAfter = retryAfter; this.extra = { code }; } }

// Map an HTTP error from Google to one of the states the UI knows how to recover from.
export function mapError(status, body) {
  const e = body?.error || {}, msg = String(e.message || ''), all = JSON.stringify(body || {});
  if (status === 401) return new NotebookError('auth');
  if (status === 403 && /WORKSPACE_ACCOUNT_NOT_SUPPORTED/.test(all)) return new NotebookError('not_eligible');
  if (status === 403) return new NotebookError('permission', msg.slice(0, 160));
  if (status === 404 && /account not found/i.test(msg)) return new NotebookError('account_not_found');
  if (status === 429) { const d = (e.details || []).find(x => x.retryDelay)?.retryDelay; return new NotebookError('rate_limited', '', parseFloat(d) || 30); }
  if (status >= 500) return new NotebookError('unavailable', String(status));
  return new NotebookError('invalid', `${status} ${msg.slice(0, 160)}`);
}

export function createNotebook({ q, one, run, now, getRow, blobPath, dataDir, port, vault, fetchImpl = globalThis.fetch, bases = {}, minGapMs = Number(process.env.SMARTO_NOTEBOOK_GAP_MS ?? 3100) }) {
  const J = (s, d) => { try { return JSON.parse(s) ?? d; } catch { return d; } };
  const setSetting = (k, v) => run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', k, v);
  // read()/write() keep the old shape { client, tokens, last_error } but split it: secrets to the vault, the rest to settings.
  const read = () => ({ client: J(vault.get('notebook.client'), undefined), tokens: J(vault.get('notebook.tokens'), undefined), ...J(one("SELECT value FROM settings WHERE key='notebook.state'")?.value, {}) });
  const write = o => {
    if (JSON.stringify(o.client) !== vault.get('notebook.client')) vault.set('notebook.client', o.client ? JSON.stringify(o.client) : '');
    if (JSON.stringify(o.tokens) !== vault.get('notebook.tokens')) vault.set('notebook.tokens', o.tokens ? JSON.stringify(o.tokens) : '');
    setSetting('notebook.state', JSON.stringify({ last_error: o.last_error || null }));
  };
  // One-time move from the round-3 plaintext file.
  const legacy = path.join(dataDir, 'notebook-auth.json');
  if (fs.existsSync(legacy)) { try { const o = J(fs.readFileSync(legacy, 'utf8'), {}); write({ ...read(), ...o }); } finally { fs.rmSync(legacy, { force: true }); } }
  // Base URLs come from code or the environment, never from the database (a restored database must not redirect tokens).
  const API = bases.notebook || process.env.SMARTO_NOTEBOOK_BASE || 'https://notebook.googleapis.com';
  const OAUTH = bases.google_oauth || process.env.SMARTO_GOOGLE_OAUTH_BASE || 'https://oauth2.googleapis.com';
  const AUTHZ = 'https://accounts.google.com/o/oauth2/v2/auth';
  // Order: a user-owned client (advanced) wins, then a developer env client (pilot), then the shared Smarto app.
  const client = () => { const own = read().client; return own?.id ? { ...own, source: 'own' } : process.env.SMARTO_GOOGLE_CLIENT_ID ? { id: process.env.SMARTO_GOOGLE_CLIENT_ID, secret: process.env.SMARTO_GOOGLE_CLIENT_SECRET || '', source: 'env' } : SHARED_CLIENT_ID ? { id: SHARED_CLIENT_ID, secret: '', source: 'shared' } : { id: '', secret: '', source: '' }; };
  run(`CREATE TABLE IF NOT EXISTS notebook_sync (id INTEGER PRIMARY KEY, course_id INTEGER, resource_id INTEGER NOT NULL, blob_sha TEXT, notebook TEXT, source_name TEXT, state TEXT, error TEXT DEFAULT '', updated_at TEXT, UNIQUE(resource_id, notebook))`);
  const pending = new Map(); // state -> { verifier, at }
  let syncing = null;
  const redirect = () => `http://127.0.0.1:${port()}/oauth/notebook/callback`;

  function status() {
    const a = read(), c = client();
    const map = Object.fromEntries(q("SELECT key, value FROM settings WHERE key LIKE 'notebook.map.%'").map(r => [r.key.split('.').pop(), JSON.parse(r.value || '{}')]));
    const sync = q('SELECT course_id, state, COUNT(*) n FROM notebook_sync GROUP BY course_id, state');
    const manual = Object.fromEntries(q("SELECT key, value FROM settings WHERE key LIKE 'notebook.manual.%'").map(r => [r.key.split('.').pop(), r.value]));
    return { preview: true, client: { configured: !!c.id, source: c.source, shared_available: !!SHARED_CLIENT_ID, id_hint: c.id ? c.id.slice(0, 12) + '…' : '' }, connected: !!a.tokens?.refresh_token, storage: vault.storage('notebook.tokens'), last_error: a.last_error || null, manual,
      map, sync, syncing: syncing?.course_id || null, scope: SCOPE,
      supported: ['create_notebook', 'list_notebooks', 'upload_file', 'source_status'], unsupported: ['ask_notebook', 'artifacts', 'delete', 'drive_files', 'workspace_accounts'] };
  }
  function setClient({ id = '', secret = '' }) { const a = read(); a.client = id ? { id: String(id).trim(), secret: String(secret || '').trim() } : undefined; write(a); return status(); }
  // Local disconnect forgets the tokens on this computer. With revoke, Google is also told to cancel the grant (oauth2 /revoke),
  // which ends access everywhere this grant was used. Local tokens are removed even if Google cannot be reached.
  async function disconnect({ revoke = false } = {}) {
    const a = read(); let revoked = null;
    if (revoke && a.tokens?.refresh_token) {
      try { const r = await fetchImpl(`${OAUTH}/revoke`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: a.tokens.refresh_token }), signal: AbortSignal.timeout(15000) }); revoked = r.ok || r.status === 400; }
      catch { revoked = false; }
    }
    delete a.tokens; delete a.last_error; write(a);
    return { ...status(), revoked };
  }
  // Manual path: the learner keeps their own notebook link per course (no API, works for any account type).
  function manualLink(courseId, url = '') {
    url = String(url).trim();
    if (url && !/^https:\/\/(notebooklm|notebook)\.google\.com\//.test(url)) throw Object.assign(new NotebookError('invalid', 'הקישור צריך להתחיל ב-https://notebooklm.google.com/'), { status: 400 });
    if (url) setSetting(`notebook.manual.${courseId}`, url); else run('DELETE FROM settings WHERE key=?', `notebook.manual.${courseId}`);
    return status();
  }
  // Files to upload by hand: the course's current files, solutions only if the learner asked.
  const exportFiles = (courseId, { include_solutions = false } = {}) => q(`SELECT id, title, blob_sha, original_name FROM resources WHERE course_id=? AND deleted_at IS NULL AND blob_sha IS NOT NULL ${include_solutions ? '' : "AND COALESCE(material_type,'')<>'solution'"}`, courseId);

  function connectUrl() {
    const c = client(); if (!c.id) throw new NotebookError('no_client');
    const verifier = crypto.randomBytes(48).toString('base64url');
    const state = crypto.randomBytes(16).toString('base64url');
    pending.set(state, { verifier, at: Date.now() });
    const u = new URL(AUTHZ);
    for (const [k, v] of Object.entries({ client_id: c.id, redirect_uri: redirect(), response_type: 'code', scope: SCOPE, code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', state, access_type: 'offline', prompt: 'consent' })) u.searchParams.set(k, v);
    return { url: u.toString() };
  }
  async function token(params) {
    const c = client();
    const res = await fetchImpl(`${OAUTH}/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: c.id, ...(c.secret ? { client_secret: c.secret } : {}), ...params }) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new NotebookError(j.error === 'invalid_grant' ? 'auth' : 'invalid', String(j.error || res.status));
    return j;
  }
  async function callback(p) {
    const st = pending.get(p.get('state') || '');
    if (!st || Date.now() - st.at > 10 * 60000) return { ok: false, message: 'בקשת ההתחברות לא מוכרת או שפג תוקפה. התחילו שוב מההגדרות.' };
    pending.delete(p.get('state'));
    if (p.get('error')) return { ok: false, message: `ההתחברות בוטלה (${p.get('error')}).` };
    const t = await token({ code: p.get('code') || '', grant_type: 'authorization_code', redirect_uri: redirect(), code_verifier: st.verifier });
    const a = read(); a.tokens = { refresh_token: t.refresh_token || a.tokens?.refresh_token, access_token: t.access_token, expires_at: Date.now() + (t.expires_in || 3600) * 1000 - 60000 }; delete a.last_error; write(a);
    return { ok: true, message: 'NotebookLM מחובר. אפשר לסגור את הלשונית ולחזור ל-Smarto.' };
  }
  async function access() {
    const a = read(); if (!a.tokens?.refresh_token) throw new NotebookError('not_connected');
    if (a.tokens.access_token && a.tokens.expires_at > Date.now()) return a.tokens.access_token;
    const t = await token({ refresh_token: a.tokens.refresh_token, grant_type: 'refresh_token' });
    a.tokens = { ...a.tokens, access_token: t.access_token, expires_at: Date.now() + (t.expires_in || 3600) * 1000 - 60000 }; write(a);
    return t.access_token;
  }
  async function call(method, url, { json, body, headers = {} } = {}, retried = false) {
    let res;
    try { res = await fetchImpl(url, { method, headers: { Authorization: `Bearer ${await access()}`, ...(json ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: json ? JSON.stringify(json) : body, signal: AbortSignal.timeout(120000) }); }
    catch (e) { if (e instanceof NotebookError) throw e; throw new NotebookError('unavailable', e.name === 'TimeoutError' ? 'timeout' : 'network'); }
    const data = await res.json().catch(() => null);
    if (res.ok) return data;
    if (res.status === 401 && !retried) { const a = read(); if (a.tokens) { a.tokens.expires_at = 0; write(a); } return call(method, url, { json, body, headers }, true); }
    const err = mapError(res.status, data);
    if (['not_eligible', 'account_not_found', 'auth'].includes(err.code)) { const a = read(); a.last_error = { code: err.code, at: now() }; write(a); }
    throw err;
  }

  const listNotebooks = async () => (await call('GET', `${API}/v1/notebooks?pageSize=100`))?.notebooks || [];
  const createNb = title => call('POST', `${API}/v1/notebooks`, { json: { display_name: String(title).slice(0, 500) } });
  function map(courseId, { notebook = '', include_solutions = false }) {
    if (notebook && !/^notebooks\/[\w-]+$/.test(notebook)) throw new NotebookError('invalid', 'notebook name');
    run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', `notebook.map.${courseId}`, JSON.stringify({ notebook, include_solutions: !!include_solutions }));
    return status();
  }

  // Upload the course's placed files that are not in the notebook yet. Solutions are excluded unless the learner included them.
  // Runs in the background; progress is per file in notebook_sync. A failure here never touches the course, its files or progress.
  function syncCourse(courseId) {
    const course = getRow('courses', courseId); if (!course) throw new NotebookError('invalid', 'course');
    if (syncing) return { started: false, busy: syncing.course_id };
    const m = JSON.parse(one('SELECT value FROM settings WHERE key=?', `notebook.map.${courseId}`)?.value || '{}');
    const files = q(`SELECT id, title, blob_sha, original_name, mime, material_type FROM resources WHERE course_id=? AND deleted_at IS NULL AND blob_sha IS NOT NULL ${m.include_solutions ? '' : "AND COALESCE(material_type,'')<>'solution'"}`, courseId);
    const set = (r, nb, o) => run(`INSERT INTO notebook_sync (course_id, resource_id, blob_sha, notebook, source_name, state, error, updated_at) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(resource_id, notebook) DO UPDATE SET blob_sha=excluded.blob_sha, source_name=COALESCE(excluded.source_name, source_name), state=excluded.state, error=excluded.error, updated_at=excluded.updated_at`, courseId, r.id, r.blob_sha, nb, o.source_name ?? null, o.state, o.error || '', now());
    syncing = { course_id: courseId, promise: (async () => {
      let nb = m.notebook;
      try {
        if (!nb) { nb = (await createNb(`${course.name} (Smarto)`)).name; map(courseId, { ...m, notebook: nb }); }
        for (const [i, r] of files.entries()) {
          const prev = one('SELECT * FROM notebook_sync WHERE resource_id=? AND notebook=?', r.id, nb);
          if (prev && prev.blob_sha === r.blob_sha && ['PROCESSING', 'ACTIVE'].includes(prev.state)) continue;
          const f = blobPath(r.blob_sha); const size = fs.statSync(f).size;
          if (size > MAX_UPLOAD) { set(r, nb, { state: 'too_large', error: 'מעל 200MiB, המגבלה של ה-API' }); continue; }
          if (i && minGapMs) await new Promise(x => setTimeout(x, minGapMs)); // 20 uploads per minute per user
          try {
            const out = await call('POST', `${API}/upload/v1/${nb}/sources:upload?uploadType=media&source.displayName=${encodeURIComponent(r.original_name || r.title)}`, { body: fs.readFileSync(f), headers: { 'Content-Type': r.mime || 'application/octet-stream' } });
            set(r, nb, { source_name: out?.source?.name, state: out?.source?.state || 'PROCESSING' });
          } catch (e) {
            set(r, nb, { state: e.code === 'rate_limited' ? 'queued' : 'failed', error: e.message });
            if (['auth', 'not_eligible', 'account_not_found', 'not_connected'].includes(e.code)) break; // account-level: stop, keep the rest queued
            if (e.code === 'rate_limited') await new Promise(x => setTimeout(x, Math.min(60, e.retryAfter) * 1000));
          }
        }
      } catch (e) { const a = read(); a.last_error = { code: e.code || 'unavailable', message: e.message, at: now() }; write(a); }
      finally { syncing = null; }
    })() };
    return { started: true, files: files.length };
  }
  // Refresh PROCESSING sources (Google ingests asynchronously).
  async function refresh(courseId) {
    for (const s of q("SELECT * FROM notebook_sync WHERE course_id=? AND state='PROCESSING' AND source_name IS NOT NULL LIMIT 20", courseId)) {
      try { const src = await call('GET', `${API}/v1/${s.source_name}`); run('UPDATE notebook_sync SET state=?, error=?, updated_at=? WHERE id=?', src.state, src.error?.message || '', now(), s.id); }
      catch (e) { run('UPDATE notebook_sync SET error=?, updated_at=? WHERE id=?', e.message, now(), s.id); }
    }
    return q('SELECT resource_id, state, error, source_name FROM notebook_sync WHERE course_id=?', courseId);
  }
  return { status, setClient, disconnect, manualLink, exportFiles, connectUrl, callback, listNotebooks, map, syncCourse, refresh, waitSync: () => syncing?.promise };
}
