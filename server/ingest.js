// Turns a stored file into located chunks (page, slide, section, sheet range, timestamp) plus an honest coverage report.
// Chunks are what the tutor cites; a chunk's blob_sha is the source version.
// Bump EXTRACTOR_VERSION when chunking changes, so unchanged files are reprocessed once (and only once).
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { readZip } from './zip.js';
import { extOf, htmlToText } from './extract.js';

export const EXTRACTOR_VERSION = 1;
const CHUNK_CHARS = 1400;
export const AUDIO = new Set(['mp3', 'm4a', 'wav', 'ogg', 'flac', 'webm', 'mpga', 'mpeg']);
export const VIDEO = new Set(['mp4', 'mov', 'mkv', 'avi']);
export const SUBS = new Set(['vtt', 'srt']);

const ent = s => s.replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos|nbsp);/gi, (m, e) => { const k = e.toLowerCase(); if (k[0] === '#') return String.fromCodePoint(k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10)); return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }[k]; });
const texts = (xml, tag) => [...xml.matchAll(new RegExp(`<${tag}(?: [^>]*)?>([^<]*)</${tag}>`, 'g'))].map(m => ent(m[1]));
const paras = xml => xml.split(/<a:p>|<a:p /).slice(1).map(p => texts(p, 'a:t').join('')).filter(t => t.trim());
const num = n => parseInt(/(\d+)\.xml$/.exec(n)[1]);

// ---- external tools (optional) ----
const which = cmd => { try { const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { encoding: 'utf8', timeout: 3000 }); return r.status === 0 ? r.stdout.split(/\r?\n/)[0].trim() : null; } catch { return null; } };
let toolCache = null;
// Windows: tools are often installed but not on PATH. Look in the usual install folders too (Git for Windows ships pdftotext).
const WIN_DIRS = () => process.platform !== 'win32' ? [] : [
  path.join(process.env.ProgramFiles || 'C:\Program Files', 'Git', 'mingw64', 'bin'),
  path.join(process.env.ProgramFiles || 'C:\Program Files', 'Tesseract-OCR'),
  path.join(process.env.ProgramFiles || 'C:\Program Files', 'poppler', 'Library', 'bin'),
  path.join(process.env.ProgramFiles || 'C:\Program Files', 'ffmpeg', 'bin'),
  path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Tesseract-OCR'),
];
const find = name => which(name) || WIN_DIRS().map(d => path.join(d, name + '.exe')).find(f => { try { return fs.statSync(f).isFile(); } catch { return false; } }) || null;
export function tools(env = process.env) {
  toolCache ??= {
    pdftotext: env.SMARTO_PDFTOTEXT || find('pdftotext'),
    pdftoppm: env.SMARTO_PDFTOPPM || find('pdftoppm'),
    tesseract: env.SMARTO_TESSERACT || find('tesseract'),
    ffmpeg: env.SMARTO_FFMPEG || find('ffmpeg'),
  };
  return toolCache;
}
export const resetTools = () => { toolCache = null; };
const run = (cmd, args, { signal, timeout = 120000 } = {}) => new Promise((resolve, reject) => {
  const p = spawn(cmd, args, { signal, windowsHide: true });
  const out = [], err = [];
  const t = setTimeout(() => p.kill(), timeout);
  p.stdout.on('data', c => out.push(c)); p.stderr.on('data', c => err.push(c));
  p.on('error', e => { clearTimeout(t); reject(e); });
  p.on('close', code => { clearTimeout(t); code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`${cmd} exited ${code}: ${Buffer.concat(err).toString().slice(0, 300)}`)); });
});

// Split long text into pieces at paragraph boundaries; every piece keeps the parent location.
function pieces(text) {
  const out = []; let cur = '';
  for (const p of text.split(/\n+/)) { if (cur && cur.length + p.length > CHUNK_CHARS) { out.push(cur); cur = ''; } cur += (cur ? '\n' : '') + p; }
  if (cur.trim()) out.push(cur);
  return out;
}
const chunk = (loc_type, loc, text, extra = {}) => pieces(text).map((t, i, all) => ({ loc_type, loc: all.length > 1 ? `${loc} (${i + 1}/${all.length})` : loc, text: t, heading: extra.heading || '', loc_json: extra.json || {} }));

