// Smarto local server: JSON API + static UI + file storage + tutoring. Binds to 127.0.0.1 only.
import { isMetaHeading } from './classify.js';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { openDb, tableColumns, now, SCHEMA_VERSION } from './db.js';
import { readZip, writeZip } from './zip.js';
import { extract, kindOf, mimeOf, extOf, externalDeps } from './extract.js';
import * as pkgs from './packages.js';
import { createProviders, PROVIDERS, redact } from './providers.js';
import { createTutor, FORMAT_LABEL } from './tutor.js';
import { createLearning } from './learning.js';
import { createImporter } from './importer.js';
import { createNotebook } from './notebook.js';
import { capabilities, parseSubtitles, EXTRACTOR_VERSION, AUDIO, VIDEO } from './ingest.js';

const PUBLIC = path.join(import.meta.dirname, '..', 'public');
const STATIC_MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png' };
// Heavy columns are fetched per row, not in /api/state.
const HEAVY = { resources: ['text_content', 'body', 'gen_body'], resource_versions: ['body'], summary_versions: ['snapshot'], proposals: ['body_md'], packages: ['manifest'] };
// Read through their own routes only; never written by the generic row API (append-only evidence, internal state).
const STATE_SKIP = ['chunks', 'messages', 'progress_resets', 'imports', 'import_items', 'notebook_sync'];
const LOCKED = ['chunks', 'messages', 'jobs', 'usage', 'attempts', 'sessions', 'packages', 'assignment_scopes', 'topic_detections', 'progress_resets', 'imports', 'import_items', 'notebook_sync'];
const JOINS = ['resource_topics', 'resource_relations', 'assignment_topics', 'assignment_resources', 'exam_topics', 'exam_resources', 'summary_sources', 'application_projects'];
export const APP_VERSION = '2.0.0';
// Display/download name only: files are stored by hash, so a name never becomes a path. Still strip separators, control chars and Windows-reserved forms.
export const safeName = raw => {
  let n = String(raw || '').split(/[\\/]/).pop().replace(/[\x00-\x1f<>:"|?*]/g, '_').replace(/[. ]+$/, '').trim().slice(0, 200);
  if (!n || /^\.+$/.test(n)) n = 'file';
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n)) n = '_' + n;
  return n;
};
const PRIVATE = ['blobs', 'sqlite_sequence'];
const VERSION_GAP_MS = 30 * 60 * 1000;

