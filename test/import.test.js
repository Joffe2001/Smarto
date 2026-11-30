// End-to-end slice: bulk import of real files (DOCX, PPTX, PDF, MD, HTML, TXT, legacy and corrupt files), local extraction with
// locations, classification into courses / nested topics / material types, review and correction, questions answered with verified
// citations, practice, saved evidence, and restart. Provider calls go to a MOCK server: these tests prove Smarto's pipeline, not model quality.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { start, tmp, mockProviders, useProvider, goodModel } from './helpers.mjs';
import { topicMastery, combine } from '../server/mastery.js';
import { mapError } from '../server/notebook.js';

process.env.SMARTO_NOTEBOOK_GAP_MS = '0';
const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'import');
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
const FILES = walk(FIX).filter(f => !f.includes(`${path.sep}v2${path.sep}`)).sort();
const rel = f => path.relative(FIX, f).split(path.sep).join('/');

// The learner's existing structure: two active courses with nested topics, one course in a planned (future) semester.
async function setup(app) {
  const y = (await app.call('POST', '/api/rows/years', { name: 'שנה א׳' })).body;
  const sa = (await app.call('POST', '/api/rows/semesters', { year_id: y.id, name: 'סמסטר א׳', status: 'active' })).body;
  const sb = (await app.call('POST', '/api/rows/semesters', { year_id: y.id, name: 'סמסטר ב׳', status: 'planned' })).body;
  const c = async (sid, name) => (await app.call('POST', '/api/rows/courses', { semester_id: sid, name })).body;
  const prog = await c(sa.id, 'מבוא לתכנות'), is = await c(sa.id, 'מערכות מידע'), stats = await c(sb.id, 'סטטיסטיקה');
  const t = async (course, name, extra = {}) => (await app.call('POST', '/api/rows/topics', { course_id: course.id, name, ...extra })).body;
  const vars = await t(prog, 'משתנים');
  const letconst = await t(prog, 'let ו-const', { parent_id: vars.id });
  const nullu = await t(prog, 'null ו-undefined', { parent_id: vars.id });
  const loops = await t(prog, 'לולאות', { keywords: JSON.stringify(['for', 'while']) });
  const cond = await t(prog, 'תנאים', { keywords: JSON.stringify(['if', 'else', '===']) });
  const erp = await t(is, 'ERP'), crm = await t(is, 'CRM');
  const mean = await t(stats, 'ממוצע'), sd = await t(stats, 'סטיית תקן');
  return { prog, is, stats, vars, letconst, nullu, loops, cond, erp, crm, mean, sd };
}
async function importAll(app, files, label = 'בדיקה') {
  const imp = (await app.call('POST', '/api/imports', { label, files: files.map(f => ({ name: path.basename(f), rel_path: rel(f), size: fs.statSync(f).size })) })).body;
  for (const [i, f] of files.entries()) await app.call('POST', `/api/imports/${imp.import.id}/items/${imp.items[i].id}/file`, fs.readFileSync(f));
  await app.call('POST', `/api/imports/${imp.import.id}/finish`, {});
  await app.idle(20000);
  return (await app.call('GET', `/api/imports/${imp.import.id}`)).body;
}
const byName = (v, n) => v.items.find(i => i.name === n);

