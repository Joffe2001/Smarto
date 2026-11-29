// Migrate an IJOS data folder to Smarto, with a report. Usage:
//   node scripts/migrate-ijos.mjs <data-folder> [--apply] [--package <id>] [--name "<learner name>"]
// Without --apply it only opens a COPY of the data in a temp folder and prints what would happen.
// With --apply it first writes a full backup zip of the data folder (into <data>/backups), then migrates in place.
// Never deletes or overwrites learner records: schema upgrade is additive; the package adopts matching courses by name.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server/app.js';

const args = process.argv.slice(2);
const src = args[0] && path.resolve(args[0]);
if (!src || !fs.existsSync(path.join(src, 'study.db'))) { console.error('usage: node scripts/migrate-ijos.mjs <data-folder> [--apply] [--package <id>] [--name "<name>"]'); process.exit(1); }
const apply = args.includes('--apply');
const opt = k => { const i = args.indexOf(k); return i > 0 ? args[i + 1] : null; };
const pkgId = opt('--package');
const name = opt('--name');

const COUNT = ['courses', 'resources', 'folders', 'projects', 'topics', 'lessons', 'assignments', 'exams', 'applications', 'resource_versions', 'reminders', 'checklist'];
const counts = file => { const d = new DatabaseSync(file, { readOnly: true }); const out = { schema: d.prepare('PRAGMA user_version').get().user_version };
  for (const t of COUNT) { try { out[t] = d.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n; } catch { out[t] = null; } } d.close(); return out; };

let dir = src;
if (!apply) {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smarto-migrate-dry-'));
  for (const f of ['study.db', 'study.db-wal', 'study.db-shm']) if (fs.existsSync(path.join(src, f))) fs.copyFileSync(path.join(src, f), path.join(dir, f));
  fs.cpSync(path.join(src, 'blobs'), path.join(dir, 'blobs'), { recursive: true });
}
const before = counts(path.join(dir, 'study.db'));
const app = createApp({ dataDir: dir, port: 0 });
await new Promise(r => app.server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${app.server.address().port}`;
const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'x-smarto': '1', 'Content-Type': 'application/json' }, body: b == null ? undefined : JSON.stringify(b) }); const j = await r.json(); if (!r.ok) throw new Error(`${u}: ${j.error}`); return j; };
const report = { mode: apply ? 'APPLY (in place)' : 'DRY RUN (copy)', data: dir, before };
if (apply) report.backup = (await call('POST', '/api/backup')).name;
if (pkgId) {
  const pv = await call('POST', '/api/packages/preview', { id: pkgId });
  report.package_preview = { ...pv.summary, adopt: pv.items.filter(i => i.action === 'adopt').map(i => `${i.level}: ${i.name}`), conflicts: pv.items.flatMap(i => i.conflicts.map(c => `${i.name}: ${c.field} kept "${c.yours}" (package "${c.package}")`)) };
  report.package_install = await call('POST', '/api/packages/install', { id: pkgId });
}
if (name) { await call('PUT', '/api/settings/profile.name', { value: name }); await call('PUT', '/api/settings/profile.language', { value: 'he' }); }
// Wait for text extraction of existing files (background jobs; unchanged files are skipped on later runs).
for (let i = 0; i < 600; i++) { const j = await call('GET', '/api/jobs'); if (!j.some(x => ['queued', 'running'].includes(x.status))) { report.jobs = Object.entries(Object.groupBy(j, x => x.status)).map(([k, v]) => `${k}: ${v.length}`); report.failed = j.filter(x => x.status === 'failed').map(x => `${x.title}: ${x.error}`); break; } await new Promise(r => setTimeout(r, 250)); }
const st = await call('GET', '/api/state');
report.chunked = st.resources.filter(r => r.chunked_sha).length + '/' + st.resources.filter(r => r.blob_sha).length;
report.coverage_issues = st.resources.filter(r => r.coverage && JSON.parse(r.coverage).status !== 'ok').map(r => `${r.title}: ${JSON.parse(r.coverage).status}${JSON.parse(r.coverage).warnings?.[0] ? ' · ' + JSON.parse(r.coverage).warnings[0] : ''}`).slice(0, 40);
await new Promise(r => app.server.close(r));
report.after = counts(path.join(dir, 'study.db'));
const lost = COUNT.filter(t => before[t] != null && report.after[t] < before[t]);
report.records_lost = lost.length ? lost : 'none';
console.log(JSON.stringify(report, null, 2));
if (!apply) fs.rmSync(dir, { recursive: true, force: true });
process.exit(lost.length ? 3 : 0);
