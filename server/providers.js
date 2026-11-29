// AI providers over plain HTTPS (fetch). Official APIs only: OpenAI Responses API, Anthropic Messages API, Gemini generateContent.
// Docs verified 2026-11-29 (see docs/providers.md). No consumer-subscription access, no browser cookies, no scraping.
// Keys: <data>/secrets.json or env vars. Never in the database, never returned by the API, never logged, never in backups.
import fs from 'node:fs';
import path from 'node:path';

export const PROVIDERS = {
  openai: { label: 'OpenAI', env: 'OPENAI_API_KEY', base: 'https://api.openai.com', model: 'gpt-6.2-sol', models: ['gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna'], transcribe: true, prices: {}, priceSource: '' },
  anthropic: { label: 'Anthropic Claude', env: 'ANTHROPIC_API_KEY', base: 'https://api.anthropic.com', model: 'claude-opus-5-5', models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'], transcribe: false,
    // USD per 1M tokens [input, output], from Anthropic's model table (cached 2026-11-03). Verify on the pricing page before relying on it.
    prices: { 'claude-opus-5-5': [4, 20], 'claude-sonnet-5-5': [2, 10], 'claude-haiku-5-5': [0.1, 0.5], 'claude-fable-5-2': [8, 40] }, priceSource: 'טבלת המודלים של Anthropic (נשמרה 2026-11-03)' },
  gemini: { label: 'Google Gemini', env: 'GEMINI_API_KEY', base: 'https://generativelanguage.googleapis.com', model: 'gemini-3.8-flash', models: ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-4-carbon', 'gemini-3.1-pro-preview'], transcribe: false, prices: {}, priceSource: '' },
};
const FALLBACK_MODELS = new Set(['claude-opus-5-5', 'claude-fable-5-2', 'claude-sonnet-5-5']);

export class ProviderError extends Error {
  constructor(message, { status = 502, code = 'provider_error', retryable = false } = {}) { super(message); this.status = status; this.code = code; this.retryable = retryable; this.extra = { code }; }
}
// Anything that looks like a key is masked before text leaves this module.
export const redact = (s, keys = []) => { let t = String(s ?? ''); for (const k of keys) if (k && k.length > 6) t = t.split(k).join('••••'); return t.replace(/\b(sk-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{10,})/g, '••••'); };

export function secretsStore(dataDir) {
  const file = path.join(dataDir, 'secrets.json');
  const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } };
  return {
    file,
    key: id => process.env[`SMARTO_${id.toUpperCase()}_KEY`] || read()[id]?.key || process.env[PROVIDERS[id].env] || '',
    source: id => process.env[`SMARTO_${id.toUpperCase()}_KEY`] || process.env[PROVIDERS[id].env] ? 'env' : read()[id]?.key ? 'file' : '',
    set(id, key) { const all = read(); if (key) all[id] = { key: String(key).trim(), saved_at: new Date().toISOString() }; else delete all[id]; fs.writeFileSync(file, JSON.stringify(all, null, 2), { mode: 0o600 }); },
    all: () => Object.keys(PROVIDERS).map(id => read()[id]?.key).filter(Boolean),
  };
}