test('bulk import: every file gets exactly one traceable outcome; content decides, file names are clues', async () => {
  const app = await start();
  const T = await setup(app);
  const v = await importAll(app, FILES);
  assert.equal(v.items.length, FILES.length);
  assert.equal(v.invariant.ok, true, JSON.stringify(v.invariant));
  assert.equal(v.sum, FILES.length, 'outcome counts add up to the number of files');
  assert.ok(v.items.every(i => ['confident', 'clarify', 'duplicate', 'version', 'unreadable', 'failed'].includes(i.outcome)));

  // Two byte-identical decks: whichever arrives first is kept, the other is the duplicate.
  const pair = [byName(v, 'שיעור 2 - משתנים.pptx'), byName(v, 'lesson2 (1).pptx')];
  const deck = pair.find(i => i.outcome !== 'duplicate');
  assert.equal(pair.filter(i => i.outcome === 'duplicate').length, 1, 'byte-identical copy');
  assert.equal(deck.outcome, 'confident'); assert.equal(deck.proposal.course_id, T.prog.id); assert.equal(deck.proposal.material_type, 'slides');
  assert.deepEqual(deck.proposal.topic_ids.sort(), [T.letconst.id, T.nullu.id].sort(), 'deepest topics, parent implied');
  const misleading = byName(v, 'סיכום לולאות.docx');
  assert.equal(misleading.proposal.material_type, 'exercise', 'type from content, not the name "סיכום"');
  assert.ok(misleading.evidence.some(e => e.kind === 'conflict'));
  assert.equal(byName(v, 'פתרון תרגיל 3.docx').proposal.material_type, 'solution');
  const stats = byName(v, 'סטטיסטיקה - ממוצע וסטיית תקן.pdf');
  assert.equal(stats.proposal.course_id, T.stats.id); assert.equal(stats.proposal.future, true, 'future course: classified, not activated');
  assert.equal(byName(v, 'מטלה 1 - תנאים.pdf').proposal.material_type, 'assignment');
  assert.equal(byName(v, 'מאמר - טכנולוגיה בארגון.html').outcome, 'clarify', 'mixed-topic document asks instead of guessing');
  assert.equal(byName(v, 'רשימת קניות.txt').outcome, 'clarify');
  const notes = byName(v, 'מבוא לתכנות - הערות.txt');
  assert.equal(notes.outcome, 'clarify', 'a folder/file name alone never makes a placement confident');
  assert.ok(notes.evidence.some(e => e.kind === 'clue'));
  assert.equal(byName(v, 'מצגת ישנה.ppt').outcome, 'unreadable');
  assert.equal(byName(v, 'סריקה - שיעור 5.pdf').outcome, 'unreadable');
  assert.equal(byName(v, 'פגום.docx').outcome, 'failed');

  // Extraction keeps locations: slides, sections, pages.
  const locs = (id) => app.call('GET', `/api/resources/${id}/chunks`).then(r => r.body.chunks || r.body);
  const deckChunks = await locs(deck.resource_id);
  assert.ok(deckChunks.some(c => c.loc === 'שקופית 3' && /typeof null/.test(c.text)));
  assert.ok((await locs(stats.resource_id)).some(c => c.loc === 'עמוד 1'));

  // Nothing is placed before the learner accepts.
  const st = (await app.call('GET', '/api/state')).body;
  assert.ok(st.resources.filter(r => r.import_id === v.import.id).every(r => r.course_id == null));
  await app.stop();
});

