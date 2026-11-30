// Shared test helpers: a Smarto server on throwaway data, and a MOCK provider server that speaks the three official API shapes.
// Mock responses are scripted test fixtures. They test Smarto's pipeline (validation, grounding, scope, grading rules), not model quality.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createApp } from '../server/app.js';

export const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'smarto-test-'));
export const H = { 'x-smarto': '1' };

export async function start(dataDir = tmp(), opts = {}) {
  const app = createApp({ dataDir, port: 0, ...opts });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (method, url, body, headers = {}, signal) => {
    const raw = body instanceof Buffer;
    const res = await fetch(base + url, { method, signal, headers: { ...H, ...(raw ? {} : { 'Content-Type': 'application/json' }), ...headers }, body: body == null ? undefined : raw ? body : JSON.stringify(body) });
    const type = res.headers.get('content-type') || '';
    return { status: res.status, headers: res.headers, body: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
  };
  const upload = (name, data, q = {}) => call('POST', `/api/upload?${new URLSearchParams({ name, ...q })}`, Buffer.from(data));
  // Wait until no job is queued or running.
  const idle = async (ms = 8000) => { const t = Date.now(); for (;;) { const j = (await call('GET', '/api/jobs')).body; if (!j.some(x => ['queued', 'running'].includes(x.status))) return j; if (Date.now() - t > ms) throw new Error('jobs did not finish'); await new Promise(r => setTimeout(r, 40)); } };
  return { ...app, dataDir, base, call, upload, idle, stop: () => new Promise(r => app.server.close(r)) };
}

const schemaKind = s => { const p = s?.properties || {}; return p.question ? 'teach' : p.verdict ? 'grade' : p.hint ? 'hint' : p.grounded ? 'review' : p.body_md ? 'summary' : p.quotes ? 'ask' : p.material_type ? 'classify' : 'text'; };
// script(kind, ctx) → model JSON object, or { __status, __body } to fail. ctx = { provider, user, system, n }.
export async function mockProviders(script) {
  const calls = [];
  const fail = new Map(); // provider -> remaining forced failures
  const server = http.createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    const provider = req.url.startsWith('/v1/responses') || req.url.startsWith('/v1/audio') ? 'openai' : req.url.startsWith('/v1/messages') ? 'anthropic' : req.url.includes('generateContent') ? 'gemini' : req.url.includes('/v1beta/models') ? 'gemini' : req.headers['x-api-key'] ? 'anthropic' : 'openai';
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.method === 'GET') { calls.push({ provider, url: req.url, headers: req.headers, kind: 'models' }); return send(200, provider === 'gemini' ? { models: [{ name: 'models/gemini-3.8-flash' }] } : { data: [{ id: 'gpt-6.2-sol' }, { id: 'claude-opus-5-5' }] }); }
    if (req.url.startsWith('/v1/audio')) { calls.push({ provider, url: req.url, headers: req.headers, kind: 'transcribe' }); return send(200, { segments: [{ start: 0, end: 4, text: 'שלום, היום נלמד על משתנים.' }, { start: 70, end: 75, text: 'let מאפשר לשנות ערך.' }] }); }
    const j = JSON.parse(body || '{}');
    const schema = j.text?.format?.schema || j.output_config?.format?.schema || j.generationConfig?.responseJsonSchema;
    const system = j.instructions || j.system || j.systemInstruction?.parts?.[0]?.text || '';
    const user = j.input || j.messages?.[0]?.content || j.contents?.[0]?.parts?.[0]?.text || '';
    const kind = schemaKind(schema);
    const c = { provider, kind, url: req.url, headers: req.headers, body: j, system, user };
    calls.push(c);
    if ((fail.get(provider) || 0) > 0) { fail.set(provider, fail.get(provider) - 1); return send(500, { error: { message: 'mock outage' } }); }
    const out = await script(kind, { provider, user, system, n: calls.filter(x => x.kind === kind).length, req, res });
    if (out?.__hang) return; // never answers (cancellation tests)
    if (out?.__status) return send(out.__status, out.__body || { error: { message: 'mock error' } });
    const text = JSON.stringify(out);
    const usage = { input: 1000, output: 200 };
    if (provider === 'openai') return send(200, { output: [{ type: 'message', content: [{ type: 'output_text', text }] }], usage: { input_tokens: usage.input, output_tokens: usage.output } });
    if (provider === 'anthropic') return send(200, { content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: usage.input, output_tokens: usage.output } });
    return send(200, { candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: usage.input, candidatesTokenCount: usage.output } });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { url, calls, failNext: (p, n) => fail.set(p, n), bases: { openai: url, anthropic: url, gemini: url }, close: () => new Promise(r => { server.close(r); server.closeAllConnections(); }) };
}

// Configure a provider on a running app: key, consent, primary.
export async function useProvider(app, id, { primary = true, consent = true } = {}) {
  await app.call('PUT', `/api/ai/key/${id}`, { key: `test-key-${id}-SECRET123456` });
  if (consent) await app.call('PUT', `/api/settings/ai.${id}.consent`, { value: '1' });
  if (primary) await app.call('PUT', '/api/settings/ai.primary', { value: id });
}

// Default scripted "model": grounded answers that cite [S1].
export const goodModel = (kind, { n }) => ({
  teach: { no_source: false, explanation: 'משתנה הוא שם לערך. let מאפשר לשנות אותו.', explanation_citations: [1], enrichment: false,
    question: { format: 'short', prompt: `שאלה ${n}: מה ההבדל בין let ל-const?`, choices: [], answer_key: 'let אפשר לשנות, const לא', accepted_answers: [], rubric: 'להזכיר ששינוי ערך אפשרי רק ב-let', answer_explanation: 'const נועל את הקישור לערך.', code: '', difficulty: 1, skill: 'משתנים' },
    question_citations: [1], next_step: 'תרגול נוסף' },
  grade: { verdict: 'correct', feedback: 'נכון ומדויק.', misconceptions: [], citations: [1], question_problem: '' },
  hint: { hint: 'חשבו מה קורה כשמנסים לשנות ערך.', citations: [1] },
  review: { grounded: true, answer_correct: true, ambiguous: false, issues: [] },
  summary: { no_source: false, body_md: '- משתנה שומר ערך [S1]\n- טענה בלי מקור אמיתי [S9]', contradictions: [] },
}[kind]);