// ---- adapters: build request, parse response. Pure, so tests can check shapes. ----
const adapters = {
  openai: {
    gen: ({ base, key, model, system, user, schema, maxTokens }) => ({ url: `${base}/v1/responses`, headers: { Authorization: `Bearer ${key}` },
      body: { model, instructions: system, input: user, max_output_tokens: maxTokens, ...(schema ? { text: { format: { type: 'json_schema', name: 'smarto_output', schema, strict: true } } } : {}) } }),
    parse: d => ({ text: (d.output || []).filter(o => o.type === 'message').flatMap(o => o.content || []).filter(c => c.type === 'output_text').map(c => c.text).join(''),
      input: d.usage?.input_tokens || 0, output: d.usage?.output_tokens || 0, refused: (d.output || []).some(o => (o.content || []).some(c => c.type === 'refusal')) }),
    test: ({ base, key }) => ({ url: `${base}/v1/models`, headers: { Authorization: `Bearer ${key}` } }),
  },
  anthropic: {
    gen: ({ base, key, model, system, user, schema, maxTokens }) => ({ url: `${base}/v1/messages`,
      headers: { 'x-api-key': key, 'anthropic-version': '2026-10-21', ...(FALLBACK_MODELS.has(model) ? { 'anthropic-beta': 'server-side-fallback-2026-07-01' } : {}) },
      body: { model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }], ...(schema ? { output_config: { format: { type: 'json_schema', schema } } } : {}), ...(FALLBACK_MODELS.has(model) ? { fallbacks: 'default' } : {}) } }),
    parse: d => ({ text: (d.content || []).filter(c => c.type === 'text').map(c => c.text).join(''), input: d.usage?.input_tokens || 0, output: d.usage?.output_tokens || 0, refused: d.stop_reason === 'refusal', truncated: d.stop_reason === 'max_tokens' }),
    test: ({ base, key }) => ({ url: `${base}/v1/models`, headers: { 'x-api-key': key, 'anthropic-version': '2026-10-21' } }),
  },
  gemini: {
    gen: ({ base, key, model, system, user, schema, maxTokens }) => ({ url: `${base}/v1beta/models/${encodeURIComponent(model)}:generateContent`, headers: { 'x-goog-api-key': key },
      body: { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: user }] }], generationConfig: { maxOutputTokens: maxTokens, ...(schema ? { responseMimeType: 'application/json', responseJsonSchema: schema } : {}) } } }),
    parse: d => ({ text: (d.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join(''), input: d.usageMetadata?.promptTokenCount || 0,
      output: (d.usageMetadata?.candidatesTokenCount || 0) + (d.usageMetadata?.thoughtsTokenCount || 0), refused: d.candidates?.[0]?.finishReason === 'SAFETY' || !!d.promptFeedback?.blockReason, truncated: d.candidates?.[0]?.finishReason === 'MAX_TOKENS' }),
    test: ({ base, key }) => ({ url: `${base}/v1beta/models`, headers: { 'x-goog-api-key': key } }),
  },
};
export const _adapters = adapters;