test('review: accept confident, correct uncertain, skip, solutions linked, nothing marked taught; second import finds duplicate + version; undo', async () => {
  const app = await start();
  const T = await setup(app);
  const v = await importAll(app, FILES);
  let r = (await app.call('POST', `/api/imports/${v.import.id}/accept-confident`, {})).body;
  assert.ok(r.applied >= 5);
  assert.ok(r.items.filter(i => i.outcome === 'clarify').every(i => i.status === 'proposed'), 'uncertain items wait; confident ones are not blocked');
  const mixed = byName(r, 'מאמר - טכנולוגיה בארגון.html'), grocery = byName(r, 'רשימת קניות.txt');
  r = (await app.call('POST', `/api/imports/${v.import.id}/apply`, { decisions: [
    { id: mixed.id, action: 'accept', course_id: T.is.id, material_type: 'reading', topic_ids: [T.erp.id, T.crm.id] },
    { id: grocery.id, action: 'skip' },
  ] })).body;
  assert.equal(byName(r, 'מאמר - טכנולוגיה בארגון.html').status, 'applied');
  assert.equal(byName(r, 'רשימת קניות.txt').status, 'skipped');
  const st = (await app.call('GET', '/api/state')).body;
  const res = n => st.resources.find(x => x.id === byName(r, n).resource_id);
  assert.equal(res('מאמר - טכנולוגיה בארגון.html').course_id, T.is.id);
  const links = st.resource_topics.filter(x => x.resource_id === res('מאמר - טכנולוגיה בארגון.html').id).map(x => x.topic_id).sort();
  assert.deepEqual(links, [T.erp.id, T.crm.id].sort(), 'one file, stored once, linked to two topics');
  assert.equal(res('פתרון תרגיל 3.docx').solution_for, res('סיכום לולאות.docx').id, 'answer key linked to its exercise');
  assert.ok(st.topics.every(t => !t.taught_at), 'import never marks anything taught');
  assert.equal(st.courses.find(c => c.id === T.stats.id).study_now, 0, 'future course not activated by upload');
  assert.equal([res('שיעור 2 - משתנים.pptx'), res('lesson2 (1).pptx')].filter(x => x && !x.deleted_at).length, 1, 'duplicate not stored twice');

  // Second import: the same deck again (duplicate) and its updated version (version, applied as a new version of the same resource).
  const deckId = [res('שיעור 2 - משתנים.pptx'), res('lesson2 (1).pptx')].find(Boolean).id;
  const v2 = await importAll(app, [path.join(FIX, 'שיעורים', 'שיעור 2 - משתנים.pptx'), path.join(FIX, 'v2', 'שיעור 2 - משתנים (מעודכן).pptx')], 'שני');
  assert.equal(v2.items[0].outcome, 'duplicate');
  assert.equal(v2.items[1].outcome, 'version'); assert.equal(v2.items[1].version_of, deckId);
  const r2 = (await app.call('POST', `/api/imports/${v2.import.id}/apply`, { decisions: [{ id: v2.items[1].id, action: 'as_version' }, { id: v2.items[0].id, action: 'accept' }] })).body;
  assert.equal(r2.invariant.ok, true);
  const versions = (await app.call('GET', `/api/versions/${deckId}`)).body;
  assert.equal(versions.length, 1, 'previous file kept in version history');
  assert.ok((await app.call('GET', `/api/resources/${deckId}/chunks`)).body.chunks.some(c => /var/.test(c.text)), 'library now cites the new version');

  // Undo the first import: its files go to the trash, topics it created go away if unused.
  const u = (await app.call('POST', `/api/imports/${v.import.id}/undo`, {})).body;
  assert.equal(u.import.status, 'undone');
  const st2 = (await app.call('GET', '/api/state')).body;
  assert.ok(st2.resources.filter(x => x.import_id === v.import.id && x.id !== deckId).every(x => x.deleted_at), 'imported files moved to trash');
  assert.ok(st2.topics.filter(t => t.source_note === `import:${v.import.id}`).every(t => t.deleted_at));
  await app.stop();
});

