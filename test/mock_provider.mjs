// Starts the scripted MOCK provider (test/helpers.mjs) for browser walkthroughs. Not a model: fixed, labelled test answers.
// Usage: node test/mock_provider.mjs <port>
import http from 'node:http';
import { mockProviders, goodModel } from './helpers.mjs';
const m = await mockProviders((kind, ctx) => kind === 'grade' && /לא יודע/.test(ctx.user)
  ? { verdict: 'incorrect', feedback: 'עדיין לא: חסר ההבדל בין שינוי ערך לבין קישור קבוע.', misconceptions: ['const = ערך שלא משתנה בכלל'], citations: [1], question_problem: '' }
  : goodModel(kind, ctx));
// Re-expose on a fixed port so the server can be pointed at it with SMARTO_<ID>_BASE.
const port = Number(process.argv[2] || 4397);
http.createServer((req, res) => { const p = http.request(m.url + req.url, { method: req.method, headers: req.headers }, r => { res.writeHead(r.statusCode, r.headers); r.pipe(res); }); req.pipe(p); })
  .listen(port, '127.0.0.1', () => console.log('mock provider on', port));