export function createProviders({ dataDir, settings, run, one, now, fetchImpl = globalThis.fetch, bases = {} }) {
  const secrets = secretsStore(dataDir);
  // Base URL is never read from the database: a restored or imported database must not be able to redirect a key elsewhere.
  const cfg = id => ({ base: bases[id] || process.env[`SMARTO_${id.toUpperCase()}_BASE`] || PROVIDERS[id].base, model: settings(`ai.${id}.model`) || PROVIDERS[id].model, key: secrets.key(id) });
  const price = (id, model) => {
    const user = [settings(`ai.${id}.price_in`), settings(`ai.${id}.price_out`)].map(Number);
    if (user.every(n => Number.isFinite(n) && n > 0)) return { in: user[0], out: user[1], source: 'הוזן על ידיך' };
    const p = PROVIDERS[id].prices[model]; return p ? { in: p[0], out: p[1], source: PROVIDERS[id].priceSource } : null;
  };
  const monthStart = () => new Date().toISOString().slice(0, 7) + '-01';
  function spend() {
    const r = one("SELECT COALESCE(SUM(cost_usd),0) usd, COALESCE(SUM(input_tokens+output_tokens),0) tokens, SUM(CASE WHEN cost_usd IS NULL AND status='ok' THEN 1 ELSE 0 END) unknown, COUNT(*) calls FROM usage WHERE created_at>=?", monthStart());
    return { usd: Math.round(r.usd * 10000) / 10000, tokens: r.tokens, unknown_cost_calls: r.unknown || 0, calls: r.calls };
  }
  function checkBudget(sessionId) {
    const s = spend();
    const usd = Number(settings('ai.budget.monthly_usd')), tok = Number(settings('ai.budget.monthly_tokens')), per = Number(settings('ai.budget.session_calls') || 40);
    if (usd > 0 && s.usd >= usd) throw new ProviderError(`הגעת לתקציב החודשי ($${usd}). אפשר לשנות בהגדרות → AI.`, { status: 402, code: 'budget' });
    if (tok > 0 && s.tokens >= tok) throw new ProviderError(`הגעת למכסת הטוקנים החודשית (${tok}).`, { status: 402, code: 'budget' });
    if (sessionId && per > 0 && one('SELECT COUNT(*) n FROM usage WHERE session_id=?', sessionId).n >= per) throw new ProviderError(`הגעת למספר הקריאות המרבי לשיעור אחד (${per}).`, { status: 402, code: 'budget' });
  }
  const status = () => Object.entries(PROVIDERS).map(([id, p]) => {
    const c = cfg(id), k = c.key;
    return { id, label: p.label, configured: !!k, key_hint: k ? '…' + k.slice(-4) : '', key_source: secrets.source(id), model: c.model, models: p.models, custom_base: c.base !== p.base,
      transcribe: p.transcribe, price: price(id, c.model), consent: settings(`ai.${id}.consent`) === '1' };
  });

  async function call(id, req, { signal, timeoutMs = 90000, retries = 2 } = {}) {
    const keys = secrets.all();
    for (let attempt = 0; ; attempt++) {
      const ctl = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)].filter(Boolean));
      let res;
      try {
        res = await fetchImpl(req.url, { method: req.body || req.form ? 'POST' : 'GET', headers: { ...(req.body ? { 'Content-Type': 'application/json' } : {}), ...req.headers }, body: req.form || (req.body ? JSON.stringify(req.body) : undefined), signal: ctl });
      } catch (e) {
        if (signal?.aborted) throw new ProviderError('בוטל', { status: 499, code: 'cancelled' });
        const timeout = e.name === 'TimeoutError';
        if (attempt < retries) { await sleep(1000 * 3 ** attempt, signal); continue; }
        throw new ProviderError(timeout ? 'הספק לא ענה בזמן' : 'אין חיבור לספק: ' + redact(e.message, keys), { code: timeout ? 'timeout' : 'network', retryable: true });
      }
      const text = await res.text();
      let data; try { data = JSON.parse(text); } catch { data = null; }
      if (res.ok) return data;
      const msg = redact(data?.error?.message || data?.error || text.slice(0, 200), keys);
      const retryable = res.status === 429 || res.status >= 500;
      if (retryable && attempt < retries) { await sleep(Math.min(10000, (Number(res.headers.get('retry-after')) || 1 * 3 ** attempt) * 1000), signal); continue; }
      const code = res.status === 401 || res.status === 403 ? 'auth' : res.status === 404 ? 'model' : res.status === 429 ? 'rate_limit' : 'provider_error';
      const he = { auth: 'המפתח נדחה (401/403). בדקו שהמפתח נכון ושיש חיוב פעיל ב-API.', model: 'המודל לא נמצא או לא זמין לחשבון שלכם (404).', rate_limit: 'הספק מגביל קצב (429). נסו שוב בעוד רגע.' }[code];
      throw new ProviderError(`${he || 'שגיאה מהספק'} ${msg ? '· ' + msg : ''}`.trim(), { status: res.status === 401 || res.status === 403 ? 401 : 502, code, retryable });
    }
  }
  const sleep = (ms, signal) => new Promise((r, j) => { const t = setTimeout(r, ms); signal?.addEventListener('abort', () => { clearTimeout(t); j(new ProviderError('בוטל', { status: 499, code: 'cancelled' })); }, { once: true }); });

  // One structured generation. Records usage (also failures) with a plain-language summary of what was sent.
  async function generate(id, { system, user, schema, maxTokens = 4000, signal, purpose = '', sessionId = null, shared = '' }) {
    if (!PROVIDERS[id]) throw new ProviderError('ספק לא מוכר', { status: 400, code: 'unknown' });
    const c = cfg(id);
    if (!c.key) throw new ProviderError(`לא הוגדר מפתח API ל-${PROVIDERS[id].label}. הגדרות → AI.`, { status: 400, code: 'no_key' });
    if (settings(`ai.${id}.consent`) !== '1') throw new ProviderError(`עוד לא אישרת שליחת תוכן ל-${PROVIDERS[id].label}. הגדרות → AI.`, { status: 403, code: 'consent' });
    checkBudget(sessionId);
    const req = adapters[id].gen({ ...c, system, user, schema, maxTokens });
    const log = (o) => run('INSERT INTO usage (provider, model, purpose, session_id, input_tokens, output_tokens, cost_usd, status, error, shared_summary, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      id, c.model, purpose, sessionId, o.input || 0, o.output || 0, o.cost ?? null, o.status, o.error || '', shared, now());
    let data;
    try { data = await call(id, req, { signal }); }
    catch (e) { log({ status: e.code === 'cancelled' ? 'cancelled' : 'error', error: e.message }); throw e; }
    const out = adapters[id].parse(data);
    const p = price(id, c.model);
    const cost = p ? (out.input * p.in + out.output * p.out) / 1e6 : null;
    log({ ...out, cost, status: out.refused ? 'refused' : 'ok' });
    if (out.refused) throw new ProviderError('הספק סירב לבקשה.', { code: 'refused' });
    if (out.truncated) throw new ProviderError('התשובה נקטעה (מגבלת אורך).', { code: 'truncated', retryable: true });
    let json = null;
    if (schema) { try { json = JSON.parse(out.text); } catch { throw new ProviderError('הספק החזיר תשובה שאינה JSON תקין.', { code: 'bad_output', retryable: true }); } }
    return { text: out.text, json, model: c.model, provider: id, usage: { input: out.input, output: out.output, cost_usd: cost } };
  }

  async function test(id) {
    const c = cfg(id);
    if (!c.key) return { ok: false, code: 'no_key', message: 'אין מפתח' };
    try {
      const d = await call(id, adapters[id].test(c), { retries: 0, timeoutMs: 15000 });
      const ids = (d?.data || d?.models || []).map(m => String(m.id || m.name || '').replace(/^models\//, ''));
      const has = ids.includes(c.model);
      return { ok: true, model: c.model, model_listed: ids.length ? has : null, message: ids.length && !has ? `החיבור עובד, אבל המודל ${c.model} לא מופיע ברשימת המודלים של החשבון.` : 'החיבור עובד.' };
    } catch (e) { return { ok: false, code: e.code, message: e.message }; }
  }

  // OpenAI transcription with timestamped segments (whisper-1 + verbose_json; deprecated by OpenAI for 2027-02-26).
  async function transcribe(buf, name, { signal, language = 'he', purpose = 'transcribe' } = {}) {
    const id = 'openai', c = cfg(id);
    if (!c.key) throw new ProviderError('תמלול צריך מפתח OpenAI.', { status: 400, code: 'no_key' });
    if (settings('ai.openai.consent') !== '1') throw new ProviderError('עוד לא אישרת שליחת הקלטות ל-OpenAI.', { status: 403, code: 'consent' });
    if (buf.length > 25 * 1048576) throw new ProviderError('קובץ אודיו מעל 25MB. צריך ffmpeg כדי לפצל.', { status: 413, code: 'too_large' });
    checkBudget(null);
    const form = new FormData();
    form.append('file', new Blob([buf]), name); form.append('model', 'whisper-1'); form.append('response_format', 'verbose_json'); form.append('timestamp_granularities[]', 'segment'); if (language) form.append('language', language);
    const t0 = now();
    try {
      const d = await call(id, { url: `${c.base}/v1/audio/transcriptions`, headers: { Authorization: `Bearer ${c.key}` }, form }, { signal, timeoutMs: 15 * 60000, retries: 1 });
      run('INSERT INTO usage (provider, model, purpose, status, shared_summary, created_at) VALUES (?,?,?,?,?,?)', id, 'whisper-1', purpose, 'ok', `קובץ אודיו: ${name}`, t0);
      return (d.segments || []).map(s => ({ start: s.start, end: s.end, text: String(s.text || '').trim() }));
    } catch (e) { run('INSERT INTO usage (provider, model, purpose, status, error, shared_summary, created_at) VALUES (?,?,?,?,?,?,?)', id, 'whisper-1', purpose, 'error', e.message, `קובץ אודיו: ${name}`, t0); throw e; }
  }

  return { secrets, status, generate, test, transcribe, spend, price, primary: () => { const p = settings('ai.primary'); return p && secrets.key(p) ? p : null; } };
}