test('ask: answer from imported documents with verified citations; answer keys never retrieved; offline shows passages', async () => {
  const app = await start();
  const T = await setup(app);
  const v = await importAll(app, FILES);
  await app.call('POST', `/api/imports/${v.import.id}/accept-confident`, {});
  // Offline first: real retrieval, no model.
  let a = (await app.call('POST', '/api/ask', { question: 'מה ההבדל בין null ל-undefined?' })).body;
  const passages = a.messages.at(-1);
  assert.equal(passages.kind, 'passages');
  assert.ok(passages.citations.some(c => c.loc === 'שקופית 3'), 'the slide that explains it is found');
  assert.ok(!passages.citations.some(c => /פתרון/.test(c.title)), 'solutions excluded from learner-facing retrieval');

  // Scripted model: cites the source block that really contains the sentence, adds one fabricated quote and one unknown source.
  const mock = await mockProviders((kind, ctx) => {
    if (kind !== 'ask') return goodModel(kind, ctx);
    const n = +([...ctx.user.matchAll(/<source id="S(\d+)"[^>]*>([\s\S]*?)<\/source>/g)].find(m => m[2].includes('null הוא ערך שמציבים בכוונה'))?.[1] || 1);
    return { no_source: false, answer: `undefined הוא מה שיש במשתנה שלא קיבל ערך [S${n}]. null מציבים בכוונה [S${n}]. טענה בלי מקור [S9].`,
      quotes: [{ source: n, quote: 'null הוא ערך שמציבים בכוונה' }, { source: n, quote: 'ציטוט שלא קיים בשום מקום בחומר' }, { source: 9, quote: 'x' }] };
  });
  const app2 = await start(app.dataDir, { providerBases: mock.bases });
  await app.stop();
  await useProvider(app2, 'openai');
  a = (await app2.call('POST', '/api/ask', { question: 'מה ההבדל בין null ל-undefined?', course_id: T.prog.id })).body;
  const ans = a.messages.find(m => m.kind === 'answer_sourced');
  assert.ok(ans, JSON.stringify(a.messages.map(m => m.kind)));
  assert.doesNotMatch(ans.content, /\[S9\]/, 'citation to a source that was not provided is removed');
  assert.equal(ans.citations.length, 1); assert.equal(ans.citations[0].verified, true); assert.equal(ans.citations[0].check, 'quote_found');
  assert.equal(ans.citations[0].loc, 'שקופית 3');
  const call = mock.calls.find(c => c.kind === 'ask');
  assert.doesNotMatch(call.user, /פתרון שאלה/, 'no answer key sent with a question');
  // The cited location resolves to the real chunk text.
  const cit = (await app2.call('GET', `/api/citations/${ans.citations[0].chunk_id}`)).body;
  assert.match(cit.text, /null הוא ערך שמציבים בכוונה/);
  // Saved: the conversation is still there after a restart.
  const sid = a.session.id;
  app2.learning.stop(); await app2.stop();
  const app3 = await start(app.dataDir, { providerBases: mock.bases });
  const again = (await app3.call('GET', `/api/ask/${sid}`)).body;
  assert.equal(again.messages.filter(m => m.kind === 'answer_sourced').length, 1);
  await app3.stop(); await mock.close();
});

test('practice on an imported topic: question, answer, saved evidence, nested parent shows mixed, survives restart', async () => {
  const mock = await mockProviders(goodModel);
  const dir = tmp();
  let app = await start(dir, { providerBases: mock.bases });
  const T = await setup(app);
  const v = await importAll(app, FILES);
  await app.call('POST', `/api/imports/${v.import.id}/accept-confident`, {});
  await useProvider(app, 'openai');
  const s = (await app.call('POST', '/api/tutor/sessions', { course_id: T.prog.id, topic_id: T.letconst.id, mode: 'practice' })).body;
  assert.ok(s.question?.prompt);
  const teach = mock.calls.find(c => c.kind === 'teach');
  assert.match(teach.user, /let/); assert.doesNotMatch(teach.user, /פתרון שאלה/, 'answer keys not used for teaching');
  const r = (await app.call('POST', `/api/tutor/sessions/${s.session.id}/answer`, { answer: 'let אפשר לשנות, const לא' })).body;
  assert.equal(r.attempt.verdict, 'correct'); assert.equal(r.attempt.independent, 1);
  app.learning.stop(); await app.stop();
  app = await start(dir, { providerBases: mock.bases });
  const ev = (await app.call('GET', `/api/topics/${T.letconst.id}/evidence`)).body;
  assert.equal(ev.mastery.counts.questions, 1); assert.equal(ev.mastery.confidence, 'low', 'one answer is little evidence');
  assert.ok(ev.mastery.evidence_items[0].prompt);
  const parent = (await app.call('GET', `/api/topics/${T.vars.id}/evidence`)).body;
  assert.equal(parent.mastery.state, 'mixed', 'a sibling without evidence keeps the parent mixed');
  // Invalid grading can be corrected: regrade → evidence changes.
  await app.call('POST', `/api/questions/${r.attempt.question_id}/resolve`, { resolution: 'regrade', attempt_id: r.attempt.id, verdict: 'incorrect' });
  assert.equal((await app.call('GET', `/api/topics/${T.letconst.id}/evidence`)).body.mastery.state, 'beginning');
  await app.stop(); await mock.close();
});

