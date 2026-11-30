// Dev-only: a seeded Smarto on 127.0.0.1:4391 with the synthetic import fixtures and a MOCK AI provider, for the visual review
// screenshots (test/visual_review.py). Never touches the real data folder: everything lives in a fresh temp directory.
// Usage: node test/visual_server.mjs   (prints one JSON line with ids when ready; Ctrl+C to stop)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/app.js';
import { tmp, H, mockProviders, goodModel } from './helpers.mjs';

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'import');
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? (e.name === 'v2' ? [] : walk(path.join(d, e.name))) : [path.join(d, e.name)]);
const QUOTE = 'null הוא ערך שמציבים בכוונה';
const mock = await mockProviders((kind, ctx) => {
  if (kind !== 'ask') return goodModel(kind, ctx);
  const n = +([...ctx.user.matchAll(/<source id="S(\d+)"[^>]*>([\s\S]*?)<\/source>/g)].find(m => m[2].includes(QUOTE))?.[1] || 1);
  return { no_source: false, answer: `undefined הוא הערך של משתנה שהוכרז ולא קיבל ערך [S${n}]. null מציבים בכוונה כדי לומר שאין ערך [S${n}].`, quotes: [{ source: n, quote: QUOTE }] };
});
const port = Number(process.env.SMARTO_PORT) || 4391;
const app = createApp({ dataDir: process.env.SMARTO_DATA || tmp(), port, providerBases: mock.bases });
await new Promise(r => app.server.listen(port, '127.0.0.1', r));
const base = `http://127.0.0.1:${port}`;
const call = async (method, url, body) => {
  const raw = body instanceof Buffer;
  const res = await fetch(base + url, { method, headers: { ...H, ...(raw ? {} : { 'Content-Type': 'application/json' }) }, body: body == null ? undefined : raw ? body : JSON.stringify(body) });
  return res.json();
};
const y = await call('POST', '/api/rows/years', { name: 'שנה א׳' });
const sa = await call('POST', '/api/rows/semesters', { year_id: y.id, name: 'סמסטר א׳', status: 'active' });
const sb = await call('POST', '/api/rows/semesters', { year_id: y.id, name: 'סמסטר ב׳', status: 'planned' });
const c = name => call('POST', '/api/rows/courses', { semester_id: name === 'סטטיסטיקה' ? sb.id : sa.id, name });
const prog = await c('מבוא לתכנות'), is = await c('מערכות מידע'); await c('סטטיסטיקה');
const t = (course, name, extra = {}) => call('POST', '/api/rows/topics', { course_id: course.id, name, ...extra });
const vars = await t(prog, 'משתנים');
const letconst = await t(prog, 'let ו-const', { parent_id: vars.id });
await t(prog, 'null ו-undefined', { parent_id: vars.id });
await t(prog, 'לולאות', { keywords: JSON.stringify(['for', 'while']) });
await t(prog, 'תנאים', { keywords: JSON.stringify(['if', 'else', '===']) });
await t(is, 'ERP'); await t(is, 'CRM');
const stats = (await call('GET', '/api/state')).courses.find(x => x.name === 'סטטיסטיקה');
await t(stats, 'ממוצע'); await t(stats, 'סטיית תקן');
await call('PUT', '/api/settings/onboarded', { value: '1' });
await call('PUT', '/api/settings/profile.name', { value: 'סטודנט לדוגמה' });
await call('PUT', '/api/ai/key/openai', { key: 'mock-key-not-real-0000000000' });
await call('PUT', '/api/settings/ai.openai.consent', { value: '1' });
await call('PUT', '/api/settings/ai.primary', { value: 'openai' });

const files = walk(FIX).sort();
const imp = await call('POST', '/api/imports', { label: 'ייבוא לדוגמה', files: files.map(f => ({ name: path.basename(f), rel_path: path.relative(FIX, f).replaceAll('\\', '/'), size: fs.statSync(f).size })) });
for (const [i, f] of files.entries()) await call('POST', `/api/imports/${imp.import.id}/items/${imp.items[i].id}/file`, fs.readFileSync(f));
await call('POST', `/api/imports/${imp.import.id}/finish`, {});
for (let i = 0; i < 300; i++) { const v = await call('GET', `/api/imports/${imp.import.id}`); if (!v.counts.pending) break; await new Promise(r => setTimeout(r, 100)); }
console.log(JSON.stringify({ base, import_id: imp.import.id, prog: prog.id, is: is.id, stats: stats.id, letconst: letconst.id, vars: vars.id }));
