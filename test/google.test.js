// Google services: Gemini API key lifecycle and the separate NotebookLM sign-in. MOCK Google servers only: these tests prove
// Smarto's handling (storage, errors, independence, no secret exposure), not a live connection to Google.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { start, tmp } from './helpers.mjs';
import { readZip } from '../server/zip.js';

const KEY = { good: 'AIzaGOOD-mock-key-0000000000000001', good2: 'AIzaGOOD-mock-key-0000000000000002', bad: 'AIzaBAD-mock-key-00000000000000003',
  noperm: 'AIzaNOPERM-mock-key-000000000000004', quota: 'AIzaQUOTA-mock-key-00000000000000005' };

// Gemini-shaped mock. A bad key gets an error message that ECHOES the key, to prove Smarto redacts it.
async function mockGemini() {
  const calls = [];
  const srv = http.createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    const key = req.headers['x-goog-api-key'] || '';
    calls.push({ url: req.url, method: req.method, key, body });
    const send = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (key.startsWith('AIzaBAD')) return send(400, { error: { code: 400, status: 'INVALID_ARGUMENT', message: `API key not valid: ${key}`, details: [{ reason: 'API_KEY_INVALID' }] } });
    if (key.startsWith('AIzaNOPERM')) return send(403, { error: { code: 403, status: 'PERMISSION_DENIED', message: 'Method doesn\'t allow unregistered callers' } });
    if (key.startsWith('AIzaQUOTA')) return send(429, { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded' } });
    if (req.method === 'GET') return send(200, { models: [{ name: 'models/gemini-3.8-flash' }, { name: 'models/gemini-3.6-flash' }, { name: 'models/gemini-4-hydrogen' }] });
    send(200, { candidates: [{ content: { parts: [{ text: 'OK' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 1 } });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${srv.address().port}`, calls, close: () => new Promise(r => { srv.close(r); srv.closeAllConnections(); }) };
}
// Google OAuth + Notebook mock.
async function mockGoogle() {
  const seen = [];
  const srv = http.createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    seen.push({ url: req.url, method: req.method, body, auth: req.headers.authorization });
    const send = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url === '/token') return send(200, { access_token: 'ya29.mock-access', refresh_token: '1//mock-refresh', expires_in: 3600 });
    if (req.url === '/revoke') return send(200, {});
    if (req.url.startsWith('/v1/notebooks')) return send(200, { notebooks: [] });
    send(404, {});
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${srv.address().port}`, seen, close: () => new Promise(r => { srv.close(r); srv.closeAllConnections(); }) };
}
// Everything printed while fn runs.
async function captureConsole(fn) {
  const out = [], orig = {};
  for (const k of ['log', 'error', 'warn', 'info']) { orig[k] = console[k]; console[k] = (...a) => out.push(a.map(String).join(' ')); }
  try { await fn(); } finally { Object.assign(console, orig); }
  return out.join('\n');
}
const connectNotebook = async app => {
  const { url } = (await app.call('POST', '/api/notebook/connect', {})).body;
  const st = new URL(url).searchParams.get('state');
  return (await fetch(`${app.base}/oauth/notebook/callback?state=${st}&code=abc`)).text();
};

test('gemini key: save, test, replace, remove; persists across restart; never returned; stored outside the database', async () => {
  const g = await mockGemini();
  const dir = tmp();
  let app = await start(dir, { providerBases: { gemini: g.url } });
  let s = (await app.call('GET', '/api/google')).body;
  assert.equal(s.gemini.configured, false); assert.equal(s.notebook.connected, false);
  assert.equal((await app.call('PUT', '/api/ai/key/gemini', { key: 'too short' })).status, 400, 'obvious paste mistakes are refused');
  const saved = (await app.call('PUT', '/api/ai/key/gemini', { key: KEY.good })).body;
  assert.equal(saved.configured, true);
  if (process.platform === 'win32') assert.equal(saved.storage, 'dpapi', 'Windows: OS-backed storage');
  const t = (await app.call('POST', '/api/ai/test/gemini', {})).body;
  assert.equal(t.ok, true); assert.equal(t.generated, false); assert.ok(t.listed.includes('gemini-4-hydrogen'));
  assert.ok(g.calls.every(c => c.method === 'GET'), 'the default test only lists models: no content, no generation');
  s = (await app.call('GET', '/api/google')).body;
  assert.equal(s.gemini.key_hint, '…0001'); assert.equal(s.gemini.last_test.ok, true);
  assert.equal(s.notebook.connected, false, 'a working Gemini key never marks NotebookLM connected');
  // Optional generation test: fixed synthetic text only, recorded as usage.
  const tg = (await app.call('POST', '/api/ai/test/gemini', { generate: true })).body;
  assert.equal(tg.generated, true);
  const gen = g.calls.find(c => c.method === 'POST');
  assert.match(gen.body, /Connection test from Smarto/); assert.ok(gen.body.length < 600, 'only the tiny synthetic prompt is sent');
  // Restart: key still there.
  await app.stop();
  app = await start(dir, { providerBases: { gemini: g.url } });
  s = (await app.call('GET', '/api/google')).body;
  assert.equal(s.gemini.configured, true); assert.equal(s.gemini.key_hint, '…0001');
  // Replace: new hint, old test result cleared.
  await app.call('PUT', '/api/ai/key/gemini', { key: KEY.good2 });
  s = (await app.call('GET', '/api/google')).body;
  assert.equal(s.gemini.key_hint, '…0002'); assert.equal(s.gemini.last_test, null, 'a replaced key is not shown as tested');
  // No exposure: API responses, state, the database file, a backup, a course share export.
  const everything = [JSON.stringify((await app.call('GET', '/api/google')).body), JSON.stringify((await app.call('GET', '/api/ai')).body), JSON.stringify((await app.call('GET', '/api/state')).body)].join();
  assert.ok(!everything.includes(KEY.good2) && !everything.includes(KEY.good));
  const db = fs.readFileSync(path.join(dir, 'study.db')).toString('latin1');
  assert.ok(!db.includes(KEY.good2), 'not in the database');
  if (process.platform === 'win32') assert.ok(!fs.readFileSync(path.join(dir, 'secrets.json'), 'utf8').includes(KEY.good2), 'no plaintext key on disk');
  const bk = (await app.call('POST', '/api/backup', {})).body;
  const z = readZip(path.join(dir, 'backups', bk.name));
  assert.ok(!z.names.some(n => /secrets/.test(n)));
  for (const n of z.names) assert.ok(!z.read(n).toString('latin1').includes(KEY.good2), `not in backup entry ${n}`);
  z.close();
  // Remove.
  await app.call('PUT', '/api/ai/key/gemini', { key: '' });
  await app.stop();
  app = await start(dir, { providerBases: { gemini: g.url } });
  assert.equal((await app.call('GET', '/api/google')).body.gemini.configured, false, 'removal survives restart');
  await app.stop(); await g.close();
});

test('gemini errors: invalid key, missing permission, quota, network; key never appears in responses or logs', async () => {
  const g = await mockGemini();
  const app = await start(tmp(), { providerBases: { gemini: g.url } });
  const results = {};
  const logs = await captureConsole(async () => {
    for (const k of ['bad', 'noperm', 'quota']) {
      await app.call('PUT', '/api/ai/key/gemini', { key: KEY[k] });
      results[k] = (await app.call('POST', '/api/ai/test/gemini', {})).body;
    }
  });
  assert.equal(results.bad.code, 'auth'); assert.match(results.bad.message, /לא תקין/);
  assert.equal(results.noperm.code, 'permission'); assert.match(results.noperm.message, /הרשאה/);
  assert.equal(results.quota.code, 'rate_limit'); assert.match(results.quota.message, /מכסה/);
  const all = JSON.stringify(results) + logs + JSON.stringify((await app.call('GET', '/api/google')).body);
  for (const k of Object.values(KEY)) assert.ok(!all.includes(k), 'the echoed key is redacted everywhere');
  // Using the bad key for real work: error recorded in usage, still redacted.
  await app.call('PUT', '/api/ai/key/gemini', { key: KEY.bad });
  await app.call('PUT', '/api/settings/ai.gemini.consent', { value: '1' });
  const usageDump = JSON.stringify((await app.call('GET', '/api/ai')).body);
  assert.ok(!usageDump.includes(KEY.bad));
  await app.stop(); await g.close();
  // Network failure: nothing listening.
  const dead = await start(tmp(), { providerBases: { gemini: 'http://127.0.0.1:9' } });
  await dead.call('PUT', '/api/ai/key/gemini', { key: KEY.good });
  const n = (await dead.call('POST', '/api/ai/test/gemini', {})).body;
  assert.equal(n.ok, false); assert.equal(n.code, 'network'); assert.match(n.message, /אין חיבור/);
  await dead.stop();
});

test('notebook: separate status, no fake sign-in without a client, connect, local disconnect, reconnect, revoke; local materials keep working', async () => {
  const google = await mockGoogle();
  const g = await mockGemini();
  const dir = tmp();
  let app = await start(dir, { providerBases: { notebook: google.url, google_oauth: google.url, gemini: g.url } });
  let s = (await app.call('GET', '/api/google')).body.notebook;
  assert.equal(s.client.configured, false); assert.equal(s.client.shared_available, false, 'shared Smarto app not configured yet: the UI must say so');
  assert.equal((await app.call('POST', '/api/notebook/connect', {})).status, 400, 'no sign-in URL without a real client');
  // Manual path works with no connection at all.
  const y = (await app.call('POST', '/api/rows/years', { name: 'שנה' })).body;
  const sem = (await app.call('POST', '/api/rows/semesters', { year_id: y.id, name: 'סמסטר', status: 'active' })).body;
  const c = (await app.call('POST', '/api/rows/courses', { semester_id: sem.id, name: 'קורס בדיקה' })).body;
  assert.equal((await app.call('PUT', `/api/notebook/manual/${c.id}`, { url: 'https://evil.example/x' })).status, 400, 'only NotebookLM links');
  s = (await app.call('PUT', `/api/notebook/manual/${c.id}`, { url: 'https://notebooklm.google.com/notebook/abc' })).body;
  assert.equal(s.manual[c.id], 'https://notebooklm.google.com/notebook/abc');
  const up = await app.upload('הערות.md', '# משתנים\n\nמשתנה שומר ערך.', { course_id: c.id });
  assert.equal(up.status, 200);
  const zipRes = await fetch(`${app.base}/api/download/notebook-files/${c.id}`);
  assert.equal(zipRes.status, 200); assert.match(zipRes.headers.get('content-disposition'), /NotebookLM/);
  // Advanced own client; connect.
  await app.call('PUT', '/api/notebook/client', { id: 'own-client.apps.googleusercontent.com', secret: 'GOCSPX-mock-secret-value' });
  assert.match(await connectNotebook(app), /מחובר/);
  s = (await app.call('GET', '/api/google')).body;
  assert.equal(s.notebook.connected, true); assert.equal(s.notebook.client.source, 'own');
  assert.equal(s.gemini.configured, false, 'NotebookLM sign-in does not create a Gemini connection');
  const dump = JSON.stringify(s) + JSON.stringify((await app.call('GET', '/api/state')).body);
  assert.doesNotMatch(dump, /ya29|mock-refresh|GOCSPX/, 'tokens and client secret never in responses');
  assert.ok(!fs.existsSync(path.join(dir, 'notebook-auth.json')), 'no plaintext token file');
  // Restart: still connected.
  await app.stop();
  app = await start(dir, { providerBases: { notebook: google.url, google_oauth: google.url, gemini: g.url } });
  assert.equal((await app.call('GET', '/api/notebook')).body.connected, true);
  // Local disconnect: no call to Google; reconnect works.
  const before = google.seen.length;
  s = (await app.call('POST', '/api/notebook/disconnect', {})).body;
  assert.equal(s.connected, false); assert.equal(s.revoked, null); assert.equal(google.seen.length, before, 'local disconnect does not contact Google');
  assert.match(await connectNotebook(app), /מחובר/);
  // Revoke: Google is asked, local tokens are gone.
  s = (await app.call('POST', '/api/notebook/disconnect', { revoke: true })).body;
  assert.equal(s.revoked, true); assert.equal(s.connected, false);
  assert.match(google.seen.find(x => x.url === '/revoke').body, /token=1%2F%2Fmock-refresh/);
  // Disconnected: local materials, search and ask (passages) keep working.
  const a = (await app.call('POST', '/api/ask', { question: 'מה משתנה שומר?', course_id: c.id })).body;
  assert.ok(a.messages.at(-1).citations?.length, 'local search still answers from the files');
  assert.equal((await app.call('GET', `/api/rows/resources/${up.body.id || up.body.resource?.id || up.body[0]?.id}`)).status, 200);
  await app.stop(); await google.close(); await g.close();
});
