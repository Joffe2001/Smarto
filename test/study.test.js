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
