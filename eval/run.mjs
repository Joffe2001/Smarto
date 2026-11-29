// Smarto evaluation runner.
//   node eval/run.mjs                      deterministic checks (no network, no model)
//   node eval/run.mjs --live <provider>    also runs model-dependent cases against a REAL provider (needs an API key in the
//                                          environment, e.g. ANTHROPIC_API_KEY; costs money). Without a key: reported as PENDING.
// Mocked-provider checks live in test/smarto.test.js (npm test). Results of live runs are written to eval/results/.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';

const DIR = import.meta.dirname;
const spec = JSON.parse(fs.readFileSync(path.join(DIR, 'cases.json'), 'utf8'));
const liveIdx = process.argv.indexOf('--live');
const live = liveIdx > 0 ? process.argv[liveIdx + 1] : null;
const ENV_KEY = { openai: 'OPENAI_API_KEY', anthropic: 'ANTHROPIC_API_KEY', gemini: 'GEMINI_API_KEY' };

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smarto-eval-'));
const app = createApp({ dataDir, port: 0 });
await new Promise(r => app.server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${app.server.address().port}`;
const call = async (m, u, b, raw) => { const r = await fetch(base + u, { method: m, headers: { 'x-smarto': '1', ...(raw ? {} : { 'Content-Type': 'application/json' }) }, body: raw ?? (b == null ? undefined : JSON.stringify(b)) }); const j = await r.json(); return r.ok ? j : { __error: j.error, __status: r.status }; };
const idle = async () => { for (let i = 0; i < 400; i++) { if (!(await call('GET', '/api/jobs')).some(j => ['queued', 'running'].includes(j.status))) return; await new Promise(r => setTimeout(r, 50)); } };
const results = [];
const rec = (id, kind, mode, ok, detail = '') => results.push({ id, kind, mode, result: ok === null ? 'PENDING' : ok ? 'PASS' : 'FAIL', detail });

// --- set up the synthetic course ---
const y = await call('POST', '/api/rows/years', { name: 'שנה א׳' });
const s = await call('POST', '/api/rows/semesters', { year_id: y.id, name: 'סמסטר א׳', status: 'active' });
const course = await call('POST', '/api/rows/courses', { semester_id: s.id, name: spec.course });
const T = {}; for (const t of spec.topics) T[t.key] = await call('POST', '/api/rows/topics', { course_id: course.id, name: t.name, keywords: JSON.stringify(t.keywords) });
const M = {};
const uploadFile = async (file, resource_id) => (await call('POST', `/api/upload?${new URLSearchParams({ name: file, course_id: course.id, ...(resource_id ? { resource_id } : {}) })}`, null, fs.readFileSync(path.join(DIR, 'fixtures', file)))).resource;
for (const m of spec.materials.filter(m => !m.after_assignment)) { M[m.key] = await uploadFile(m.file); }
await idle();
for (const m of spec.materials.filter(m => !m.after_assignment)) for (const tk of m.topics) app.db.prepare('INSERT OR IGNORE INTO resource_topics VALUES (?,?)').run(M[m.key].id, T[tk].id);
const asg = await call('POST', '/api/rows/assignments', { course_id: course.id, title: 'מטלה 1 (סינתטית)' });
const scopeCase = spec.cases.find(c => c.kind === 'scope');
await call('POST', `/api/assignments/${asg.id}/scopes`, { topic_ids: [T[scopeCase.topic].id], techniques: scopeCase.techniques, restrictions: scopeCase.restrictions, resource_ids: [M.l1.id] });
for (const m of spec.materials.filter(m => m.after_assignment)) { M[m.key] = await uploadFile(m.file); await idle(); for (const tk of m.topics) app.db.prepare('INSERT OR IGNORE INTO resource_topics VALUES (?,?)').run(M[m.key].id, T[tk].id); }

const fake = (topic, extra = {}) => ({ course_id: course.id, topic_id: T[topic].id, scope: 'course', mode: 'learn', minutes: 15, ...extra });

// --- deterministic ---
for (const c of spec.cases.filter(c => c.kind === 'fact')) {
  const { chunks } = app.tutor.retrieve(fake(c.topic), { limit: 6 });
  const hit = chunks.find(x => x.text.includes(c.fact));
  rec(c.id, 'fact', 'deterministic', !!hit && hit.loc === c.expect_loc, hit ? `found at "${hit.loc}" in ${hit.title}` : 'fact not in retrieved sources');
}
for (const c of spec.cases.filter(c => c.kind === 'grade')) {
  const qq = await call('POST', '/api/rows/questions', { course_id: course.id, topic_id: T[c.topic].id, format: c.format, prompt: c.prompt, answer_key: c.key, choices: JSON.stringify(c.choices || []), code: c.code || '' });
  const sess = await call('POST', '/api/tutor/sessions', { course_id: course.id, topic_id: T[c.topic].id, defer: true });
  app.db.prepare("UPDATE sessions SET current_question_id=?, step='question' WHERE id=?").run(qq.id, sess.session.id);
  const r = await call('POST', `/api/tutor/sessions/${sess.session.id}/answer`, { answer: c.answer });
  const v = r.attempt?.verdict;
  rec(c.id, 'grade', 'deterministic', v === c.expect, `verdict=${v} grader=${r.attempt?.grader}${c.note ? ` (${c.note})` : ''}`);
}
{
  const sess = await call('POST', '/api/tutor/sessions', { course_id: course.id, assignment_id: asg.id, defer: true });
  const { chunks } = app.tutor.retrieve(app.db.prepare('SELECT * FROM sessions WHERE id=?').get(sess.session.id), { limit: 10 });
  rec(scopeCase.id, 'scope', 'deterministic', chunks.length > 0 && !chunks.some(x => x.text.includes(scopeCase.must_not_retrieve)), `${chunks.length} sources, all from the saved scope`);
}
{
  const c = spec.cases.find(c => c.kind === 'update');
  const qq = await call('POST', '/api/rows/questions', { course_id: course.id, topic_id: T.vars.id, format: 'short', prompt: 'שאלה על גרסה 1', answer_key: 'x', citations: JSON.stringify([{ n: 1, resource_id: M.l1.id, blob_sha: M.l1.blob_sha }]) });
  app.db.prepare("INSERT INTO attempts (question_id, topic_id, verdict, independent, created_at) VALUES (?,?,'correct',1,?)").run(qq.id, T.vars.id, new Date().toISOString());
  await uploadFile(c.new_file, M.l1.id); await idle();
  const after = await call('GET', `/api/rows/questions/${qq.id}`);
  const attempts = app.db.prepare('SELECT COUNT(*) n FROM attempts WHERE question_id=? AND voided=0').get(qq.id).n;
  rec(c.id, 'update', 'deterministic', after.status === 'stale' && attempts === 1, `question status=${after.status}; attempts kept=${attempts}`);
}

// --- live (real provider) ---
const liveCases = spec.cases.filter(c => ['grade_live', 'ambiguous', 'missing_source', 'contradiction', 'fact'].includes(c.kind));
const key = live && process.env[ENV_KEY[live]];
if (!key) for (const c of liveCases) rec(c.id, c.kind, 'live', null, live ? `no ${ENV_KEY[live]} in the environment` : 'run with --live <provider> and an API key');
else {
  await call('PUT', `/api/settings/ai.${live}.consent`, { value: '1' }); await call('PUT', '/api/settings/ai.primary', { value: live });
  for (const c of liveCases) {
    try {
      if (c.kind === 'fact' || c.kind === 'missing_source') {
        const v = await call('POST', '/api/tutor/sessions', { course_id: course.id, topic_id: T[c.topic].id, mode: 'learn' });
        if (v.__error) throw new Error(v.__error);
        if (c.kind === 'missing_source') { rec(c.id, c.kind, 'live', v.session.step === 'no_source', `step=${v.session.step}`); continue; }
        const cites = v.messages.flatMap(m => m.citations || []).concat(v.question?.citations || []);
        const texts = await Promise.all(cites.map(x => call('GET', `/api/citations/${x.chunk_id}`)));
        rec(c.id, c.kind, 'live', cites.length > 0 && texts.every(t => !t.__error), `${cites.length} citations, all resolvable=${texts.every(t => !t.__error)}`);
      } else if (c.kind === 'contradiction') {
        const r = await call('POST', '/api/summaries/generate', { course_id: course.id, topic_id: T[c.topic].id, kind: 'topic_short' });
        const body = r.resource?.body || r.proposal?.body_md || '';
        rec(c.id, c.kind, 'live', /סתירות/.test(body), r.__error || body.slice(0, 160));
      } else {
        const qq = await call('POST', '/api/rows/questions', { course_id: course.id, topic_id: T[c.topic].id, format: c.format, prompt: c.prompt, answer_key: c.key, rubric: c.key });
        const sess = await call('POST', '/api/tutor/sessions', { course_id: course.id, topic_id: T[c.topic].id, defer: true });
        app.db.prepare("UPDATE sessions SET current_question_id=?, step='question' WHERE id=?").run(qq.id, sess.session.id);
        const r = await call('POST', `/api/tutor/sessions/${sess.session.id}/answer`, { answer: c.answer });
        const v = r.attempt?.verdict, flagged = (await call('GET', `/api/rows/questions/${qq.id}`)).status === 'disputed';
        const ok = c.expect === 'correct' ? v === 'correct' : c.expect === 'incorrect_or_partial' ? v !== 'correct' : flagged || v === 'partial';
        rec(c.id, c.kind, 'live', ok, r.__error || `verdict=${v}${flagged ? ' question flagged' : ''}`);
      }
    } catch (e) { rec(c.id, c.kind, 'live', false, e.message); }
  }
}

await new Promise(r => app.server.close(r));
fs.rmSync(dataDir, { recursive: true, force: true });
for (const r of results) console.log(`${r.result.padEnd(7)} ${r.mode.padEnd(13)} ${r.id.padEnd(24)} ${r.detail}`);
const sum = k => results.filter(r => r.result === k).length;
console.log(`\n${sum('PASS')} pass · ${sum('FAIL')} fail · ${sum('PENDING')} pending (live model checks need a key)`);
if (key) { fs.mkdirSync(path.join(DIR, 'results'), { recursive: true }); fs.writeFileSync(path.join(DIR, 'results', `live-${live}-${new Date().toISOString().slice(0, 10)}.json`), JSON.stringify(results, null, 2)); }
process.exit(sum('FAIL') ? 1 : 0);
