// The core journey: open → choose material → learn. MOCK provider only (scripted answers test Smarto's pipeline, not model quality).
import test from 'node:test';
import assert from 'node:assert/strict';
import { start, tmp, mockProviders, goodModel } from './helpers.mjs';

const ask = { no_source: false, answer: 'const לא מאפשר לשנות את הערך [S1].', quotes: [{ source: 1, quote: 'const' }] };
async function setup() {
  const m = await mockProviders((kind, ctx) => kind === 'ask' ? ask : goodModel(kind, ctx));
  const app = await start(tmp(), { providerBases: m.bases });
  const y = (await app.call('POST', '/api/rows/years', { name: 'שנה' })).body;
  const sem = (await app.call('POST', '/api/rows/semesters', { year_id: y.id, name: 'סמסטר', status: 'active' })).body;
  const c = (await app.call('POST', '/api/rows/courses', { semester_id: sem.id, name: 'תכנות' })).body;
  const a = (await app.upload('משתנים.md', '# משתנים\n\nמשתנה שומר ערך. let אפשר לשנות, const לא.', { course_id: c.id })).body;
  const b = (await app.upload('לולאות.md', '# לולאות\n\nלולאת for חוזרת על קוד מספר פעמים.', { course_id: c.id })).body;
  await app.idle();
  return { m, app, c, a: a.resource || a, b: b.resource || b };
}

test('root cause: a saved key with consent teaches even when no primary provider was ever chosen', async () => {
  const { m, app, c, a } = await setup();
  await app.call('PUT', '/api/ai/key/gemini', { key: 'AIza-mock-key-000000000000000001' });
  await app.call('PUT', '/api/settings/ai.gemini.consent', { value: '1' });
  assert.equal((await app.call('GET', '/api/ai')).body.primary, '', 'the exact state of the reported bug: ai.primary unset');
  const v = (await app.call('POST', '/api/tutor/sessions', { mode: 'learn', resource_ids: [a.id] })).body;
  assert.equal(v.session.provider, 'gemini');
  assert.ok(v.messages.some(x => x.kind === 'explain'), 'starts with an explanation');
  assert.ok(v.question?.prompt, 'and one question');
  assert.ok(!v.messages.some(x => x.kind === 'offline'), 'never the offline fallback when a provider is usable');
  assert.equal(v.session.course_id, c.id, 'course comes from the selected file');
  await app.stop(); await m.close();
});

test('selected files only: lesson, follow-up and "just explain" use only the chosen file; summary saved with its place and can be undone', async () => {
  const { m, app, a, b } = await setup();
  await app.call('PUT', '/api/ai/key/gemini', { key: 'AIza-mock-key-000000000000000001' });
  await app.call('PUT', '/api/settings/ai.gemini.consent', { value: '1' });
  const lib = (await app.call('GET', '/api/library')).body;
  assert.equal(lib.provider, 'gemini');
  const files = lib.courses[0].resources;
  assert.ok(files.every(r => r.state === 'ready'), 'read files are marked ready');
  let v = (await app.call('POST', '/api/tutor/sessions', { mode: 'learn', resource_ids: [b.id] })).body;
  const teach = m.calls.filter(x => x.kind === 'teach').at(-1);
  assert.match(teach.user, /לולאת for/); assert.doesNotMatch(teach.user, /let אפשר/, 'other files are not sent');
  v = (await app.call('POST', `/api/tutor/sessions/${v.session.id}/say`, { text: 'מה זה for?' })).body;
  assert.equal(v.messages.at(-1).role, 'tutor'); assert.ok(v.question, 'the open question stays open');
  v = (await app.call('POST', `/api/tutor/sessions/${v.session.id}/say`, { explain: true })).body;
  assert.equal(v.messages.at(-1).kind, 'explain');
  // resume after restart: the session is listed for "continue"
  assert.equal((await app.call('GET', '/api/library')).body.resume[0].id, v.session.id);
  const s = (await app.call('POST', '/api/summaries/generate', { resource_ids: [a.id] })).body;
  assert.equal(s.created, true); assert.equal(s.where.course, 'תכנות'); assert.match(s.resource.title, /משתנים/);
  const again = (await app.call('POST', '/api/summaries/generate', { resource_ids: [a.id] })).body;
  assert.equal(again.updated, true, 'same material again = a revision, not a duplicate'); assert.equal(again.resource.id, s.resource.id);
  assert.equal((await app.call('POST', `/api/versions/${again.undo_version_id}/restore`)).status, 200, 'undo restores the previous text');
  const attempts = (await app.call('GET', '/api/state')).body.attempts || [];
  assert.equal(attempts.length, 0, 'opening, explaining and summarising never count as evidence');
  await app.stop(); await m.close();
});