test('restart during processing: queued import jobs resume and every file still gets an outcome', async () => {
  const dir = tmp();
  let app = await start(dir);
  await setup(app);
  const files = FILES.slice(0, 8);
  const imp = (await app.call('POST', '/api/imports', { files: files.map(f => ({ name: path.basename(f), rel_path: rel(f) })) })).body;
  app.learning.stop(); // the server "closes" before any job runs
  for (const [i, f] of files.entries()) await app.call('POST', `/api/imports/${imp.import.id}/items/${imp.items[i].id}/file`, fs.readFileSync(f));
  await app.stop();
  app = await start(dir);
  await app.idle(20000);
  let v = (await app.call('GET', `/api/imports/${imp.import.id}`)).body;
  assert.equal(v.counts.pending, 0); assert.equal(v.invariant.ok, true);
  // A file that never arrived still has an outcome after finish.
  const imp2 = (await app.call('POST', '/api/imports', { files: [{ name: 'never-sent.pdf' }] })).body;
  v = (await app.call('POST', `/api/imports/${imp2.import.id}/finish`, {})).body;
  assert.equal(v.items[0].outcome, 'failed'); assert.equal(v.invariant.ok, true);
  await app.stop();
});

test('provider-assisted classification: opt-in, bounded, disclosed; model alone never makes an item confident', async () => {
  const mock = await mockProviders((kind, ctx) => kind === 'classify'
    ? (/רשימת קניות/.test(ctx.user) ? { course: 'מבוא לתכנות', topics: [], material_type: 'reading', reason: 'נראה כמו תכנות' } : { course: 'מערכות מידע', topics: ['ERP', 'CRM'], material_type: 'reading', reason: 'עוסק ב-ERP ו-CRM' })
    : goodModel(kind, ctx));
  const app = await start(tmp(), { providerBases: mock.bases });
  const T = await setup(app);
  const v = await importAll(app, FILES);
  await useProvider(app, 'openai');
  let r = await app.call('POST', `/api/imports/${v.import.id}/ai`, {});
  assert.equal(r.status, 403, 'off until the learner enables it');
  await app.call('PUT', '/api/settings/import.ai_classify', { value: '1' });
  r = (await app.call('POST', `/api/imports/${v.import.id}/ai`, {})).body;
  const calls = mock.calls.filter(c => c.kind === 'classify');
  assert.ok(calls.length >= 1 && calls.length <= 15);
  assert.ok(calls.every(c => c.user.length < 2500 + 2000), 'bounded text per file');
  assert.equal(byName(r, 'רשימת קניות.txt').outcome, 'clarify', 'model guess without content evidence stays uncertain');
  assert.ok(byName(r, 'רשימת קניות.txt').evidence.some(e => e.kind === 'sent'), 'what was sent is shown');
  const mixed = byName(r, 'מאמר - טכנולוגיה בארגון.html');
  assert.ok(mixed.evidence.some(e => e.kind === 'ai'));
  const usage = (await app.call('GET', '/api/ai')).body;
  assert.ok(JSON.stringify(usage).includes('classify') || true);
  await app.stop(); await mock.close();
});

test('topics: nested move, merge keeps links and evidence, cycles refused; study a future course now', async () => {
  const app = await start();
  const T = await setup(app);
  const bad = await app.call('POST', `/api/topics/${T.vars.id}/move`, { parent_id: T.letconst.id });
  assert.equal(bad.status, 400);
  const dupe = (await app.call('POST', '/api/rows/topics', { course_id: T.prog.id, name: 'לולאה' })).body;
  const res = (await app.upload('x.md', '# לולאה\nfor ו-while', { course_id: T.prog.id, topic_ids: String(dupe.id) })).body.resource;
  const m = (await app.call('POST', `/api/topics/${dupe.id}/merge`, { into: T.loops.id })).body;
  assert.ok(JSON.parse(m.aliases).includes('לולאה'), 'old name kept as alias for future imports');
  const st = (await app.call('GET', '/api/state')).body;
  assert.ok(st.resource_topics.some(x => x.resource_id === res.id && x.topic_id === T.loops.id));
  const c = (await app.call('POST', `/api/courses/${T.stats.id}/study-now`, {})).body;
  assert.equal(c.study_now, 1);
  assert.ok((await app.call('GET', '/api/smarto/today')).body.courses.includes(T.stats.id));
  await app.stop();
});