export function createApp({ dataDir, port, maxUploadMb = 1024, providerBases = {}, fetchImpl }) {
  const dirs = { blobs: path.join(dataDir, 'blobs'), tmp: path.join(dataDir, 'tmp'), backups: path.join(dataDir, 'backups'), auto: path.join(dataDir, 'backups', 'auto'), open: path.join(dataDir, 'tmp', 'open') };
  Object.values(dirs).forEach(d => fs.mkdirSync(d, { recursive: true }));
  const dbFile = path.join(dataDir, 'study.db');
  let db = openDb(dbFile);
  let cols = tableColumns(db);

  const SHA = /^[0-9a-f]{64}$/;
  const blobPath = sha => { if (!SHA.test(sha)) throw httpErr(400, 'invalid file reference'); return path.join(dirs.blobs, sha.slice(0, 2), sha); }; // sha comes from the DB, which a restore can replace
  const q = (sql, ...a) => db.prepare(sql).all(...a);
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const run = (sql, ...a) => db.prepare(sql).run(...a);
  let txDepth = 0; // nested tx() calls join the outer transaction
  const tx = fn => { if (txDepth) return fn(); txDepth++; db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } finally { txDepth--; } };
  const userTable = t => cols[t] && !PRIVATE.includes(t) && !JOINS.includes(t);
  const writable = t => userTable(t) && !LOCKED.includes(t);
  const getRow = (t, id) => one(`SELECT * FROM ${t} WHERE id=?`, id);

  function insert(t, data) {
    const c = cols[t], row = {};
    for (const k of Object.keys(data)) if (c.includes(k) && k !== 'id') row[k] = norm(data[k]);
    if (c.includes('created_at')) row.created_at = now();
    if (c.includes('updated_at')) row.updated_at = row.created_at;
    const keys = Object.keys(row);
    const id = run(`INSERT INTO ${t} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, ...keys.map(k => row[k])).lastInsertRowid;
    return getRow(t, Number(id));
  }
  const norm = v => typeof v === 'boolean' ? Number(v) : (v !== null && typeof v === 'object') ? JSON.stringify(v) : v;

  function update(t, id, data) {
    const prev = getRow(t, id);
    if (!prev) throw httpErr(404, 'not found');
    if (data._base && prev.updated_at && data._base !== prev.updated_at) throw httpErr(409, 'changed elsewhere', { current: prev });
    const set = {};
    for (const k of Object.keys(data)) if (cols[t].includes(k) && !['id', 'created_at', 'updated_at'].includes(k)) set[k] = norm(data[k]);
    if (!Object.keys(set).length) return prev;
    // Version history: keep earlier note text, at most one snapshot per 30 minutes of editing.
    if (t === 'resources' && 'body' in set && prev.body && set.body !== prev.body) {
      const last = one('SELECT created_at FROM resource_versions WHERE resource_id=? AND body IS NOT NULL ORDER BY id DESC LIMIT 1', id);
      if (!last || Date.now() - Date.parse(last.created_at) > VERSION_GAP_MS) run('INSERT INTO resource_versions (resource_id, body, label, created_at) VALUES (?,?,?,?)', id, prev.body, 'שמירה אוטומטית', now());
    }
    if (t === 'resources' && 'body' in set) set.text_content = set.body;
    if (cols[t].includes('updated_at')) set.updated_at = now();
    const keys = Object.keys(set);
    run(`UPDATE ${t} SET ${keys.map(k => k + '=?').join(',')} WHERE id=?`, ...keys.map(k => set[k]), id);
    return getRow(t, id);
  }

  function state() {
    const out = {};
    for (const t of Object.keys(cols)) {
      if (PRIVATE.includes(t) || STATE_SKIP.includes(t)) continue;
      const pick = cols[t].filter(c => !(HEAVY[t] || []).includes(c));
      out[t] = q(`SELECT ${pick.join(',')} FROM ${t}`);
    }
    out.settings = Object.fromEntries(out.settings.map(s => [s.key, s.value]));
    out.meta = { dataDir, schema: SCHEMA_VERSION, port, version: APP_VERSION, maxUploadMb, provider: providers.primary(), formats: FORMAT_LABEL };
    return out;
  }

  // ---- files ----
  // Streams the request body to a temp file while hashing. Over-limit or aborted uploads leave nothing behind.
  async function receiveFile(req) {
    const tmp = path.join(dirs.tmp, crypto.randomUUID());
    const hash = crypto.createHash('sha256');
    const max = maxUploadMb * 1048576;
    let size = 0;
    if (Number(req.headers['content-length'] || 0) > max) { req.resume(); throw httpErr(413, `הקובץ גדול מדי (מעל ${maxUploadMb} MB)`); }
    try {
      await new Promise((resolve, reject) => {
        const out = fs.createWriteStream(tmp);
        const fail = e => { req.unpipe(out); out.destroy(); req.resume(); reject(e); };
        req.on('data', c => { hash.update(c); size += c.length; if (size > max) fail(httpErr(413, `הקובץ גדול מדי (מעל ${maxUploadMb} MB)`)); });
        req.on('aborted', () => fail(httpErr(400, 'ההעלאה הופסקה')));
        req.on('error', fail); out.on('error', fail); out.on('finish', resolve);
        req.pipe(out);
      });
    } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
    return { tmp, sha: hash.digest('hex'), size };
  }
  function storeBlob({ tmp, sha, size }) {
    const dest = blobPath(sha);
    if (fs.existsSync(dest)) fs.rmSync(tmp);
    else { fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.renameSync(tmp, dest); }
    run('INSERT OR IGNORE INTO blobs (sha, size, created_at) VALUES (?,?,?)', sha, size, now());
    return dest;
  }

  async function upload(req, p) {
    const name = safeName(p.get('name'));
    const got = await receiveFile(req);
    const file = storeBlob(got);
    const ex = extract(file, name, () => fs.readFileSync(file));
    const versionOf = Number(p.get('resource_id')) || null;
    if (versionOf) {
      const r = getRow('resources', versionOf);
      if (!r) throw httpErr(404, 'resource not found');
      tx(() => {
        run('INSERT INTO resource_versions (resource_id, blob_sha, original_name, label, created_at) VALUES (?,?,?,?,?)', r.id, r.blob_sha, r.original_name, 'גרסה קודמת', now());
        update('resources', r.id, { blob_sha: got.sha, original_name: name, mime: mimeOf(name), kind: kindOf(name), text_content: ex.text, text_status: ex.status });
      });
      learning.enqueue('chunk', r.id);
      return { resource: getRow('resources', r.id), duplicates: [] };
    }
    const duplicates = q('SELECT id, title, course_id FROM resources WHERE blob_sha=? AND deleted_at IS NULL', got.sha);
    const num = k => Number(p.get(k)) || null;
    const resource = tx(() => {
      const r = insert('resources', {
        title: p.get('title') || name.replace(/\.[^.]+$/, ''), kind: kindOf(name), role: p.get('role') || 'material', source: p.get('source') || 'other',
        course_id: num('course_id'), folder_id: num('folder_id'), lesson_id: num('lesson_id'), blob_sha: got.sha, original_name: name, mime: mimeOf(name),
        text_content: ex.text, text_status: ex.status,
      });
      for (const tid of (p.get('topic_ids') || '').split(',').map(Number).filter(Boolean)) run('INSERT OR IGNORE INTO resource_topics VALUES (?,?)', r.id, tid);
      return r;
    });
    delete resource.text_content;
    if (resource.blob_sha) learning.enqueue('chunk', resource.id);
    return { resource, duplicates };
  }

  function fileFor(id, versionId) {
    const r = getRow('resources', id);
    if (!r) throw httpErr(404, 'not found');
    const v = versionId ? one('SELECT * FROM resource_versions WHERE id=? AND resource_id=?', versionId, id) : null;
    const sha = v ? v.blob_sha : r.blob_sha, name = v ? v.original_name : r.original_name;
    if (!sha) throw httpErr(404, 'no file');
    const file = blobPath(sha);
    if (!fs.existsSync(file)) throw httpErr(410, 'file missing', { missing: true });
    return { r, file, name };
  }

  function serveFile(res, id, p) {
    const { r, file, name } = fileFor(id, Number(p.get('v')) || null);
    const download = p.get('download') === '1';
    const ext = extOf(name);
    const headers = {
      'Content-Type': download ? 'application/octet-stream' : mimeOf(name) + (mimeOf(name).startsWith('text/') ? '; charset=utf-8' : ''),
      'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(name)}`,
      'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
    };
    if (!download && (ext === 'html' || ext === 'htm' || ext === 'svg')) {
      // Isolation for imported HTML: opaque origin (sandbox without allow-same-origin), no network, no forms.
      const scripts = p.has('scripts') ? p.get('scripts') === '1' : !!r.html_scripts;
      const ext = p.has('external') ? p.get('external') === '1' : !!r.html_external;
      const net = ext ? ' https:' : '';
      headers['Content-Security-Policy'] = [`sandbox${scripts ? ' allow-scripts' : ''} allow-popups allow-popups-to-escape-sandbox`, "default-src 'none'",
        `script-src 'unsafe-inline'${net}`, `style-src 'unsafe-inline' data:${net}`, `img-src data: blob:${net}`, `font-src data:${net}`, `media-src data:${net}`,
        "connect-src 'none'", "form-action 'none'", "base-uri 'none'", "frame-src 'none'"].join('; ');
    } else if (!download && ext !== 'pdf') headers['Content-Security-Policy'] = "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'";
    res.writeHead(200, { ...headers, 'Content-Length': fs.statSync(file).size });
    fs.createReadStream(file).pipe(res);
  }

  const fileSafe = b => { const { blob_sha, original_name, mime, ...rest } = b || {}; return rest; }; // file fields change only through upload/version routes
  const OPENABLE = new Set(['pdf', 'doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx', 'csv', 'txt', 'md', 'rtf', 'odt', 'ods', 'odp', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'mp3', 'mp4', 'm4a', 'wav', 'webm', 'zip', 'java', 'c', 'cpp', 'sql', 'json', 'ipynb']);
  function openExternal(id) {
    const { file, name } = fileFor(id);
    const dir = path.join(dirs.open, `${id}-${Date.now()}`);
    if (!OPENABLE.has(extOf(safeName(name)))) throw httpErr(400, 'מטעמי אבטחה Smarto לא פותחת סוג קובץ זה בתוכנה. אפשר להוריד אותו ולפתוח ידנית.');
    fs.mkdirSync(dir, { recursive: true });
    const safe = safeName(name);
    const copy = path.join(dir, safe);
    fs.copyFileSync(file, copy);
    const cmd = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
    spawn(cmd, [copy], { detached: true, stdio: 'ignore' }).unref();
    return { ok: true, copy };
  }

  // ---- search: plain substring match (works with Hebrew prefixes), all terms must appear ----
  function search(qs) {
    const terms = qs.toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return [];
    const sets = [
      ['resources', 'title', ['title', 'tags', 'notes', 'original_name', 'url', 'body', 'text_content']],
      ['assignments', 'title', ['title', 'instructions_md', 'next_action', 'notes_md', 'draft_md', 'feedback_md']],
      ['exams', 'title', ['title', 'location', 'notes_md']],
      ['applications', 'title', ['title', 'learned', 'problem', 'proposal', 'benefit', 'questions', 'acceptance', 'next_action']],
      ['topics', 'name', ['name', 'description']],
      ['lessons', 'title', ['title', 'notes_md', 'date']],
    ];
    const out = [];
    for (const [t, titleCol, fields] of sets) {
      for (const row of q(`SELECT * FROM ${t} WHERE deleted_at IS NULL`)) {
        const hay = fields.map(f => String(row[f] ?? '').toLowerCase());
        if (!terms.every(term => hay.some(h => h.includes(term)))) continue;
        const matched = fields.filter((f, i) => terms.some(term => hay[i].includes(term)));
        const f = matched[0], text = String(row[f] ?? ''), at = text.toLowerCase().indexOf(terms.find(term => text.toLowerCase().includes(term)));
        out.push({ table: t, id: row.id, title: row[titleCol], course_id: row.course_id ?? null, kind: row.kind, source: row.source, text_status: row.text_status,
          matched, snippet: text.slice(Math.max(0, at - 60), at + 140).replace(/\s+/g, ' ') });
      }
    }
    return out.slice(0, 200);
  }

  // ---- export ----
  const mdName = s => String(s || 'untitled').replace(/[\\/:*?"<>|\n]/g, '_').slice(0, 80);
  function exportAllMd() {
    const file = path.join(dirs.tmp, `smarto-notes-${stamp()}.zip`);
    const entries = [];
    const courseName = id => mdName(getRow('courses', id)?.name || 'לא ממוין');
    for (const n of q("SELECT * FROM resources WHERE kind='note' AND deleted_at IS NULL")) entries.push({ name: `${courseName(n.course_id)}/notes/${n.id}-${mdName(n.title)}.md`, data: Buffer.from(`# ${n.title}\n\n${n.body || ''}`) });
    for (const a of q('SELECT * FROM applications WHERE deleted_at IS NULL')) entries.push({ name: `applications/${a.id}-${mdName(a.title)}.md`, data: Buffer.from(briefMd(a)) });
    writeZip(file, entries);
    return file;
  }
  function briefMd(a) {
    const course = getRow('courses', a.course_id)?.name, topic = getRow('topics', a.topic_id)?.name, r = a.resource_id ? getRow('resources', a.resource_id) : null;
    const notes = r ? [r, ...q('SELECT x.* FROM resource_relations l JOIN resources x ON x.id = CASE WHEN l.resource_id=? THEN l.related_id ELSE l.resource_id END WHERE (l.resource_id=? OR l.related_id=?) AND x.deleted_at IS NULL', r.id, r.id, r.id)] : [];
    const projects = q('SELECT p.name FROM application_projects ap JOIN projects p ON p.id = ap.project_id WHERE ap.application_id=? AND p.deleted_at IS NULL ORDER BY p.sort, p.id', a.id).map(x => x.name);
    const target = projects.join(' + ') || '(no project selected)';
    const sec = (h, v) => v && String(v).trim() ? `## ${h}\n\n${v}\n\n` : `## ${h}\n\n_(לא מולא)_\n\n`;
    return `# Implementation brief: ${a.title}\n\n` +
      `> Learning-derived idea for **${target}**. It is a proposal, not a decision: validate it against the real codebase, data and users before implementing.\n\n` +
      `- Target project: ${target}\n- Status: ${a.status}\n- Course: ${course || '—'}\n- Topic: ${topic || '—'}\n- Exported: ${new Date().toISOString().slice(0, 10)}\n\n` +
      sec('What I learned', a.learned) + sec('Problem / opportunity', a.problem) + sec('Proposed application', a.proposal) + sec('Expected benefit', a.benefit) +
      sec('Assumptions and open questions to validate', a.questions) + sec('Acceptance criteria', a.acceptance) + sec('Next action', a.next_action) +
      (notes.length ? `## Supporting learning notes\n\n` + notes.map(n => `### ${n.title} (${n.source})\n\n${(n.body || n.notes || '').trim().slice(0, 4000) || '_(file: ' + (n.original_name || n.url || '') + ' — attach separately if needed)_'}\n`).join('\n') : '');
  }

  // ---- backup / restore ----
  const localNow = () => new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Jerusalem' }); // 'YYYY-MM-DD HH:MM:SS'
  const stamp = () => localNow().slice(0, 16).replace(/[ :]/g, '-');
  function snapshotDb(file) { if (fs.existsSync(file)) fs.rmSync(file); db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`); }
  function backup() {
    const dbCopy = path.join(dirs.tmp, `backup-${Date.now()}.db`);
    snapshotDb(dbCopy);
    try {
      const shas = q('SELECT sha FROM blobs').map(b => b.sha).filter(s => fs.existsSync(blobPath(s)));
      const counts = Object.fromEntries(['courses', 'resources', 'assignments', 'exams', 'topics', 'attempts', 'sessions'].map(t => [t, one(`SELECT COUNT(*) n FROM ${t}`).n]));
      const manifest = { app: 'smarto', app_version: APP_VERSION, schema: SCHEMA_VERSION, created_at: now(), files: shas.length, counts, excludes: ['API keys (secrets.json)'] };
      const out = path.join(dirs.backups, `smarto-backup-${stamp()}.zip`);
      writeZip(out, [{ name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2)) }, { name: 'study.db', file: dbCopy }, ...shas.map(s => ({ name: `blobs/${s}`, file: blobPath(s) }))]);
      return { name: path.basename(out), size: fs.statSync(out).size, manifest };
    } finally { fs.rmSync(dbCopy, { force: true }); }
  }
  function autoSnapshot() {
    const day = localNow().slice(0, 10), file = path.join(dirs.auto, `study-${day}.db`);
    if (!fs.existsSync(file)) snapshotDb(file);
    fs.readdirSync(dirs.auto).filter(f => f.endsWith('.db')).sort().slice(0, -14).forEach(f => fs.rmSync(path.join(dirs.auto, f)));
  }

  const pending = new Map();
  async function restoreInspect(req) {
    const got = await receiveFile(req);
    const token = crypto.randomUUID(), dbTmp = path.join(dirs.tmp, `restore-${token}.db`);
    let zip = null, manifest = null;
    try {
      const head = Buffer.alloc(16); const fd = fs.openSync(got.tmp, 'r'); fs.readSync(fd, head, 0, 16, 0); fs.closeSync(fd);
      if (head.toString('latin1', 0, 15) === 'SQLite format 3') fs.renameSync(got.tmp, dbTmp);
      else {
        zip = readZip(got.tmp);
        if (!zip.has('manifest.json') || !zip.has('study.db')) throw httpErr(400, 'הקובץ אינו גיבוי של Smarto (חסרים manifest.json או study.db)');
        manifest = JSON.parse(zip.read('manifest.json', 1048576).toString('utf8'));
        if (!['smarto', 'ijos', 'study-os'].includes(manifest.app)) throw httpErr(400, 'הקובץ אינו גיבוי של Smarto'); // 'ijos'/'study-os' = backups from before the renames
        fs.writeFileSync(dbTmp, zip.read('study.db'));
      }
      const tdb = new DatabaseSync(dbTmp, { readOnly: true });
      try {
        if (tdb.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw httpErr(400, 'מסד הנתונים בגיבוי פגום');
        const ver = tdb.prepare('PRAGMA user_version').get().user_version;
        if (ver > SCHEMA_VERSION) throw httpErr(400, 'הגיבוי נוצר בגרסה חדשה יותר של האפליקציה');
        const refs = tdb.prepare("SELECT blob_sha s FROM resources WHERE blob_sha IS NOT NULL UNION SELECT blob_sha FROM resource_versions WHERE blob_sha IS NOT NULL UNION SELECT sha FROM blobs").all();
        if (refs.some(r => !SHA.test(String(r.s)))) throw httpErr(400, 'הגיבוי פגום: הפניה לא תקינה לקובץ');
        const tables = new Set(tdb.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name));
        for (const t of ['years', 'courses', 'resources']) if (!tables.has(t)) throw httpErr(400, 'מבנה הנתונים בגיבוי אינו תקין');
        const count = t => tables.has(t) ? tdb.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n : 0;
        const shas = [...new Set(tdb.prepare('SELECT blob_sha s FROM resources WHERE blob_sha IS NOT NULL UNION SELECT blob_sha FROM resource_versions WHERE blob_sha IS NOT NULL').all().map(r => r.s))];
        const missing = shas.filter(s => !(zip?.has(`blobs/${s}`)) && !fs.existsSync(blobPath(s)));
        const names = Object.fromEntries(tdb.prepare('SELECT blob_sha, title FROM resources').all().map(r => [r.blob_sha, r.title]));
        const keys = ['courses', 'resources', 'assignments', 'exams', 'topics', 'attempts'];
        pending.set(token, { zipFile: zip ? got.tmp : null, dbTmp });
        return { token, kind: zip ? 'full' : 'database-only', created_at: manifest?.created_at || null, schema: ver,
          backup: Object.fromEntries(keys.map(k => [k, count(k)])), current: Object.fromEntries(keys.map(k => [k, one(`SELECT COUNT(*) n FROM ${k}`).n])),
          missingFiles: missing.map(s => names[s] || s) };
      } finally { tdb.close(); }
    } catch (e) {
      fs.rmSync(dbTmp, { force: true }); fs.rmSync(got.tmp, { force: true });
      throw e.status ? e : httpErr(400, 'לא ניתן לקרוא את קובץ הגיבוי: ' + e.message);
    } finally { zip?.close(); }
  }
  function restoreApply(token) {
    const p = pending.get(token);
    if (!p) throw httpErr(400, 'פג תוקף הבדיקה — העלה את הגיבוי שוב');
    const safety = path.join(dirs.backups, `pre-restore-${stamp()}.db`);
    snapshotDb(safety);
    if (p.zipFile) {
      const zip = readZip(p.zipFile);
      try {
        for (const n of zip.names.filter(n => /^blobs\/[0-9a-f]{64}$/.test(n))) {
          const sha = n.slice(6);
          if (fs.existsSync(blobPath(sha))) continue;
          const data = zip.read(n);
          if (crypto.createHash('sha256').update(data).digest('hex') !== sha) continue; // corrupted entry: skip, reported as missing file in UI
          fs.mkdirSync(path.dirname(blobPath(sha)), { recursive: true });
          fs.writeFileSync(blobPath(sha), data);
          run('INSERT OR IGNORE INTO blobs (sha, size, created_at) VALUES (?,?,?)', sha, data.length, now());
        }
      } finally { zip.close(); }
    }
    // Swap databases: copy next to the live file, then rename over it. Any failure rolls back to the safety snapshot.
    const staged = dbFile + '.restoring';
    fs.copyFileSync(p.dbTmp, staged);
    learning.stop();
    db.close();
    try {
      for (const s of ['-wal', '-shm']) fs.rmSync(dbFile + s, { force: true });
      fs.renameSync(staged, dbFile);
      db = openDb(dbFile); cols = tableColumns(db);
    } catch (e) {
      try { db.close(); } catch { /* not open */ }
      for (const s of ['-wal', '-shm']) fs.rmSync(dbFile + s, { force: true });
      fs.copyFileSync(safety, dbFile);
      db = openDb(dbFile); cols = tableColumns(db);
      fs.rmSync(staged, { force: true });
      learning.resume();
      throw httpErr(500, 'השחזור נכשל והנתונים הקודמים הוחזרו: ' + e.message);
    }
    // blobs table must know every file on disk (restored DB may predate some uploads)
    for (const s of q('SELECT blob_sha s FROM resources WHERE blob_sha IS NOT NULL UNION SELECT blob_sha FROM resource_versions WHERE blob_sha IS NOT NULL'))
      if (fs.existsSync(blobPath(s.s))) run('INSERT OR IGNORE INTO blobs (sha, size, created_at) VALUES (?,?,?)', s.s, fs.statSync(blobPath(s.s)).size, now());
    fs.rmSync(p.dbTmp, { force: true }); if (p.zipFile) fs.rmSync(p.zipFile, { force: true });
    pending.delete(token);
    // A restored database never carries permission to send content to a provider: consent is asked again.
    run("DELETE FROM settings WHERE key LIKE 'ai.%.consent'");
    learning.resume();
    return { ok: true, safetyBackup: path.basename(safety) };
  }

  function integrity() {
    const missing = q('SELECT id, title, blob_sha FROM resources WHERE blob_sha IS NOT NULL AND deleted_at IS NULL').filter(r => !fs.existsSync(blobPath(r.blob_sha)));
    return { missing: missing.map(r => ({ id: r.id, title: r.title })) };
  }

  // Permanent delete (from trash) + cleanup of link rows and unreferenced files.
  function hardDelete(t, id) {
    tx(() => {
      run(`DELETE FROM ${t} WHERE id=?`, id);
      const links = { resources: [['resource_topics', 'resource_id'], ['resource_relations', 'resource_id'], ['resource_relations', 'related_id'], ['assignment_resources', 'resource_id'], ['exam_resources', 'resource_id'], ['summary_sources', 'resource_id'], ['resource_versions', 'resource_id']],
        assignments: [['assignment_topics', 'assignment_id'], ['assignment_resources', 'assignment_id']], exams: [['exam_topics', 'exam_id'], ['exam_resources', 'exam_id']],
        topics: [['resource_topics', 'topic_id'], ['assignment_topics', 'topic_id'], ['exam_topics', 'topic_id']], summary_chapters: [['summary_sources', 'chapter_id']], applications: [['application_projects', 'application_id']], projects: [['application_projects', 'project_id']] }[t] || [];
      for (const [lt, c] of links) run(`DELETE FROM ${lt} WHERE ${c}=?`, id);
      if (['assignments', 'exams'].includes(t)) run('DELETE FROM checklist WHERE owner_type=? AND owner_id=?', t.slice(0, -1), id);
      if (['assignments', 'exams', 'tasks'].includes(t)) run('DELETE FROM reminders WHERE target_type=? AND target_id=?', t.slice(0, -1), id);
    });
    if (!txDepth) gcBlobs(); // never delete files before the outer transaction commits
  }
  function gcBlobs() {
    const used = new Set(q('SELECT blob_sha s FROM resources WHERE blob_sha IS NOT NULL UNION SELECT blob_sha FROM resource_versions WHERE blob_sha IS NOT NULL').map(r => r.s));
    for (const b of q('SELECT sha FROM blobs')) if (!used.has(b.sha) && SHA.test(b.sha)) { fs.rmSync(blobPath(b.sha), { force: true }); run('DELETE FROM blobs WHERE sha=?', b.sha); }
  }
  // The last four belong to features that no longer have a screen. Rows deleted back then must still go when the trash is emptied.
  const TRASHABLE = ['courses', 'topics', 'folders', 'lessons', 'resources', 'assignments', 'exams', 'applications', 'projects', 'semesters', 'tasks', 'summary_chapters', 'summary_folders', 'flags'];
  function emptyTrash() { for (const t of TRASHABLE) for (const r of q(`SELECT id FROM ${t} WHERE deleted_at IS NOT NULL`)) hardDelete(t, r.id); }

  // ---- HTTP ----
  // ---- course sharing: one course → .zip a classmate can import as a NEW course. Personal progress never leaves. ----
  // Included: course name, credits, lecturer, colour, icon, topics, lessons, folders, files and links; optionally my notes, files I made, deadlines.
  // Never included: assignment status, drafts, grades, feedback, submissions, reminders, activity, project ideas.
  // Files from older versions may also carry summaries and other course fields: import ignores them.
  const SHARE_FORMAT = 1;
  const pick = (row, keys) => Object.fromEntries(keys.map(k => [k, row[k] ?? null]));
  function shareExport(cid, o) {
    const c = getRow('courses', cid);
    if (!c || c.deleted_at) throw httpErr(404, 'הקורס לא נמצא');
    const live = t => q(`SELECT * FROM ${t} WHERE course_id=? AND deleted_at IS NULL`, cid);
    const resources = live('resources').filter(r => (r.kind === 'note' ? o.notes : true) && (r.source === 'me' && r.kind !== 'note' ? o.mine : true) && (!r.blob_sha || fs.existsSync(blobPath(r.blob_sha))));
    const rids = new Set(resources.map(r => r.id));
    const topics = live('topics'), tids = new Set(topics.map(t => t.id));
    const inR = (t, a, b) => q(`SELECT * FROM ${t}`).filter(x => rids.has(x[a]) && (b === 'topic' ? tids.has(x.topic_id) : rids.has(x[b])));
    const data = {
      course: { ...pick(c, ['name', 'credits', 'lecturer', 'color', 'icon']), syllabus: rids.has(c.syllabus_resource_id) ? c.syllabus_resource_id : null },
      folders: live('folders').map(f => pick(f, ['id', 'parent_id', 'name', 'sort'])),
      topics: topics.map(t => pick(t, ['id', 'name', 'description', 'sort'])),
      lessons: live('lessons').map(l => ({ ...pick(l, ['id', 'title', 'date', 'kind', 'sort']), notes_md: o.notes ? l.notes_md : '' })),
      resources: resources.map(r => ({ ...pick(r, ['id', 'folder_id', 'lesson_id', 'title', 'kind', 'role', 'source', 'url', 'blob_sha', 'original_name', 'tags', 'sort']), body: r.kind === 'note' ? r.body : null, notes: o.notes ? r.notes : '' })),
      resource_topics: inR('resource_topics', 'resource_id', 'topic'),
      resource_relations: inR('resource_relations', 'resource_id', 'related_id'),
      assignments: o.deadlines ? live('assignments').map(a => pick(a, ['id', 'title', 'instructions_md', 'due_date', 'due_time'])) : [],
      exams: o.deadlines ? live('exams').map(e => pick(e, ['id', 'title', 'date', 'time', 'location'])) : [],
    };
    const aIds = new Set(data.assignments.map(x => x.id)), eIds = new Set(data.exams.map(x => x.id));
    data.assignment_topics = q('SELECT * FROM assignment_topics').filter(x => aIds.has(x.assignment_id) && tids.has(x.topic_id));
    data.assignment_resources = q("SELECT * FROM assignment_resources WHERE role IN ('instructions','attachment')").filter(x => aIds.has(x.assignment_id) && rids.has(x.resource_id));
    data.exam_topics = q('SELECT * FROM exam_topics').filter(x => eIds.has(x.exam_id) && tids.has(x.topic_id));
    const shas = [...new Set(resources.map(r => r.blob_sha).filter(Boolean))];
    const counts = { topics: data.topics.length, lessons: data.lessons.length, files: shas.length, resources: resources.length, notes: resources.filter(r => r.kind === 'note').length, assignments: data.assignments.length, exams: data.exams.length };
    const manifest = { app: 'smarto', kind: 'course', format: SHARE_FORMAT, app_version: APP_VERSION, exported_at: now(), course: c.name, counts };
    const file = path.join(dirs.tmp, `share-${crypto.randomUUID()}.zip`);
    writeZip(file, [{ name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2)) }, { name: 'course.json', data: Buffer.from(JSON.stringify(data)) }, ...shas.map(s => ({ name: `blobs/${s}`, file: blobPath(s) }))]);
    return { file, name: `Smarto - ${mdName(c.name)}.zip` };
  }

  // A folder whose parent chain loops back on itself is moved to the top level (imported data is untrusted).
  function breakCycles(table, cid) {
    const parent = new Map(q(`SELECT id, parent_id FROM ${table} WHERE course_id=?`, cid).map(r => [r.id, r.parent_id]));
    for (const id of parent.keys()) {
      const seen = new Set([id]);
      for (let p = parent.get(id); p != null; p = parent.get(p)) {
        if (seen.has(p) || !parent.has(p)) { run(`UPDATE ${table} SET parent_id=NULL WHERE id=?`, id); parent.set(id, null); break; }
        seen.add(p);
      }
    }
  }
  async function shareInspect(req) {
    const got = await receiveFile(req);
    try {
      const zip = readZip(got.tmp);
      try {
        if (!zip.has('manifest.json') || !zip.has('course.json')) throw httpErr(400, 'זה לא קובץ שיתוף קורס של Smarto');
        const m = JSON.parse(zip.read('manifest.json', 1048576).toString('utf8'));
        if (!['smarto', 'ijos'].includes(m.app) || m.kind !== 'course') throw httpErr(400, 'זה לא קובץ שיתוף קורס של Smarto');
        if (m.format > SHARE_FORMAT) throw httpErr(400, 'הקובץ נוצר בגרסה חדשה יותר של Smarto. עדכנו את Smarto ונסו שוב.');
        const d = JSON.parse(zip.read('course.json', 64 * 1048576).toString('utf8'));
        if (!d.course?.name || !Array.isArray(d.resources)) throw httpErr(400, 'קובץ השיתוף פגום');
        // Every file must be present and match its fingerprint, otherwise nothing is imported.
        for (const s of new Set(d.resources.map(r => r.blob_sha).filter(Boolean))) {
          if (!/^[0-9a-f]{64}$/.test(s) || !zip.has(`blobs/${s}`)) throw httpErr(400, 'קובץ השיתוף פגום: חסר בו קובץ');
          if (crypto.createHash('sha256').update(zip.read(`blobs/${s}`)).digest('hex') !== s) throw httpErr(400, 'קובץ השיתוף פגום: קובץ לא תקין');
        }
        const token = crypto.randomUUID();
        pending.set(token, { share: got.tmp });
        return { token, course: String(d.course.name), exported_at: m.exported_at || null, counts: m.counts || {} };
      } finally { zip.close(); }
    } catch (e) {
      fs.rmSync(got.tmp, { force: true });
      throw e.status ? e : httpErr(400, 'לא ניתן לקרוא את קובץ השיתוף: ' + e.message);
    }
  }

  function shareApply(token, semesterId, name) {
    const p = pending.get(token);
    if (!p?.share) throw httpErr(400, 'פג תוקף הבדיקה. בחרו את הקובץ שוב.');
    const sem = getRow('semesters', semesterId);
    if (!sem || sem.deleted_at) throw httpErr(400, 'בחרו סמסטר');
    const zip = readZip(p.share);
    try {
      const d = JSON.parse(zip.read('course.json', 64 * 1048576).toString('utf8'));
      const shas = [...new Set(d.resources.map(r => r.blob_sha).filter(Boolean))];
      for (const s of shas) if (!fs.existsSync(blobPath(s))) { fs.mkdirSync(path.dirname(blobPath(s)), { recursive: true }); fs.writeFileSync(blobPath(s), zip.read(`blobs/${s}`)); }
      const str = v => v == null ? '' : String(v);
      const course = tx(() => {
        for (const s of shas) run('INSERT OR IGNORE INTO blobs (sha, size, created_at) VALUES (?,?,?)', s, fs.statSync(blobPath(s)).size, now());
        const c = d.course;
        const cid = insert('courses', { semester_id: sem.id, name: str(name || c.name).slice(0, 200), credits: Number.isFinite(c.credits) ? c.credits : null, lecturer: str(c.lecturer),
          color: /^#[0-9a-f]{6}$/i.test(c.color || '') ? c.color : '', icon: str(c.icon).slice(0, 4), sort: one('SELECT COUNT(*) n FROM courses WHERE semester_id=?', sem.id).n + 1 }).id;
        const map = { f: {}, t: {}, l: {}, r: {}, a: {}, e: {} };
        const list = k => Array.isArray(d[k]) ? d[k] : [];
        for (const t of list('topics')) map.t[t.id] = insert('topics', { course_id: cid, name: str(t.name) || 'נושא', description: str(t.description), sort: Number(t.sort) || 0 }).id;
        for (const l of list('lessons')) map.l[l.id] = insert('lessons', { course_id: cid, title: str(l.title), date: l.date ? str(l.date) : null, kind: str(l.kind) || 'lecture', notes_md: str(l.notes_md), sort: Number(l.sort) || 0 }).id;
        const folders = list('folders');
        for (const f of folders) map.f[f.id] = insert('folders', { course_id: cid, name: str(f.name) || 'תיקייה', sort: Number(f.sort) || 0 }).id;
        for (const f of folders) if (map.f[f.parent_id]) run('UPDATE folders SET parent_id=? WHERE id=?', map.f[f.parent_id], map.f[f.id]);
        breakCycles('folders', cid);
        for (const r of list('resources')) {
          const sha = r.blob_sha && shas.includes(r.blob_sha) ? r.blob_sha : null;
          const fname = sha ? safeName(r.original_name) : null;
          const ex = sha ? extract(blobPath(sha), fname, () => fs.readFileSync(blobPath(sha))) : null;
          const kind = sha ? kindOf(fname) : r.kind === 'link' ? 'link' : 'note';
          map.r[r.id] = insert('resources', { course_id: cid, folder_id: map.f[r.folder_id] || null, lesson_id: map.l[r.lesson_id] || null, title: str(r.title).slice(0, 300) || 'חומר', kind, role: str(r.role) || 'material',
            source: str(r.source) || 'other', url: kind === 'link' && /^https?:\/\//i.test(r.url || '') ? r.url : null, blob_sha: sha, original_name: fname, mime: sha ? mimeOf(fname) : null,
            body: kind === 'note' ? str(r.body) : null, tags: typeof r.tags === 'string' ? r.tags : '[]', notes: str(r.notes), text_content: kind === 'note' ? str(r.body) : ex?.text ?? null, text_status: ex?.status || 'none',
            html_scripts: 0, html_external: 0, sort: Number(r.sort) || 0 }).id; // shared HTML starts with its scripts off; the user can switch them on
        }
        const link = (t, a, b) => { for (const x of list(t)) if (a[1][x[a[0]]] && b[1][x[b[0]]]) run(`INSERT OR IGNORE INTO ${t} (${a[0]}, ${b[0]}) VALUES (?,?)`, a[1][x[a[0]]], b[1][x[b[0]]]); };
        link('resource_topics', ['resource_id', map.r], ['topic_id', map.t]);
        link('resource_relations', ['resource_id', map.r], ['related_id', map.r]);
        for (const a of list('assignments')) map.a[a.id] = insert('assignments', { course_id: cid, title: str(a.title) || 'מטלה', instructions_md: str(a.instructions_md), due_date: a.due_date ? str(a.due_date) : null, due_time: a.due_time ? str(a.due_time) : null, status: 'not_started' }).id;
        link('assignment_topics', ['assignment_id', map.a], ['topic_id', map.t]);
        for (const x of list('assignment_resources')) if (map.a[x.assignment_id] && map.r[x.resource_id]) run('INSERT OR IGNORE INTO assignment_resources (assignment_id, resource_id, role) VALUES (?,?,?)', map.a[x.assignment_id], map.r[x.resource_id], x.role === 'instructions' ? 'instructions' : 'attachment');
        for (const e of list('exams')) map.e[e.id] = insert('exams', { course_id: cid, title: str(e.title) || 'מבחן', date: e.date ? str(e.date) : null, time: e.time ? str(e.time) : null, location: str(e.location) }).id;
        link('exam_topics', ['exam_id', map.e], ['topic_id', map.t]);
        if (map.r[c.syllabus]) run('UPDATE courses SET syllabus_resource_id=? WHERE id=?', map.r[c.syllabus], cid);
        return getRow('courses', cid);
      });
      return { course };
    } finally { zip.close(); pending.delete(token); fs.rmSync(p.share, { force: true }); }
  }

  // ---- optional sample setup (synthetic, clearly labelled, removable in one click) ----
  function loadSample() {
    if (q('SELECT id FROM years WHERE sample=1 AND deleted_at IS NULL').length) throw httpErr(409, 'נתוני הדוגמה כבר טעונים');
    return tx(() => {
      const S = { sample: 1 };
      const year = insert('years', { ...S, name: 'שנת דוגמה' });
      const sem = insert('semesters', { ...S, year_id: year.id, name: 'סמסטר דוגמה', status: 'active', notes: 'נתוני דוגמה סינתטיים להתנסות. אפשר למחוק הכול בלחיצה אחת בהגדרות.' });
      const c1 = insert('courses', { ...S, semester_id: sem.id, name: 'דוגמה: מבוא לבסיסי נתונים', credits: 4, color: '#e2562f', icon: '🗄️' });
      const c2 = insert('courses', { ...S, semester_id: sem.id, name: 'דוגמה: סטטיסטיקה למתחילים', credits: 3, color: '#2f7de2', icon: '📊' });
      const t1 = insert('topics', { course_id: c1.id, name: 'ישויות וקשרים' });
      insert('topics', { course_id: c1.id, name: 'נרמול' });
      insert('topics', { course_id: c2.id, name: 'ממוצע וחציון' });
      const l1 = insert('lessons', { course_id: c1.id, date: addDaysIso(-7), title: 'שיעור 1: מה זה מודל נתונים' });
      const note = insert('resources', { title: 'פתק דוגמה: קשר אחד-לרבים', kind: 'note', role: 'summary', source: 'me', course_id: c1.id, lesson_id: l1.id,
        body: '## קשר אחד-לרבים\n\nלקוח אחד יכול לבצע **הרבה** הזמנות, אבל כל הזמנה שייכת ללקוח אחד.\n\n```sql\nSELECT c.name, COUNT(o.id) AS orders\nFROM customers c LEFT JOIN orders o ON o.customer_id = c.id\nGROUP BY c.id;\n```\n\nנוסחה לדוגמה: $\bar{x} = \frac{1}{n}\sum x_i$' });
      run('UPDATE resources SET text_content=body WHERE id=?', note.id);
      run('INSERT INTO resource_topics (resource_id, topic_id) VALUES (?,?)', note.id, t1.id);
      const a = insert('assignments', { course_id: c1.id, title: 'דוגמה: תרגיל מודל ERD', status: 'in_progress', due_date: addDaysIso(5), instructions_md: 'מטלת דוגמה. שרטטו מודל ללקוחות והזמנות.' });
      run('INSERT INTO assignment_topics (assignment_id, topic_id) VALUES (?,?)', a.id, t1.id);
      for (const [i, text] of ['לקרוא את הפתק', 'לשרטט ישויות', 'לבדוק נרמול'].entries()) insert('checklist', { owner_type: 'assignment', owner_id: a.id, text, done: i === 0 ? 1 : 0, sort: i });
      insert('exams', { course_id: c1.id, title: 'דוגמה: בוחן אמצע', date: addDaysIso(20), time: '10:00', location: 'אולם דוגמה' });
      return { ok: true, semester_id: sem.id };
    });
  }
  function removeSample() {
    const courses = q('SELECT c.id FROM courses c JOIN semesters s ON s.id=c.semester_id WHERE s.sample=1 OR c.sample=1').map(r => r.id);
    tx(() => {
      for (const cid of courses) {
        for (const t of ['resources', 'assignments', 'exams', 'applications', 'topics', 'lessons', 'folders', 'summary_chapters', 'summary_folders', 'tasks']) if (cols[t]?.includes('course_id')) for (const r of q(`SELECT id FROM ${t} WHERE course_id=?`, cid)) hardDelete(t, r.id);
        hardDelete('courses', cid);
      }
      for (const t of ['projects', 'semesters', 'years']) for (const r of q(`SELECT id FROM ${t} WHERE sample=1`)) hardDelete(t, r.id);
    });
    gcBlobs();
    return { ok: true, removed_courses: courses.length };
  }
  const addDaysIso = n => { const d = new Date(Date.now() + n * 864e5); return d.toLocaleString('sv-SE', { timeZone: 'Asia/Jerusalem' }).slice(0, 10); };

  // ---- Smarto services ----
  const settingVal = k => one('SELECT value FROM settings WHERE key=?', k)?.value;
  const providers = createProviders({ dataDir, settings: settingVal, run, one, now, bases: providerBases, ...(fetchImpl ? { fetchImpl } : {}) });
  const sctx = { q, one, run, insert, update, getRow, tx, now, settings: settingVal, providers, blobPath, dirs };
  const tutor = createTutor(sctx);
  // Topics that are really document metadata (institution, lecturer, running headers), created by the importer before the round-5 fix.
  // Proposal only: the learner applies it. Applying moves them to the trash; every link, summary, session and attempt stays, and undo restores them.
  function topicCleanup() {
    const names = q('SELECT name FROM courses WHERE deleted_at IS NULL').map(c => c.name);
    return q("SELECT t.id, t.name, t.course_id, c.name course FROM topics t LEFT JOIN courses c ON c.id=t.course_id WHERE t.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM topics k WHERE k.parent_id=t.id AND k.deleted_at IS NULL)")
      .filter(t => isMetaHeading(t.name, { courseNames: names }))
      .map(t => ({ ...t, files: one('SELECT COUNT(*) n FROM resource_topics WHERE topic_id=?', t.id).n, attempts: one('SELECT COUNT(*) n FROM attempts WHERE topic_id=?', t.id).n,
        sessions: one('SELECT COUNT(*) n FROM sessions WHERE topic_id=?', t.id).n }));
  }
  function applyCleanup(ids) {
    const ok = new Set(topicCleanup().map(t => t.id)), pick = (ids || []).map(Number).filter(id => ok.has(id));
    if (!pick.length) throw httpErr(400, 'לא נבחרו נושאים לניקוי');
    const at = now();
    tx(() => { for (const id of pick) run('UPDATE topics SET deleted_at=?, updated_at=? WHERE id=?', at, at, id);
      run('INSERT OR REPLACE INTO settings (key, value) VALUES (?,?)', 'topics.cleanup.last', JSON.stringify({ ids: pick, at })); });
    return { removed: pick.length, at };
  }
  function undoCleanup() {
    const last = JSON.parse(settingVal('topics.cleanup.last') || 'null');
    if (!last) throw httpErr(400, 'אין ניקוי לביטול');
    tx(() => { for (const id of last.ids) run('UPDATE topics SET deleted_at=NULL, updated_at=? WHERE id=? AND deleted_at=?', now(), id, last.at);
      run("DELETE FROM settings WHERE key='topics.cleanup.last'"); });
    return { restored: last.ids.length };
  }
  // What can be studied right now: courses → topics → files, each file with an honest readiness state.
  function library() {
    const live = q("SELECT c.id, c.name, c.color FROM courses c LEFT JOIN semesters s ON s.id=c.semester_id WHERE c.deleted_at IS NULL AND c.archived=0 AND ((s.status='active' AND s.deleted_at IS NULL) OR c.study_now=1 OR EXISTS (SELECT 1 FROM resources r WHERE r.course_id=c.id AND r.deleted_at IS NULL)) ORDER BY c.sort, c.id");
    const res = q(`SELECT r.id, r.course_id, r.title, r.kind, r.material_type, r.gen_kind, r.text_status, r.blob_sha, r.updated_at,
        (SELECT COUNT(*) FROM chunks c WHERE c.resource_id=r.id AND c.blob_sha IS r.blob_sha) chunks,
        (SELECT status FROM jobs j WHERE j.resource_id=r.id AND j.status IN ('queued','running') LIMIT 1) job
      FROM resources r WHERE r.deleted_at IS NULL AND (r.course_id IS NOT NULL OR r.import_id IS NOT NULL) ORDER BY r.created_at DESC`);
    const links = q('SELECT resource_id, topic_id FROM resource_topics');
    const sync = Object.fromEntries(q('SELECT resource_id, state FROM notebook_sync').map(x => [x.resource_id, x.state]));
    const state = r => r.chunks > 0 || (r.gen_kind && r.text_status !== 'failed') ? 'ready' : r.job ? 'processing' : r.blob_sha ? 'unreadable' : 'empty';
    const unfiled = res.some(r => r.course_id == null) ? [{ id: 0, name: 'עוד לא שויכו לקורס', color: '', unfiled: true }] : [];
    return { provider: providers.primary(), courses: [...live, ...unfiled].map(c => ({ ...c,
      topics: q('SELECT id, name, parent_id FROM topics WHERE course_id=? AND deleted_at IS NULL ORDER BY sort, id', c.id),
      resources: res.filter(r => (r.course_id ?? 0) === c.id).map(r => ({ id: r.id, title: r.title, kind: r.kind, type: r.gen_kind ? 'generated_summary' : r.material_type || '', state: state(r), reason: state(r) === 'unreadable' ? r.text_status : '', updated_at: r.updated_at,
        topic_ids: links.filter(l => l.resource_id === r.id).map(l => l.topic_id), notebook: sync[r.id] || null })) })),
      resume: tutor.today().resume.slice(0, 1).map(s => ({ ...s, file: (() => { try { return JSON.parse(s.resource_ids || '[]'); } catch { return []; } })().map(id => getRow('resources', id)?.title).filter(Boolean).join(' · '),
        next_step: s.step === 'question' || s.step === 'retry' ? 'שאלה מחכה לתשובה שלך' : /[֐-׿]/.test(s.next_step || '') ? s.next_step : '' })) };
  }
  const learning = createLearning({ ...sctx, tutor });
  const importer = createImporter({ ...sctx, learning });
  learning.hooks.afterChunk = importer.afterChunk;
  const notebook = createNotebook({ ...sctx, dataDir, vault: providers.secrets.vault, port: () => server.address()?.port, fetchImpl: fetchImpl || globalThis.fetch, bases: providerBases });
  // Raw upload of one file of a bulk import: /api/imports/:id/items/:item/file
  async function importUpload(req) {
    const m = /^\/api\/imports\/(\d+)\/items\/(\d+)\/file$/.exec(new URL(req.url, 'http://x').pathname);
    const it = getRow('import_items', +m[2]);
    if (!it || it.import_id !== +m[1]) { req.resume(); throw httpErr(404, 'not found'); }
    const got = await receiveFile(req);
    storeBlob(got);
    const name = safeName(it.name);
    return importer.receive(it.id, { ...got, name }, ({ title, import_id }) => {
      const file = blobPath(got.sha);
      const ex = extract(file, name, () => fs.readFileSync(file));
      const r = insert('resources', { title, kind: kindOf(name), role: 'material', source: 'other', course_id: null, blob_sha: got.sha, original_name: name, mime: mimeOf(name), text_content: ex.text, text_status: ex.status, import_id });
      return r;
    });
  }
  function queueUnprocessed() {
    for (const r of q('SELECT id, blob_sha, chunked_sha, original_name FROM resources WHERE blob_sha IS NOT NULL AND deleted_at IS NULL'))
      if (r.chunked_sha !== `${r.blob_sha}:${EXTRACTOR_VERSION}` && !AUDIO.has(extOf(r.original_name)) && !VIDEO.has(extOf(r.original_name))) learning.enqueue('chunk', r.id);
  }
  // Cancellation: when the browser aborts the request (user pressed "cancel" or closed the tab), the provider call is aborted too.
  const signalOf = res => { const ac = new AbortController(); res.on('close', () => { if (!res.writableEnded) ac.abort(); }); return ac.signal; };
  const need = (row, msg = 'לא נמצא') => { if (!row) throw httpErr(404, msg); return row; };
  const pkgCtx = { q, one, run, insert, tx, now };
  const loadPkg = b => {
    const raw = b.package ?? pkgs.builtinPackages().find(x => x.id === b.id);
    if (!raw) throw httpErr(404, 'החבילה לא נמצאה');
    if (JSON.stringify(raw).length > 2e6) throw httpErr(413, 'קובץ החבילה גדול מדי');
    return pkgs.checkPackage(raw, APP_VERSION);
  };
  const resetVoid = (scope, refId, ids) => tx(() => {
    if (!ids.length) return { voided: 0 };
    run(`UPDATE attempts SET voided=1, void_reason='progress reset', updated_at=? WHERE id IN (${ids.map(() => '?').join(',')})`, now(), ...ids);
    const r = insert('progress_resets', { scope, ref_id: refId, before: JSON.stringify(ids) });
    return { voided: ids.length, reset_id: r.id };
  });

  const smartoRoutes = [
    ['GET', /^\/api\/smarto\/today$/, () => tutor.today()],
    ['GET', /^\/api\/capabilities$/, () => capabilities({ openai: !!providers.secrets.key('openai') })],
    // jobs
    ['GET', /^\/api\/jobs$/, () => q('SELECT j.id, j.kind, j.resource_id, j.status, j.progress, j.message, j.error, j.attempts, j.created_at, j.updated_at, r.title FROM jobs j LEFT JOIN resources r ON r.id=j.resource_id ORDER BY j.id DESC LIMIT 60')],
    ['POST', /^\/api\/jobs\/(\d+)\/cancel$/, m => learning.cancel(+m[1])],
    ['POST', /^\/api\/jobs\/(\d+)\/retry$/, m => learning.retry(+m[1])],
    // materials
    ['POST', /^\/api\/resources\/(\d+)\/process$/, (m, b) => { need(getRow('resources', +m[1])); return learning.enqueue('chunk', +m[1], { force: true, ocr: b.ocr !== false }); }],
    ['POST', /^\/api\/resources\/(\d+)\/transcribe$/, (m, b) => {
      const r = need(getRow('resources', +m[1]));
      if (!AUDIO.has(extOf(r.original_name)) && !VIDEO.has(extOf(r.original_name))) throw httpErr(400, 'זה לא קובץ הקלטה');
      if (!providers.secrets.key('openai')) throw httpErr(400, 'תמלול צריך מפתח OpenAI. אפשר לייבא כתוביות במקום.');
      if (settingVal('ai.openai.consent') !== '1') throw httpErr(403, 'צריך לאשר קודם שליחה ל-OpenAI (הגדרות → AI).');
      return learning.enqueue('transcribe', r.id, { language: b.language || 'he' });
    }],
    ['POST', /^\/api\/resources\/(\d+)\/transcript$/, (m, b) => learning.importTranscript(need(getRow('resources', +m[1])).id, String(b.text || '').slice(0, 5e6), parseSubtitles)],
    ['POST', /^\/api\/resources\/(\d+)\/align$/, (m, b) => { need(getRow('resources', +m[1])); run('UPDATE resources SET aligned_resource_id=? WHERE id=?', Number(b.deck_id) || null, +m[1]); return learning.align(+m[1]); }],
    ['GET', /^\/api\/resources\/(\d+)\/chunks$/, m => { const r = need(getRow('resources', +m[1])); return { coverage: JSON.parse(r.coverage || 'null'), reviewed: !!r.extract_reviewed, chunks: q('SELECT id, ord, loc_type, loc, loc_json, heading, text FROM chunks WHERE resource_id=? AND blob_sha IS ? ORDER BY ord', r.id, r.blob_sha) }; }],
    ['POST', /^\/api\/resources\/(\d+)\/reviewed$/, (m, b) => { run('UPDATE resources SET extract_reviewed=? WHERE id=?', b.reviewed === false ? 0 : 1, +m[1]); return { ok: true }; }],
    ['PATCH', /^\/api\/chunks\/(\d+)$/, (m, b) => {
      const c = need(one('SELECT * FROM chunks WHERE id=?', +m[1]));
      const lj = { ...JSON.parse(c.loc_json || '{}'), corrected: true };
      run('UPDATE chunks SET text=?, loc_json=? WHERE id=?', String(b.text ?? '').slice(0, 20000), JSON.stringify(lj), c.id);
      return one('SELECT * FROM chunks WHERE id=?', c.id);
    }],
    ['GET', /^\/api\/citations\/(\d+)$/, m => need(learning.resolveCitation(+m[1]), 'ההפניה לא נמצאה')],
    // topics: detection review, coverage facts, taught confirmation
    ['GET', /^\/api\/courses\/(\d+)\/detections$/, m => q("SELECT d.*, r.title resource_title FROM topic_detections d JOIN resources r ON r.id=d.resource_id WHERE d.course_id=? AND d.status='pending' ORDER BY d.resource_id, d.topic_id IS NULL, d.id", +m[1])],
    ['GET', /^\/api\/tutor\/prefs$/, () => tutor.prefs()],
    ['GET', /^\/api\/detections\/(\d+)$/, m => q("SELECT * FROM topic_detections WHERE resource_id=? AND status='pending' ORDER BY topic_id IS NULL, id", +m[1])],
    ['POST', /^\/api\/detections\/(\d+)\/apply$/, (m, b) => learning.applyDetections(+m[1], b)],
    ['GET', /^\/api\/courses\/(\d+)\/topics$/, m => learning.courseTopics(+m[1])],
    ['POST', /^\/api\/topics\/(\d+)\/taught$/, (m, b) => { need(getRow('topics', +m[1])); run('UPDATE topics SET taught_at=?, taught_lesson_id=?, updated_at=? WHERE id=?', b.taught === false ? null : now(), b.taught === false ? null : Number(b.lesson_id) || null, now(), +m[1]); return getRow('topics', +m[1]); }],
    ['GET', /^\/api\/topics\/(\d+)\/evidence$/, m => ({ mastery: tutor.topicState(+m[1]), attempts: q('SELECT a.*, qq.prompt, qq.status question_status, qq.status_reason FROM attempts a JOIN questions qq ON qq.id=a.question_id WHERE a.topic_id=? ORDER BY a.id DESC LIMIT 200', +m[1]) })],
    ['GET', /^\/api\/progress$/, (m, b, p) => {
      const cid = Number(p.get('course_id')) || null;
      const courses = cid ? [need(getRow('courses', cid))] : q("SELECT c.* FROM courses c JOIN semesters s ON s.id=c.semester_id WHERE (s.status='active' OR c.study_now=1) AND c.deleted_at IS NULL AND c.archived=0");
      return courses.map(c => ({ course: { id: c.id, name: c.name, color: c.color }, topics: learning.courseTopics(c.id) }));
    }],
    ['POST', /^\/api\/progress\/reset$/, (m, b) => {
      const ids = b.scope === 'course' ? q('SELECT a.id FROM attempts a JOIN topics t ON t.id=a.topic_id WHERE t.course_id=? AND a.voided=0', Number(b.id)).map(r => r.id)
        : b.scope === 'topic' ? q('SELECT id FROM attempts WHERE topic_id=? AND voided=0', Number(b.id)).map(r => r.id) : null;
      if (!ids) throw httpErr(400, 'בחרו נושא או קורס');
      return resetVoid(b.scope, Number(b.id), ids);
    }],
    ['POST', /^\/api\/progress\/resets\/(\d+)\/undo$/, m => { const r = need(getRow('progress_resets', +m[1])); const ids = JSON.parse(r.before || '[]'); if (ids.length) run(`UPDATE attempts SET voided=0, void_reason='' WHERE void_reason='progress reset' AND id IN (${ids.map(() => '?').join(',')})`, ...ids); run('DELETE FROM progress_resets WHERE id=?', r.id); return { restored: ids.length }; }],
    // packages
    ['GET', /^\/api\/packages$/, () => ({ builtin: pkgs.builtinPackages().map(x => ({ id: x.id, version: x.version, name: x.name, description: x.description || '', institution: x.institution || '' })), installed: q('SELECT id, key, version, name, choices, installed_at, updated_at, removed_at FROM packages ORDER BY id') })],
    ['POST', /^\/api\/packages\/preview$/, (m, b) => pkgs.plan(pkgCtx, loadPkg(b), b.choices || {})],
    ['POST', /^\/api\/packages\/install$/, (m, b) => pkgs.apply({ ...pkgCtx, insert }, loadPkg(b), b.choices || {})],
    ['POST', /^\/api\/packages\/([a-z0-9-]+)\/uninstall$/, m => pkgs.uninstall(pkgCtx, m[1])],
    ['GET', /^\/api\/packages\/mine$/, () => pkgs.exportFromData(pkgCtx)],
    // AI providers. Keys are write-only from the UI's point of view.
    ['GET', /^\/api\/ai$/, () => ({ providers: providers.status(), primary: settingVal('ai.primary') || '', spend: providers.spend(),
      review: { enabled: settingVal('ai.review.enabled') === '1', provider: settingVal('ai.review.provider') || '', max_per_session: Number(settingVal('ai.review.max_per_session') || 3) },
      budget: { monthly_usd: Number(settingVal('ai.budget.monthly_usd') || 0), monthly_tokens: Number(settingVal('ai.budget.monthly_tokens') || 0), session_calls: Number(settingVal('ai.budget.session_calls') || 40) },
      recent: q('SELECT provider, model, purpose, input_tokens, output_tokens, cost_usd, status, error, shared_summary, created_at FROM usage ORDER BY id DESC LIMIT 30') })],
    // Save / replace / remove a key. The key is never sent back: only configured, a 4-character hint and where it is stored.
    ['PUT', /^\/api\/ai\/key\/(openai|anthropic|gemini)$/, (m, b) => {
      const key = String(b?.key ?? '').trim();
      if (key && (key.length < 20 || key.length > 400 || /\s/.test(key))) throw httpErr(400, 'זה לא נראה כמו מפתח API: בדקו שהעתקתם את כל המפתח, בלי רווחים.');
      providers.secrets.set(m[1], key);
      run('DELETE FROM settings WHERE key=?', `ai.${m[1]}.last_test`); // a new or removed key has not been tested
      return { ok: true, configured: !!providers.secrets.key(m[1]), storage: providers.secrets.source(m[1]) };
    }],
    ['POST', /^\/api\/ai\/test\/(openai|anthropic|gemini)$/, (m, b) => providers.test(m[1], { generate: b?.generate === true })],
    // Both Google connections side by side. Each has its own credentials and status: a Gemini key never marks NotebookLM connected.
    ['GET', /^\/api\/google$/, () => ({ gemini: providers.status().find(p => p.id === 'gemini'), notebook: notebook.status(), vault: providers.secrets.vault.backend })],
    // tutor
    ['POST', /^\/api\/tutor\/sessions$/, async (m, b, p, res) => { const s = tutor.start(b); return b.defer ? tutor.view(s.id) : tutor.next(s.id, { signal: signalOf(res) }); }],
    ['GET', /^\/api\/tutor\/sessions\/(\d+)$/, m => { need(getRow('sessions', +m[1])); return tutor.view(+m[1]); }],
    ['POST', /^\/api\/tutor\/sessions\/(\d+)\/next$/, (m, b, p, res) => tutor.next(+m[1], { signal: signalOf(res), note: b.note })],
    ['POST', /^\/api\/tutor\/sessions\/(\d+)\/answer$/, (m, b, p, res) => tutor.answer(+m[1], { answer: b.answer, self_verdict: b.self_verdict, signal: signalOf(res) })],
    ['POST', /^\/api\/tutor\/sessions\/(\d+)\/hint$/, (m, b, p, res) => tutor.hint(+m[1], { signal: signalOf(res) })],
    ['POST', /^\/api\/tutor\/sessions\/(\d+)\/say$/, (m, b, p, res) => tutor.followup(+m[1], { text: b.text, explain: !!b.explain, signal: signalOf(res) })],
    ['GET', /^\/api\/library$/, () => library()],
    ['GET', /^\/api\/topics\/cleanup$/, () => ({ proposal: topicCleanup(), last: JSON.parse(settingVal('topics.cleanup.last') || 'null') })],
    ['POST', /^\/api\/topics\/cleanup$/, (m, b) => applyCleanup(b.ids)],
    ['POST', /^\/api\/topics\/cleanup\/undo$/, () => undoCleanup()],
    ['POST', /^\/api\/tutor\/sessions\/(\d+)\/end$/, (m, b) => tutor.end(+m[1], b)],
    ['POST', /^\/api\/questions\/(\d+)\/dispute$/, (m, b) => tutor.dispute(+m[1], b)],
    ['POST', /^\/api\/questions\/(\d+)\/resolve$/, (m, b) => tutor.resolve(+m[1], b)],
    // assignment scope snapshots (append-only versions)
    ['GET', /^\/api\/assignments\/(\d+)\/scopes$/, m => q('SELECT * FROM assignment_scopes WHERE assignment_id=? ORDER BY version DESC', +m[1])],
    ['POST', /^\/api\/assignments\/(\d+)\/scopes$/, (m, b) => learning.saveScope(+m[1], b)],
    // summaries
    ['POST', /^\/api\/summaries\/generate$/, (m, b, p, res) => learning.generateSummary({ ...b, signal: signalOf(res) })],
    ['POST', /^\/api\/proposals\/(\d+)\/accept$/, m => learning.acceptProposal(+m[1])],
    ['POST', /^\/api\/proposals\/(\d+)\/reject$/, m => { run("UPDATE proposals SET status='rejected', updated_at=? WHERE id=?", now(), +m[1]); return { ok: true }; }],
  ];

  const sliceRoutes = [
    ['GET', /^\/api\/imports$/, () => importer.list()],
    ['POST', /^\/api\/imports$/, (m, b) => importer.create(b)],
    ['GET', /^\/api\/imports\/(\d+)$/, m => importer.view(+m[1])],
    ['POST', /^\/api\/imports\/(\d+)\/items\/(\d+)\/file$/, null, importUpload],
    ['POST', /^\/api\/imports\/(\d+)\/finish$/, m => importer.finishUpload(+m[1])],
    ['POST', /^\/api\/imports\/(\d+)\/apply$/, (m, b) => importer.apply(+m[1], b.decisions || [])],
    ['POST', /^\/api\/imports\/(\d+)\/accept-confident$/, m => importer.acceptConfident(+m[1])],
    ['POST', /^\/api\/imports\/(\d+)\/ai$/, (m, b, p, res) => importer.aiAssist(+m[1], { signal: signalOf(res) })],
    ['POST', /^\/api\/imports\/(\d+)\/undo$/, m => importer.undo(+m[1])],
    ['POST', /^\/api\/imports\/(\d+)\/items\/(\d+)\/retry$/, m => { const it = need(getRow('import_items', +m[2])); const j = one("SELECT id FROM jobs WHERE kind='import' AND resource_id=? AND status IN ('failed','cancelled') ORDER BY id DESC LIMIT 1", it.resource_id); if (!j) throw httpErr(400, 'אין מה לנסות שוב'); run("UPDATE import_items SET status='processing', outcome='', reason='', updated_at=? WHERE id=?", now(), it.id); learning.retry(j.id); return importer.view(+m[1]); }],
    ['POST', /^\/api\/topics\/(\d+)\/merge$/, (m, b) => mergeTopic(+m[1], Number(b.into))],
    ['POST', /^\/api\/topics\/(\d+)\/move$/, (m, b) => moveTopic(+m[1], b.parent_id == null ? null : Number(b.parent_id))],
    ['POST', /^\/api\/courses\/(\d+)\/study-now$/, (m, b) => { need(getRow('courses', +m[1])); run('UPDATE courses SET study_now=?, updated_at=? WHERE id=?', b.on === false ? 0 : 1, now(), +m[1]); return getRow('courses', +m[1]); }],
    ['POST', /^\/api\/ask$/, (m, b, p, res) => tutor.ask({ ...b, signal: signalOf(res) })],
    ['GET', /^\/api\/ask$/, () => q("SELECT s.id, s.course_id, s.updated_at, (SELECT content FROM messages WHERE session_id=s.id AND role='user' ORDER BY id LIMIT 1) first FROM sessions s WHERE s.mode='ask' ORDER BY s.id DESC LIMIT 20")],
    ['GET', /^\/api\/ask\/(\d+)$/, m => tutor.askView(+m[1])],
    ['GET', /^\/api\/notebook$/, () => notebook.status()],
    ['PUT', /^\/api\/notebook\/client$/, (m, b) => notebook.setClient(b)],
    ['POST', /^\/api\/notebook\/connect$/, () => notebook.connectUrl()],
    ['POST', /^\/api\/notebook\/refresh\/(\d+)$/, m => notebook.refresh(+m[1])],
    ['POST', /^\/api\/notebook\/disconnect$/, (m, b) => notebook.disconnect({ revoke: b?.revoke === true })],
    ['PUT', /^\/api\/notebook\/manual\/(\d+)$/, (m, b) => notebook.manualLink(+m[1], b?.url)],
    ['GET', /^\/api\/notebook\/notebooks$/, () => notebook.listNotebooks()],
    ['PUT', /^\/api\/notebook\/map\/(\d+)$/, (m, b) => notebook.map(+m[1], b)],
    ['POST', /^\/api\/notebook\/sync\/(\d+)$/, m => notebook.syncCourse(+m[1])],
  ];
  // Merge: links, questions, answers and the old name (as an alias) move to the target; the merged topic goes to the trash.
  function mergeTopic(id, into) {
    const a = need(getRow('topics', id)), b = need(getRow('topics', into));
    if (a.course_id !== b.course_id || a.id === b.id) throw httpErr(400, 'אפשר למזג רק נושאים שונים באותו קורס');
    return tx(() => {
      for (const r of q('SELECT resource_id FROM resource_topics WHERE topic_id=?', id)) run('INSERT OR IGNORE INTO resource_topics (resource_id, topic_id) VALUES (?,?)', r.resource_id, into);
      run('DELETE FROM resource_topics WHERE topic_id=?', id);
      run('UPDATE questions SET topic_id=? WHERE topic_id=?', into, id);
      run('UPDATE attempts SET topic_id=? WHERE topic_id=?', into, id);
      run('UPDATE topics SET parent_id=? WHERE parent_id=?', into, id);
      const aliases = [...new Set([...JSON.parse(b.aliases || '[]'), a.name, ...JSON.parse(a.aliases || '[]')])].filter(x => x !== b.name);
      run('UPDATE topics SET aliases=?, updated_at=? WHERE id=?', JSON.stringify(aliases), now(), into);
      run('UPDATE topics SET deleted_at=?, updated_at=? WHERE id=?', now(), now(), id);
      return getRow('topics', into);
    });
  }
  function moveTopic(id, parent) {
    const t = need(getRow('topics', id));
    if (parent != null) {
      const p = need(getRow('topics', parent));
      if (p.course_id !== t.course_id) throw httpErr(400, 'נושא אב מקורס אחר');
      for (let x = p; x; x = x.parent_id ? getRow('topics', x.parent_id) : null) if (x.id === id) throw httpErr(400, 'אי אפשר להעביר נושא אל תוך תת-נושא שלו');
    }
    run('UPDATE topics SET parent_id=?, updated_at=? WHERE id=?', parent, now(), id);
    return getRow('topics', id);
  }

  const routes = [
    ...sliceRoutes,
    ...smartoRoutes,
    ['GET', /^\/api\/health$/, () => ({ app: 'smarto', version: APP_VERSION, schema: SCHEMA_VERSION })],
    ['GET', /^\/api\/state$/, () => state()],
    ['POST', /^\/api\/sample$/, () => loadSample()],
    ['DELETE', /^\/api\/sample$/, () => removeSample()],
    ['GET', /^\/api\/rows\/(\w+)\/(\d+)$/, (m) => { if (!userTable(m[1])) throw httpErr(404, 'unknown'); return getRow(m[1], +m[2]) || (() => { throw httpErr(404, 'not found'); })(); }],
    ['POST', /^\/api\/rows\/(\w+)$/, (m, b) => { if (!writable(m[1])) throw httpErr(404, 'unknown'); return insert(m[1], fileSafe(b)); }],
    ['PATCH', /^\/api\/rows\/(\w+)\/(\d+)$/, (m, b) => { if (!writable(m[1])) throw httpErr(404, 'unknown'); if (['folders', 'summary_folders'].includes(m[1]) && b?.parent_id != null) { for (let p = Number(b.parent_id), n = 0; p; p = getRow(m[1], p)?.parent_id, n++) if (p === +m[2] || n > 100) throw httpErr(400, 'אי אפשר להעביר תיקייה לתוך עצמה'); } return update(m[1], +m[2], fileSafe(b)); }],
    ['DELETE', /^\/api\/rows\/(\w+)\/(\d+)$/, (m, b, p) => {
      const [t, id] = [m[1], +m[2]];
      if (!writable(t)) throw httpErr(404, 'unknown');
      if (cols[t].includes('deleted_at') && p.get('hard') !== '1') return update(t, id, { deleted_at: now() });
      hardDelete(t, id); return { ok: true };
    }],
    ['POST', /^\/api\/rows\/(\w+)\/(\d+)\/restore$/, (m) => { if (!writable(m[1])) throw httpErr(404, 'unknown'); return update(m[1], +m[2], { deleted_at: null }); }],
    ['POST', /^\/api\/join\/(\w+)$/, (m, b) => {
      if (!JOINS.includes(m[1])) throw httpErr(404, 'unknown');
      const keys = Object.keys(b).filter(k => cols[m[1]].includes(k));
      run(`INSERT OR REPLACE INTO ${m[1]} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, ...keys.map(k => b[k]));
      return { ok: true };
    }],
    ['DELETE', /^\/api\/join\/(\w+)$/, (m, b) => {
      if (!JOINS.includes(m[1])) throw httpErr(404, 'unknown');
      const keys = Object.keys(b).filter(k => cols[m[1]].includes(k) && k !== 'role');
      if (!keys.length) throw httpErr(400, 'no keys');
      run(`DELETE FROM ${m[1]} WHERE ${keys.map(k => k + '=?').join(' AND ')}`, ...keys.map(k => b[k]));
      return { ok: true };
    }],
    ['PUT', /^\/api\/settings\/([\w.-]+)$/, (m, b) => { run('INSERT OR REPLACE INTO settings (key, value) VALUES (?,?)', m[1], String(b.value ?? '')); return { ok: true }; }],
    ['GET', /^\/api\/preview\/(\d+)$/, (m) => { const { file, name } = fileFor(+m[1]); const ex = extract(file, name, () => fs.readFileSync(file)); return { ...ex.preview, status: ex.status, deps: ['html', 'htm'].includes(extOf(name)) ? externalDeps(fs.readFileSync(file, 'utf8')) : [] }; }],
    ['POST', /^\/api\/open\/(\d+)$/, (m) => openExternal(+m[1])],
    ['GET', /^\/api\/search$/, (m, b, p) => search(p.get('q') || '')],
    ['GET', /^\/api\/versions\/(\d+)$/, (m) => q('SELECT * FROM resource_versions WHERE resource_id=? ORDER BY id DESC', +m[1])],
    ['POST', /^\/api\/versions\/(\d+)\/restore$/, (m) => {
      const v = getRow('resource_versions', +m[1]); if (!v) throw httpErr(404, 'not found');
      const r = getRow('resources', v.resource_id);
      return tx(() => {
        run('INSERT INTO resource_versions (resource_id, blob_sha, original_name, body, label, created_at) VALUES (?,?,?,?,?,?)', r.id, v.blob_sha ? r.blob_sha : null, v.blob_sha ? r.original_name : null, v.body != null ? r.body : null, 'לפני שחזור', now());
        if (v.blob_sha) { const f = blobPath(v.blob_sha); const ex = fs.existsSync(f) ? extract(f, v.original_name, () => fs.readFileSync(f)) : { text: null, status: 'failed' }; run('UPDATE resources SET blob_sha=?, original_name=?, mime=?, kind=?, text_content=?, text_status=?, updated_at=? WHERE id=?', v.blob_sha, v.original_name, mimeOf(v.original_name), kindOf(v.original_name), ex.text, ex.status, now(), r.id); }
        if (v.body != null) run('UPDATE resources SET body=?, text_content=?, updated_at=? WHERE id=?', v.body, v.body, now(), r.id);
        return getRow('resources', r.id);
      });
    }],
    ['POST', /^\/api\/backup$/, () => backup()],
    ['GET', /^\/api\/backups$/, () => fs.readdirSync(dirs.backups).filter(f => /\.(zip|db)$/.test(f)).map(f => ({ name: f, size: fs.statSync(path.join(dirs.backups, f)).size })).sort((a, b) => b.name.localeCompare(a.name))
      .concat(fs.readdirSync(dirs.auto).filter(f => f.endsWith('.db')).sort().reverse().map(f => ({ name: 'auto/' + f, size: fs.statSync(path.join(dirs.auto, f)).size })))],
    ['POST', /^\/api\/restore\/inspect$/, null, restoreInspect],
    ['POST', /^\/api\/restore\/apply$/, (m, b) => restoreApply(b.token)],
    ['GET', /^\/api\/integrity$/, () => integrity()],
    ['POST', /^\/api\/trash\/empty$/, () => { emptyTrash(); return { ok: true }; }],
    ['POST', /^\/api\/upload$/, null, upload],
    ['POST', /^\/api\/share\/inspect$/, null, shareInspect],
    ['POST', /^\/api\/share\/apply$/, (m, b) => shareApply(b.token, Number(b.semester_id), b.name)],
  ];

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = url.searchParams;
    try {
      // DNS-rebinding + cross-site protection: local host only; mutations need a custom header (forces CORS preflight, which we never grant).
      const host = req.headers.host || '';
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) return send(res, 403, { error: 'forbidden host' });
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        if (req.headers['x-smarto'] !== '1' && req.headers['x-ijos'] !== '1') return send(res, 403, { error: 'missing header' });
        const origin = req.headers.origin;
        if (origin && origin !== `http://${host}`) return send(res, 403, { error: 'bad origin' });
      }
      // Browsers label every request with Sec-Fetch-Site. Only the app itself (same-origin) or a typed URL / bookmark (none) may read data or files.
      const site = req.headers['sec-fetch-site'];
      if (site && !['same-origin', 'none'].includes(site) && /^\/(api|files)\//.test(url.pathname)) return send(res, 403, { error: 'cross-site request blocked' });
      let m;
      // Google's OAuth redirect lands here (a cross-site top-level navigation). Protected by the one-time state + PKCE verifier.
      if (req.method === 'GET' && url.pathname === '/oauth/notebook/callback') {
        let r; try { r = await notebook.callback(p); } catch (e) { r = { ok: false, message: e.message }; }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" });
        return res.end(`<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8"><title>Smarto · NotebookLM</title><body style="font:18px system-ui;max-width:560px;margin:4rem auto;padding:0 1rem"><h1>${r.ok ? 'מחובר' : 'לא התחבר'}</h1><p>${String(r.message).replace(/[<>&]/g, '')}</p></body></html>`);
      }
      if ((req.method === 'GET' || req.method === 'HEAD') && (m = /^\/files\/(\d+)$/.exec(url.pathname))) return serveFile(res, +m[1], p);
      if (req.method === 'GET' && (m = /^\/api\/download\/(resource|brief|notes|backup|share|package|notebook-files)(?:\/(.+))?$/.exec(url.pathname))) return download(res, m[1], m[2], p);
      for (const [method, re, fn, raw] of routes) {
        if (req.method !== method || !(m = re.exec(url.pathname))) continue;
        if (raw) return send(res, 200, await raw(req, p));
        const body = ['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method) ? await readJson(req) : {};
        return send(res, 200, await fn(m, body, p, res));
      }
      if (url.pathname.startsWith('/api/')) return send(res, 404, { error: 'not found' });
      return serveStatic(res, url.pathname);
    } catch (e) {
      if (!e.status) console.error(redact(e.stack || e.message, providers.secrets.all()));
      if (!res.headersSent) send(res, e.status || 500, { error: e.message, ...(e.extra || {}) });
      else res.end();
    }
  });

  function download(res, kind, arg, p) {
    let name, data, file;
    if (kind === 'resource') { const r = getRow('resources', +arg); name = `${mdName(r.title)}.md`; data = `# ${r.title}\n\n${r.body || ''}`; }
    else if (kind === 'brief') { const a = getRow('applications', +arg); name = `implementation-brief-${mdName(a.title)}.md`; data = briefMd(a); }
    else if (kind === 'notes') { file = exportAllMd(); name = path.basename(file); }
    else if (kind === 'share') ({ file, name } = shareExport(+arg, { notes: p.get('notes') === '1', mine: p.get('mine') === '1', deadlines: p.get('deadlines') === '1' }));
    else if (kind === 'package') { const row = one('SELECT * FROM packages WHERE key=?', String(arg || '')); if (!row) throw httpErr(404, 'not found'); name = `${row.key}-${row.version}.smarto-package.json`; data = JSON.stringify(JSON.parse(row.manifest), null, 2); }
    else if (kind === 'notebook-files') { // original files of one course, for manual upload to NotebookLM; solutions only if asked
      const c = need(getRow('courses', +arg)); const used = new Set();
      const entries = notebook.exportFiles(c.id, { include_solutions: p.get('solutions') === '1' }).map(r => { let n = path.basename(r.original_name || r.title || `file-${r.id}`); while (used.has(n)) n = `${r.id}-${n}`; used.add(n); return { name: n, file: blobPath(r.blob_sha) }; });
      file = path.join(dirs.tmp, `notebook-files-${Date.now()}.zip`); writeZip(file, entries); name = `${mdName(c.name)} - קבצים ל-NotebookLM.zip`;
    }
    else if (kind === 'backup') { const n = decodeURIComponent(arg || ''); file = n.startsWith('auto/') ? path.join(dirs.auto, path.basename(n)) : path.join(dirs.backups, path.basename(n)); name = path.basename(file); if (!fs.existsSync(file)) throw httpErr(404, 'not found'); }
    const headers = { 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`, 'Cache-Control': 'no-store' };
    if (file) { res.writeHead(200, { ...headers, 'Content-Type': 'application/octet-stream', 'Content-Length': fs.statSync(file).size }); const s = fs.createReadStream(file); s.pipe(res); if (kind === 'notes' || kind === 'share' || kind === 'notebook-files') s.on('close', () => fs.rmSync(file, { force: true })); }
    else { res.writeHead(200, { ...headers, 'Content-Type': kind === 'package' ? 'application/json; charset=utf-8' : 'text/markdown; charset=utf-8' }); res.end(data); }
  }

  function serveStatic(res, pathname) {
    const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
    const file = path.resolve(PUBLIC, rel);
    if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return send(res, 404, { error: 'not found' });
    res.writeHead(200, { 'Content-Type': STATIC_MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff',
      ...(file.endsWith('index.html') ? { 'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-src 'self'; object-src 'self'; connect-src 'self'" } : {}),
      // Learner code runner: opaque origin (no cookies, no same-origin API access), no network of any kind, no nested frames.
      ...(file.endsWith('sandbox.html') ? { 'Content-Security-Policy': "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:; connect-src 'none'; frame-ancestors 'self'" } : {}) });
    fs.createReadStream(file).pipe(res);
  }

  autoSnapshot();
  queueUnprocessed();
  const timer = setInterval(() => { try { autoSnapshot(); } catch (e) { console.error('auto snapshot failed', e.message); } }, 6 * 3600 * 1000);
  server.on('close', () => { clearInterval(timer); learning.stop(); try { db.close(); } catch { /* already closed */ } });
  return { server, get db() { return db; }, learning, providers, tutor };
}

function httpErr(status, message, extra) { const e = new Error(message); e.status = status; e.extra = extra; return e; }
function send(res, status, obj) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj ?? null)); }
function readJson(req) {
  return new Promise((resolve, reject) => {
    let s = '';
    req.setEncoding('utf8');
    req.on('data', c => { s += c; if (s.length > 50e6) reject(httpErr(413, 'too large')); });
    req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch { reject(httpErr(400, 'bad json')); } });
    req.on('error', reject);
  });
}