// ---- per format ----
async function pdf(file, ctx) {
  const t = tools();
  if (!t.pdftotext) return { chunks: [], coverage: { status: 'needs_tool', tool: 'pdftotext', note: 'כדי לקרוא PDF צריך את Poppler (pdftotext). ראו README → פורמטים.' } };
  ctx.progress(0.1, 'קורא PDF');
  const txt = (await run(t.pdftotext, ['-enc', 'UTF-8', file, '-'], { signal: ctx.signal })).toString('utf8');
  const pages = txt.split('\f'); if (pages.at(-1).trim() === '') pages.pop();
  const chunks = [], empty = [];
  for (let i = 0; i < pages.length; i++) {
    const clean = pages[i].replace(/[‎‏‪-‮]/g, '').replace(/[ \t]+/g, ' ').trim();
    if (clean.replace(/\s/g, '').length < 25) { empty.push(i + 1); continue; }
    chunks.push(...chunk('page', `עמוד ${i + 1}`, clean, { json: { page: i + 1 } }));
  }
  const warnings = [];
  let ocr = 0;
  if (empty.length && t.tesseract && t.pdftoppm && ctx.options.ocr !== false) {
    for (const [k, pg] of empty.entries()) {
      if (ctx.signal.aborted) throw new Error('cancelled');
      ctx.progress(0.3 + 0.6 * k / empty.length, `OCR עמוד ${pg}`);
      try {
        const png = await run(t.pdftoppm, ['-f', String(pg), '-l', String(pg), '-r', '200', '-png', file, '-'], { signal: ctx.signal });
        const tmp = `${ctx.tmpBase}-p${pg}.png`; fs.writeFileSync(tmp, png);
        try { const o = (await run(t.tesseract, [tmp, '-', '-l', ctx.options.ocrLang || 'heb+eng'], { signal: ctx.signal })).toString('utf8').trim(); if (o) { chunks.push(...chunk('page', `עמוד ${pg} (OCR)`, o, { json: { page: pg, ocr: true } })); ocr++; } }
        finally { fs.rmSync(tmp, { force: true }); }
      } catch (e) { warnings.push(`OCR נכשל בעמוד ${pg}: ${e.message}`); }
    }
  }
  const noText = empty.length - ocr;
  if (noText) warnings.push(`${noText} מתוך ${pages.length} עמודים בלי טקסט שאפשר לקרוא (סריקה, תמונה או תרשים).${t.tesseract ? '' : ' OCR לא מוגדר.'}`);
  warnings.push('טקסט מ-PDF עשוי לאבד סדר בטבלאות ובכיווניות עברית/אנגלית. כדאי לבדוק בתצוגה המקדימה.');
  return { chunks, coverage: { status: chunks.length ? (noText ? 'partial' : 'ok') : 'empty', units: pages.length, unit: 'עמודים', covered: pages.length - noText, ocr_pages: ocr, warnings } };
}