test('overloaded model: same provider falls back to its next model, never to another provider', async () => {
  let n = 0;
  const m = await mockProviders((kind, ctx) => kind === 'teach' && ctx.provider === 'gemini' && n++ < 1 ? { __status: 503, __body: { error: { code: 503, message: 'This model is currently experiencing high demand.', status: 'UNAVAILABLE' } } } : goodModel(kind, ctx));
  const app = await start(tmp(), { providerBases: m.bases });
  const y = (await app.call('POST', '/api/rows/years', { name: 'שנה' })).body;
  const sem = (await app.call('POST', '/api/rows/semesters', { year_id: y.id, name: 'ס', status: 'active' })).body;
  const c = (await app.call('POST', '/api/rows/courses', { semester_id: sem.id, name: 'ק' })).body;
  const a = (await app.upload('a.md', '# משתנים\n\nמשתנה שומר ערך.', { course_id: c.id })).body; await app.idle();
  for (const id of ['gemini', 'anthropic']) { await app.call('PUT', `/api/ai/key/${id}`, { key: `AIza-mock-${id}-000000000000000001` }); await app.call('PUT', `/api/settings/ai.${id}.consent`, { value: '1' }); }
  await app.call('PUT', '/api/settings/ai.primary', { value: 'gemini' });
  const v = (await app.call('POST', '/api/tutor/sessions', { mode: 'learn', resource_ids: [(a.resource || a).id] })).body;
  assert.ok(v.question, 'lesson started');
  const teach = m.calls.filter(x => x.kind === 'teach');
  assert.ok(teach.every(x => x.provider === 'gemini'), 'no other provider was contacted');
  assert.match(teach.at(-1).url, /gemini-3\.6-flash/, 'second model of the same provider answered');
  await app.stop(); await m.close();
});

import { classify, isMetaHeading } from '../server/classify.js';

test('topic extraction: institution, lecturer, running headers and appendix labels never become topics; real discussed headings still do', () => {
  for (const h of ['הקריה האקדמית אונו', 'מרצה: מר רונן בנבניסטי MSc, Doctoral Researcher', '06 · חזרה מהירה ותרגול', '08 · נספח: טקסט המצגות', 'עמוד 3', 'סמסטר א׳ תשפ״ז', 'ד"ר כהן'])
    assert.ok(isMetaHeading(h), h);
  for (const h of ['משתנים', 'מערכות ERP', 'השוואות ותנאים', 'מודל קלט עיבוד פלט']) assert.ok(!isMetaHeading(h), h);
  const slide = (ord, heading, text) => ({ ord, heading, text, loc_type: 'slide' });
  const chunks = [slide(0, 'הקריה האקדמית אונו', 'מבוא למערכות מידע'), slide(1, 'הקריה האקדמית אונו', 'מרצה: ד"ר ישראלי'),
    slide(2, 'מערכות ERP', 'מערכת ERP מאחדת תהליכים בארגון. ERP כוללת מודולים.'), slide(3, 'הקריה האקדמית אונו', 'מערכות ERP בארגון גדול'),
    slide(4, 'מערכות ERP', 'יתרונות של מערכות ERP')];
  const r = classify({ name: 'deck.pptx', chunks }, { courses: [{ id: 1, name: 'מבוא למערכות מידע', topics: [] }] });
  assert.ok(!r.new_topics.some(t => isMetaHeading(t)), JSON.stringify(r.new_topics));
  assert.ok(r.new_topics.includes('מערכות ERP'), 'a heading the slides actually discuss is still proposed');
});

test('cleanup proposal: only metadata topics, applied by the learner, links and progress kept, undo restores', async () => {
  const { m, app, c, a } = await setup();
  const junk = (await app.call('POST', '/api/rows/topics', { course_id: c.id, name: 'הקריה האקדמית אונו' })).body;
  const real = (await app.call('POST', '/api/rows/topics', { course_id: c.id, name: 'משתנים' })).body;
  await app.call('POST', '/api/join/resource_topics', { resource_id: a.id, topic_id: junk.id });
  const p = (await app.call('GET', '/api/topics/cleanup')).body;
  assert.deepEqual(p.proposal.map(t => t.id), [junk.id], 'proposal lists the junk topic only');
  assert.equal(p.proposal[0].files, 1);
  assert.equal((await app.call('POST', '/api/topics/cleanup', { ids: [junk.id, real.id] })).body.removed, 1, 'a real topic cannot be removed through the cleanup');
  let lib = (await app.call('GET', '/api/library')).body;
  assert.ok(!lib.courses[0].topics.some(t => t.id === junk.id)); assert.ok(lib.courses[0].topics.some(t => t.id === real.id));
  assert.ok(lib.courses[0].resources.find(r => r.id === a.id).topic_ids.includes(junk.id), 'the file link itself is kept');
  await app.call('POST', '/api/topics/cleanup/undo');
  lib = (await app.call('GET', '/api/library')).body;
  assert.ok(lib.courses[0].topics.some(t => t.id === junk.id), 'undo restores it');
  await app.stop(); await m.close();
});