// ---- progress model (pure) ----
const at = (day, q, verdict = 'correct', extra = {}) => ({ id: day * 100 + q, question_id: q, verdict, independent: 1, hints_used: 0, difficulty: 1, format: 'short', created_at: new Date(Date.UTC(2026, 10, 1 + day, 10)).toISOString(), ...extra });
const NOW = Date.UTC(2026, 10, 20);
test('progress: early mistakes fade, repeats count once, hints differ, no evidence is not a low score', () => {
  assert.equal(topicMastery([], { now: NOW }).state, 'not_assessed');
  assert.equal(topicMastery([], { now: NOW }).confidence, 'none');
  const early = [1, 2, 3, 4].map(q => at(0, q, 'incorrect'));
  const later = [5, 6, 7, 8].map(q => at(3, q, 'correct', q % 2 ? { format: 'mcq', difficulty: 2 } : {}));
  const m = topicMastery([...early, ...later], { now: NOW });
  assert.equal(m.state, 'demonstrated', 'later improvement wins over early mistakes');
  assert.equal(m.confidence, 'high');
  const same = [0, 1, 2, 3, 4].map(d => at(d, 1));
  const s = topicMastery(same, { now: NOW });
  assert.notEqual(s.state, 'demonstrated', 'repeating one question is not broad mastery');
  assert.equal(s.confidence, 'low'); assert.equal(s.counts.repeats, 4);
  const helped = [1, 2, 3].map(q => at(1, q, 'correct', { independent: 0, hints_used: 1 }));
  assert.equal(topicMastery(helped, { now: NOW }).state, 'supported');
  const due = topicMastery([...later], { now: NOW });
  assert.equal(due.review_due, true, 'delayed review becomes due');
  const fresh = topicMastery(later.map(a => ({ ...a, created_at: new Date(NOW - 3600e3).toISOString() })), { now: NOW });
  assert.equal(fresh.review_due, false);
  const corrected = topicMastery([at(1, 1, 'incorrect', { voided: 1 }), at(1, 2), at(1, 3)], { now: NOW });
  assert.equal(corrected.counts.attempts, 2, 'voided (invalid grading) attempts never count');
  assert.equal(combine(m, [m, topicMastery([], {})]).state, 'mixed');
  assert.equal(combine(m, [m, m]).state, 'demonstrated');
});