function pptx(file) {
  const z = readZip(file, { budget: 96 * 1048576 });
  try {
    const slides = z.names.filter(n => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => num(a) - num(b));
    const chunks = []; let notesCount = 0, visualOnly = 0;
    slides.forEach((n, i) => {
      const xml = z.read(n).toString('utf8');
      const titleSp = xml.split('<p:sp>').find(sp => /type="(?:ctrTitle|title)"/.test(sp));
      const titleText = titleSp ? paras(titleSp).join(' ') : '';
      const body = paras(xml);
      const pics = (xml.match(/<p:pic>/g) || []).length;
      // speaker notes: slide rels → notesSlide
      const rels = z.read(`ppt/slides/_rels/slide${num(n)}.xml.rels`)?.toString('utf8') || '';
      const notesTarget = /Target="\.\.\/notesSlides\/(notesSlide\d+\.xml)"/.exec(rels)?.[1];
      const notes = notesTarget ? paras(z.read(`ppt/notesSlides/${notesTarget}`)?.toString('utf8') || '').filter(t => !/^\d+$/.test(t.trim())) : [];
      if (notes.length) notesCount++;
      const text = [body.join('\n'), notes.length ? `הערות דובר:\n${notes.join('\n')}` : ''].filter(Boolean).join('\n\n');
      if (!body.length && pics) visualOnly++;
      if (text.trim()) chunks.push(...chunk('slide', `שקופית ${i + 1}`, text, { heading: titleText || body[0] || '', json: { slide: i + 1, images: pics, notes: notes.length > 0 } }));
    });
    const warnings = [];
    if (visualOnly) warnings.push(`${visualOnly} שקופיות עם תמונות בלבד: התוכן החזותי לא נקרא.`);
    return { chunks, coverage: { status: chunks.length ? (visualOnly ? 'partial' : 'ok') : 'empty', units: slides.length, unit: 'שקופיות', covered: slides.length - visualOnly, notes_slides: notesCount, warnings } };
  } finally { z.close(); }
}