async function lessonApp(script) {
  const m = await mockProviders(script);
  const app = await start(tmp(), { providerBases: m.bases });
  const y = (await app.call('POST', '/api/rows/years', { name: 'ש' })).body;
  const sem = (await app.call('POST', '/api/rows/semesters', { year_id: y.id, name: 'ס', status: 'active' })).body;
  const c = (await app.call('POST', '/api/rows/courses', { semester_id: sem.id, name: 'ק' })).body;
  const f = (await app.upload('a.md', '# חלוקה\n\nMath.trunc חותך את החלק השברי. משתנה שומר ערך.', { course_id: c.id })).body; await app.idle();
  await app.call('PUT', '/api/ai/key/gemini', { key: 'AIza-mock-key-000000000000000001' }); await app.call('PUT', '/api/settings/ai.gemini.consent', { value: '1' });
  return { m, app, fid: (f.resource || f).id };
}

test('predict the output: free text, equivalent answers accepted without a model call, choices dropped', async () => {
  const pred = { no_source: false, explanation: 'Math.trunc חותך את החלק השברי.', explanation_citations: [1], enrichment: false, next_step: '',
    question: { format: 'code_predict', prompt: 'מה יודפס?', code: 'console.log(Math.trunc(9/5))\nconsole.log(9%5)', choices: ['1 ו-4', '1 ו-5'], answer_key: '1\n4', accepted_answers: [], rubric: '', answer_explanation: '9/5=1.8 ולכן 1; שארית 4', difficulty: 1, skill: 'פלט' }, question_citations: [1] };
  const { m, app, fid } = await lessonApp((kind, ctx) => kind === 'teach' ? pred : goodModel(kind, ctx));
  const v = (await app.call('POST', '/api/tutor/sessions', { resource_ids: [fid] })).body;
  assert.deepEqual(v.question.choices, [], 'stays a free-text exercise');
  const before = m.calls.length;
  const r = (await app.call('POST', `/api/tutor/sessions/${v.session.id}/answer`, { answer: '1 ו-4' })).body;
  assert.equal(r.attempt.verdict, 'correct'); assert.equal(m.calls.length, before, 'equivalent output recognised locally');
  await app.stop(); await m.close();
});

test('fallback respects the session budget and can be turned off; the model actually used is recorded', async () => {
  const busy = { __status: 503, __body: { error: { code: 503, message: 'high demand', status: 'UNAVAILABLE' } } };
  let n = 0;
  const { m, app, fid } = await lessonApp((kind, ctx) => kind === 'teach' && n++ < 1 ? busy : goodModel(kind, ctx));
  const ok = (await app.call('POST', '/api/tutor/sessions', { resource_ids: [fid] })).body;
  assert.equal(ok.messages.find(x => x.kind === 'explain').model, 'gemini-3.6-flash', 'message records the fallback model');
  const used = (await app.call('GET', `/api/tutor/sessions/${ok.session.id}`)).body.sent.map(u => `${u.model}:${u.status}`);
  assert.deepEqual(used, ['gemini-3.8-flash:error', 'gemini-3.6-flash:ok']);
  // budget of one call per lesson: the failed first try uses it up, so no fallback call is made
  await app.call('PUT', '/api/settings/ai.budget.session_calls', { value: '1' }); n = 0;
  const k = m.calls.length;
  const b = await app.call('POST', '/api/tutor/sessions', { resource_ids: [fid] });
  assert.equal(b.status, 402); assert.equal(m.calls.length - k, 1, 'budget stops the fallback');
  // fallback off: only the chosen model, bounded retries
  await app.call('PUT', '/api/settings/ai.budget.session_calls', { value: '40' }); await app.call('PUT', '/api/settings/ai.gemini.fallback', { value: '0' }); n = -99;
  const k2 = m.calls.length;
  await app.call('POST', '/api/tutor/sessions', { resource_ids: [fid] });
  const tries = m.calls.slice(k2);
  assert.equal(tries.length, 3, 'one model, 1 + 2 retries, then stop'); assert.ok(tries.every(x => x.url.includes('gemini-3.8-flash')));
  await app.stop(); await m.close();
});