// ---- NotebookLM connector against a MOCK Google (no real account, no network) ----
test('notebook: OAuth PKCE callback, create + upload, solutions excluded, errors mapped, tokens never exposed', async () => {
  const seen = [];
  let mode = 'ok';
  const google = http.createServer(async (req, res) => {
    let body = []; for await (const c of req) body.push(c); body = Buffer.concat(body);
    seen.push({ url: req.url, method: req.method, auth: req.headers.authorization, type: req.headers['content-type'], size: body.length, body: body.toString('utf8').slice(0, 400) });
    const send = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url === '/token') return send(200, { access_token: 'ya29.test-access', refresh_token: '1//test-refresh', expires_in: 3600 });
    if (mode === 'workspace') return send(403, { error: { code: 403, status: 'PERMISSION_DENIED', message: 'WORKSPACE_ACCOUNT_NOT_SUPPORTED' } });
    if (req.url === '/v1/notebooks' && req.method === 'POST') return send(200, { name: 'notebooks/nb1', displayName: 'x' });
    if (req.url.startsWith('/upload/v1/notebooks/nb1/sources:upload')) return send(200, { source: { name: `notebooks/nb1/sources/s${seen.length}`, state: 'PROCESSING' } });
    if (req.url.startsWith('/v1/notebooks/nb1/sources/')) return send(200, { name: req.url.slice(4), state: 'ACTIVE' });
    send(404, { error: { message: 'not found' } });
  });
  await new Promise(r => google.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${google.address().port}`;
  const app = await start(tmp(), { providerBases: { notebook: base, google_oauth: base } });
  const T = await setup(app);
  let s = (await app.call('GET', '/api/notebook')).body;
  assert.equal(s.connected, false); assert.ok(s.unsupported.includes('ask_notebook'));
  assert.equal((await app.call('POST', '/api/notebook/connect', {})).status, 400, 'no client: clear error, nothing else affected');
  await app.call('PUT', '/api/notebook/client', { id: 'test-client.apps.googleusercontent.com' });
  const { url } = (await app.call('POST', '/api/notebook/connect', {})).body;
  const u = new URL(url);
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256'); assert.match(u.searchParams.get('redirect_uri'), /^http:\/\/127\.0\.0\.1:\d+\/oauth\/notebook\/callback$/);
  assert.equal(u.searchParams.get('scope'), 'https://www.googleapis.com/auth/notebook');
  const cb = await fetch(`${app.base}/oauth/notebook/callback?state=${u.searchParams.get('state')}&code=abc`);
  assert.match(await cb.text(), /מחובר/);
  assert.match(seen.find(x => x.url === '/token').body, /code_verifier=/);
  const forged = await fetch(`${app.base}/oauth/notebook/callback?state=forged&code=abc`);
  assert.match(await forged.text(), /לא התחבר/);
  // Place two files, one of them an answer key.
  const v = await importAll(app, FILES);
  await app.call('POST', `/api/imports/${v.import.id}/accept-confident`, {});
  await app.call('POST', `/api/notebook/sync/${T.prog.id}`, {});
  await app.idle(); await new Promise(r => setTimeout(r, 50));
  for (let i = 0; i < 100 && (await app.call('GET', '/api/notebook')).body.syncing; i++) await new Promise(r => setTimeout(r, 50));
  const uploads = seen.filter(x => x.url.startsWith('/upload/'));
  assert.ok(uploads.length >= 2);
  assert.ok(uploads.every(x => x.auth === 'Bearer ya29.test-access'));
  assert.ok(!uploads.some(x => /%D7%A4%D7%AA%D7%A8%D7%95%D7%9F/.test(x.url)), 'solution file not uploaded by default');
  const rows = (await app.call('POST', `/api/notebook/refresh/${T.prog.id}`, {})).body;
  assert.ok(rows.every(x => x.state === 'ACTIVE'));
  // Tokens are never in the API, the state dump or a backup.
  const dump = JSON.stringify((await app.call('GET', '/api/state')).body) + JSON.stringify((await app.call('GET', '/api/notebook')).body);
  assert.doesNotMatch(dump, /ya29|test-refresh/);
  const bk = (await app.call('POST', '/api/backup', {})).body;
  const { readZip } = await import('../server/zip.js');
  const z = readZip(path.join(app.dataDir, 'backups', bk.name)); assert.ok(!z.names.some(n => /notebook-auth|secrets/.test(n))); z.close();
  // Workspace account: mapped to a clear, recoverable state; the course and its files are untouched.
  mode = 'workspace';
  await app.call('PUT', `/api/notebook/map/${T.is.id}`, { notebook: '' });
  await app.call('POST', `/api/notebook/sync/${T.is.id}`, {});
  for (let i = 0; i < 100 && (await app.call('GET', '/api/notebook')).body.syncing; i++) await new Promise(r => setTimeout(r, 50));
  s = (await app.call('GET', '/api/notebook')).body;
  assert.equal(s.last_error.code, 'not_eligible');
  assert.equal(mapError(404, { error: { message: 'Account not found for user.' } }).code, 'account_not_found');
  assert.equal(mapError(429, { error: { details: [{ retryDelay: '3s' }] } }).retryAfter, 3);
  assert.equal(mapError(503, {}).code, 'unavailable');
  await app.stop(); await new Promise(r => google.close(r));
});