function docx(file) {
  const z = readZip(file, { budget: 96 * 1048576 });
  try {
    const xml = z.read('word/document.xml')?.toString('utf8') || '';
    const ps = xml.split(/<w:p[ >]/).slice(1).map(p => ({ style: /<w:pStyle w:val="([^"]+)"/.exec(p)?.[1] || '', text: p.replace(/<w:tab\/>/g, '<w:t>\t</w:t>').match(/<w:t(?: [^>]*)?>[^<]*<\/w:t>/g)?.map(t => ent(t.replace(/<[^>]+>/g, ''))).join('') || '' })).filter(p => p.text.trim());
    const sections = []; let cur = { heading: '', lines: [] };
    for (const p of ps) { if (/^(Heading|Title|\d)/i.test(p.style) || /כותרת/.test(p.style)) { if (cur.lines.length || cur.heading) sections.push(cur); cur = { heading: p.text.trim(), lines: [] }; } else cur.lines.push(p.text); }
    sections.push(cur);
    const chunks = sections.filter(s => s.heading || s.lines.length).flatMap((s, i) => chunk('section', s.heading ? `סעיף: ${s.heading.slice(0, 60)}` : `קטע ${i + 1}`, [s.heading, ...s.lines].filter(Boolean).join('\n'), { heading: s.heading, json: { section: i + 1 } }));
    const images = z.names.filter(n => /^word\/media\//.test(n)).length;
    return { chunks, coverage: { status: chunks.length ? 'ok' : 'empty', units: sections.length, unit: 'סעיפים', covered: sections.length, warnings: images ? [`${images} תמונות במסמך לא נקראו.`] : [] } };
  } finally { z.close(); }
}

const colName = i => { let s = ''; for (i++; i; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + (i - 1) % 26) + s; return s; };
function xlsx(file) {
  const z = readZip(file, { budget: 96 * 1048576 });
  try {
    const shared = (z.read('xl/sharedStrings.xml')?.toString('utf8') || '').split(/<si>/).slice(1).map(si => texts(si, 't').join(''));
    const wb = z.read('xl/workbook.xml')?.toString('utf8') || '';
    const rels = z.read('xl/_rels/workbook.xml.rels')?.toString('utf8') || '';
    const target = Object.fromEntries([...rels.matchAll(/<Relationship [^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)].map(m => [m[1], m[2].replace(/^\/?xl\//, '').replace(/^\//, '')]));
    // Sheet order and files from the workbook relations; files without relations fall back to sheetN.xml order.
    const sheets = [...wb.matchAll(/<sheet [^>]*?\/?>/g)].map((m, i) => { const name = /name="([^"]*)"/.exec(m[0])?.[1] || `גיליון ${i + 1}`, rid = /r:id="([^"]+)"/.exec(m[0])?.[1]; return { name: ent(name), file: rid && target[rid] ? 'xl/' + target[rid] : `xl/worksheets/sheet${i + 1}.xml` }; });
    const chunks = []; let formulas = 0;
    for (const sh of sheets) {
      const xml = z.read(sh.file)?.toString('utf8'); if (!xml) continue;
      const lines = []; let first = null, last = null;
      for (const rm of xml.matchAll(/<row[^>]*r="(\d+)"[^>]*>([\s\S]*?)<\/row>/g)) {
        if (lines.length >= 400) break;
        const cells = [];
        for (const cm of rm[2].matchAll(/<c r="([A-Z]+)(\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
          const type = /t="(\w+)"/.exec(cm[3])?.[1], v = /<v>([^<]*)<\/v>/.exec(cm[4] || '')?.[1], f = /<f[^>]*>([^<]*)<\/f>/.exec(cm[4] || '')?.[1];
          const val = type === 's' ? shared[+v] ?? '' : type === 'inlineStr' ? texts(cm[4] || '', 't').join('') : ent(v ?? '');
          if (!val && !f) continue;
          if (f) formulas++;
          cells.push(`${cm[1]}${cm[2]}=${val}${f ? ` [נוסחה: =${ent(f)}]` : ''}`);
          first ??= `${cm[1]}${cm[2]}`; last = `${cm[1]}${cm[2]}`;
        }
        if (cells.length) lines.push(cells.join(' | '));
      }
      // ~30 rows per chunk so a citation points at a usable range
      for (let i = 0; i < lines.length; i += 30) {
        const block = lines.slice(i, i + 30);
        const a = /^([A-Z]+\d+)=/.exec(block[0])?.[1], b = /([A-Z]+\d+)=[^|]*$/.exec(block.at(-1))?.[1];
        chunks.push({ loc_type: 'sheet', loc: `${sh.name}!${a}:${b}`, text: `גיליון ${sh.name}\n${block.join('\n')}`, heading: sh.name, loc_json: { sheet: sh.name, range: `${a}:${b}` } });
      }
    }
    return { chunks, coverage: { status: chunks.length ? 'ok' : 'empty', units: sheets.length, unit: 'גיליונות', covered: sheets.length, formulas, warnings: ['תרשימים, עיצוב מותנה וטבלאות ציר לא נקראים; ערכי נוסחאות הם הערכים השמורים בקובץ.'] } };
  } finally { z.close(); }
}

function html(buf) {
  const src = buf.toString('utf8').replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ');
  const parts = src.split(/(?=<h[1-3][^>]*>)/i);
  const chunks = parts.flatMap((p, i) => {
    const h = /<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i.exec(p)?.[1];
    const heading = h ? htmlToText(h) : '';
    const text = htmlToText(p);
    return text.trim() ? chunk('section', heading ? `סעיף: ${heading.slice(0, 60)}` : `קטע ${i + 1}`, text, { heading, json: { section: i + 1 } }) : [];
  });
  return { chunks, coverage: { status: chunks.length ? 'ok' : 'empty', units: parts.length, unit: 'סעיפים', covered: chunks.length ? parts.length : 0, warnings: /<img|<svg|<canvas/i.test(src) ? ['תמונות ותרשימים בדף לא נקראו.'] : [] } };
}

function markdown(text) {
  const parts = text.split(/(?=^#{1,3} )/m);
  const chunks = parts.flatMap((p, i) => { const heading = /^#{1,3} (.+)$/m.exec(p)?.[1]?.trim() || ''; return p.trim() ? chunk('section', heading ? `סעיף: ${heading.slice(0, 60)}` : `קטע ${i + 1}`, p.trim(), { heading, json: { section: i + 1 } }) : []; });
  return { chunks, coverage: { status: chunks.length ? 'ok' : 'empty', units: parts.length, unit: 'סעיפים', covered: parts.length, warnings: [] } };
}

const ts = s => { const m = /(?:(\d+):)?(\d+):(\d+)(?:[.,](\d+))?/.exec(s); return m ? (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]) + (+(m[4] || 0)) / 1000 : 0; };
export const fmtTime = sec => { sec = Math.max(0, Math.floor(sec)); const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = sec % 60; return `${h ? h + ':' : ''}${String(m).padStart(h ? 2 : 1, '0')}:${String(s).padStart(2, '0')}`; };
// VTT/SRT → [{start, end, text}]
export function parseSubtitles(text) {
  return text.replace(/\r/g, '').split(/\n\n+/).map(b => {
    const lines = b.split('\n'); const i = lines.findIndex(l => l.includes('-->')); if (i < 0) return null;
    const [a, z] = lines[i].split('-->');
    return { start: ts(a), end: ts(z), text: lines.slice(i + 1).join(' ').replace(/<[^>]+>/g, '').trim() };
  }).filter(s => s && s.text);
}
// Timed segments → ~1 minute chunks with timestamp locations. Coverage is always marked audio-only.
export function segmentsToChunks(segs, { source = 'transcript' } = {}) {
  const chunks = []; let cur = null;
  for (const s of segs) {
    if (!cur || s.start - cur.start > 60) { if (cur) chunks.push(cur); cur = { start: s.start, end: s.end, lines: [] }; }
    cur.lines.push(s.text); cur.end = s.end;
  }
  if (cur) chunks.push(cur);
  const out = chunks.map(c => ({ loc_type: 'time', loc: `${fmtTime(c.start)}–${fmtTime(c.end)}`, text: c.lines.join(' '), heading: '', loc_json: { start: c.start, end: c.end } }));
  const dur = segs.length ? segs.at(-1).end : 0;
  return { chunks: out, coverage: { status: out.length ? 'partial' : 'empty', audio_only: true, duration_sec: Math.round(dur), source, unit: 'דקות', units: Math.ceil(dur / 60),
    warnings: ['תמלול מכסה רק את מה שנאמר בקול. מה שהוצג על המסך (שקופיות, לוח, הדגמות) לא נכלל, אלא אם תקשרו מצגת להקלטה.'] } };
}

// Lexical alignment of transcript chunks to slides: for each time chunk, the slide sharing the most distinctive words. A suggestion, shown as such.
export function alignToSlides(timeChunks, slideChunks) {
  const words = t => new Set(t.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []);
  const df = new Map(); const sw = slideChunks.map(s => { const w = words(s.text); w.forEach(x => df.set(x, (df.get(x) || 0) + 1)); return w; });
  return timeChunks.map(tc => {
    const w = words(tc.text); let best = null, score = 0;
    sw.forEach((s, i) => { let sc = 0; for (const x of w) if (s.has(x)) sc += 1 / df.get(x); if (sc > score) { score = sc; best = slideChunks[i]; } });
    return { time: tc.loc, slide: score >= 1 ? best.loc_json.slide : null, score: Math.round(score * 10) / 10 };
  });
}

// Entry point. Returns { chunks, coverage } or, for recordings, { needsTranscription: true }.
export async function chunkFile(file, name, ctx) {
  const ext = extOf(name);
  if (ext === 'pdf') return pdf(file, ctx);
  if (ext === 'pptx') return pptx(file);
  if (ext === 'docx') return docx(file);
  if (ext === 'xlsx') return xlsx(file);
  if (ext === 'html' || ext === 'htm') return html(fs.readFileSync(file));
  if (ext === 'md' || ext === 'markdown') return markdown(fs.readFileSync(file, 'utf8'));
  if (SUBS.has(ext)) return segmentsToChunks(parseSubtitles(fs.readFileSync(file, 'utf8')), { source: 'subtitles' });
  if (['txt', 'csv', 'js', 'ts', 'json', 'py', 'sql', 'css'].includes(ext)) {
    const lines = fs.readFileSync(file, 'utf8').split('\n'); const chunks = [];
    for (let i = 0; i < lines.length; i += 60) { const t = lines.slice(i, i + 60).join('\n'); if (t.trim()) chunks.push({ loc_type: 'lines', loc: `שורות ${i + 1}–${Math.min(i + 60, lines.length)}`, text: t, heading: '', loc_json: { from: i + 1, to: Math.min(i + 60, lines.length) } }); }
    return { chunks, coverage: { status: chunks.length ? 'ok' : 'empty', units: lines.length, unit: 'שורות', covered: lines.length, warnings: [] } };
  }
  if (AUDIO.has(ext) || VIDEO.has(ext)) return { needsTranscription: true, chunks: [], coverage: { status: 'needs_transcript', audio_only: true, warnings: ['הקלטה: צריך תמלול. אפשר לייבא קובץ כתוביות (VTT/SRT) או לתמלל עם ספק AI שהוגדר (רק בהסכמה).'] } };
  if (['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(ext)) return { chunks: [], coverage: { status: 'unsupported', warnings: ['תמונה: הטקסט שבה לא נקרא (אין OCR לתמונות בגרסה זו).'] } };
  return { chunks: [], coverage: { status: 'unsupported', warnings: ['סוג קובץ שלא נקרא עדיין.'] } };
}

// What the installation can process right now. "configured" means a tool or provider is present here; "untested" is said out loud.
export function capabilities(providers = {}) {
  const t = tools(); const anyAudio = providers.openai;
  return [
    { format: 'PDF (טקסט)', status: t.pdftotext ? 'supported' : 'needs_setup', detail: t.pdftotext ? 'pdftotext נמצא' : 'צריך Poppler (pdftotext)', locations: 'עמוד' },
    { format: 'PDF סרוק (OCR)', status: t.tesseract && t.pdftoppm ? 'supported_untested' : 'needs_setup', detail: t.tesseract ? 'Tesseract נמצא' : 'צריך Tesseract + pdftoppm', locations: 'עמוד' },
    { format: 'PowerPoint PPTX', status: 'supported', detail: 'טקסט שקופיות והערות דובר; תמונות לא', locations: 'שקופית' },
    { format: 'Word DOCX', status: 'supported', detail: 'פסקאות לפי כותרות; תמונות לא', locations: 'סעיף' },
    { format: 'Excel XLSX', status: 'supported', detail: 'ערכים ונוסחאות עם כתובות תאים; תרשימים לא', locations: 'גיליון!טווח' },
    { format: 'HTML / Markdown', status: 'supported', detail: 'לפי כותרות', locations: 'סעיף' },
    { format: 'טקסט וקוד', status: 'supported', detail: '', locations: 'שורות' },
    { format: 'כתוביות VTT / SRT', status: 'supported', detail: 'חותמות זמן נשמרות', locations: 'זמן' },
    { format: 'הקלטת אודיו', status: anyAudio ? 'supported_provider' : 'needs_setup', detail: anyAudio ? 'תמלול דרך OpenAI (whisper-1, ‏25MB לקובץ), רק בהסכמה' : 'צריך מפתח OpenAI לתמלול, או לייבא כתוביות', locations: 'זמן' },
    { format: 'וידאו / Zoom', status: t.ffmpeg && anyAudio ? 'supported_provider' : 'needs_setup', detail: t.ffmpeg ? 'ffmpeg נמצא' : 'צריך ffmpeg כדי לחלץ אודיו; אפשר לייבא כתוביות', locations: 'זמן' },
    { format: 'תמונות', status: 'unavailable', detail: 'אין OCR לתמונות בגרסה זו', locations: '' },
    { format: 'DOC / PPT / XLS ישנים', status: 'unavailable', detail: 'שמרו בפורמט החדש (DOCX/PPTX/XLSX)', locations: '' },
  ];
}
