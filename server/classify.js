// Local classification of one imported file from its EXTRACTED CONTENT: material type, course, topics (nested), new-topic proposals.
// Filename and folder path are clues only: they are shown as evidence and can never make a placement "confident" on their own.
// ponytail: keyword/phrase heuristic. Confidence rules were tuned on the labelled fixtures in eval/classify/ (see its report), not on
// real course material. They are a transparent starting point, not a calibrated probability. Upgrade path: provider-assisted pass
// (importer.js) for uncertain items, then labelled real examples once the learner corrects some.

export const TYPES = { slides: 'מצגת', reading: 'חומר קריאה', exercise: 'תרגול', solution: 'פתרון', assignment: 'מטלה', summary: 'סיכום', transcript: 'תמלול', syllabus: 'סילבוס', other: 'אחר' };

const NIQQUD = /[֑-ׇ]/g;
export const norm = s => String(s || '').toLowerCase().replace(NIQQUD, '').replace(/[״"'׳`]/g, '').replace(/[\s ]+/g, ' ').trim();
// Content fingerprint for "same text in another file" (PDF export of a deck, a re-saved copy). Whitespace and punctuation ignored.
export const textKey = s => norm(s).replace(/[^\p{L}\p{N}]+/gu, '');

const count = (hay, needle) => { if (!needle || needle.length < 2) return 0; let n = 0, i = 0; while ((i = hay.indexOf(needle, i)) !== -1) { n++; i += needle.length; } return n; };
const GENERIC_HEAD = new Set(['תוכן עניינים', 'סיכום', 'שאלות', 'תודה', 'תודה רבה', 'מבוא', 'agenda', 'questions', 'thank you', 'summary', 'introduction', 'הפקולטה למנהל עסקים',
  'נספח', 'נספחים', 'חזרה', 'חזרה מהירה', 'תרגול', 'חזרה מהירה ותרגול', 'שאלות ותשובות', 'דוגמה', 'דוגמאות', 'הערות', 'appendix', 'review', 'exercises', 'examples', 'notes', 'qa', 'q&a', 'הקדמה', 'רקע', 'מטרות השיעור', 'מה למדנו', 'מקורות', 'ביבליוגרפיה', 'references']);
// Document metadata that must never become a learning topic: institutions, people and titles, dates, semesters, page/slide numbers,
// contact details, course codes. Round-5 finding on real slides: "הקריה האקדמית אונו" and "מרצה: …" were proposed as topics.
const META = [
  /(?:^|\s)(?:מרצה|מרצים|מתרגל|מתרגלת|מנחה|lecturer|instructor|teaching assistant|ta)(?:\s|:|$)/, /(?:^|\s)(?:ד"?ר|פרופ'?|פרופסור|dr\.?|prof\.?|mr\.?|mrs\.?|ms\.?|msc|ma|ba|phd|b\.?sc|m\.?sc|ph\.?d)(?:\s|,|$)/,
  /researcher|doctoral|professor/, /אוניברסיט|מכללה|המכללה|הקריה האקדמית|האקדמית|הפקולטה|פקולטה|בית הספר ל|המחלקה ל|university|college|faculty|school of|department of/,
  /(?:^|\s)(?:סמסטר|semester|שנה"?ל|תש[א-ת]"?[א-ת])(?:\s|$)/, /(?:^|\s)(?:עמוד|עמ'?|page|slide|שקופית)\s*\d/, /^\s*\d+\s*(?:\/|מתוך|of)\s*\d+\s*$/,
  /\b\d{1,2}[./]\d{1,2}[./]\d{2,4}\b/, /@|https?:|www\./, /(?:^|\s)(?:קוד קורס|מס'? קורס|course code)/, /^\s*[\d\s\-–·.:]+$/,
  /(?:^|\s)(?:טקסט המצגות|טקסט המצגת|תמליל|transcript)(?:\s|$)/, /(?:^|\s)(?:כל הזכויות|copyright|©)/,
];
// "06 · חזרה מהירה" → "חזרה מהירה": a numbered section label is judged by its words.
export const stripNumbering = h => String(h || '').replace(/^\s*(?:\d+|[א-ת]|[ivx]+)\s*[.)·:\-–]\s*/i, '').trim();
export function isMetaHeading(h, { courseNames = [] } = {}) {
  const t = norm(stripNumbering(h)).replace(/^[^:]{0,15}:\s*/, m => (/מרצה|lecturer|נספח|appendix/.test(m) ? 'מרצה ' : m)); // "נספח: …", "מרצה: …"
  if (!t || t.length < 3 || GENERIC_HEAD.has(t) || GENERIC_HEAD.has(t.replace(/:.*$/, '').trim())) return true;
  if (META.some(re => re.test(t))) return true;
  return courseNames.map(norm).some(c => c && (t === c || t.includes(c) || (c.includes(t) && t.length >= 4)));
}

// Material type from content. Returns { type, why, strong }.
export function detectType({ name = '', ext = '', chunks = [], text = '' }) {
  const head = norm(chunks.slice(0, 2).map(c => `${c.heading}\n${c.text}`).join('\n')).slice(0, 600);
  const all = norm(text);
  const questions = (all.match(/(?:^|\s)(?:שאלה|תרגיל|question|exercise)\s*\d+/g) || []).length + (all.match(/(?:^|\n)\s*\d+[.)]\s[^\n]{5,}\?/g) || []).length;
  if (['vtt', 'srt'].includes(ext) || chunks.some(c => c.loc_type === 'time')) return { type: 'transcript', why: 'חותמות זמן של הקלטה', strong: true };
  if (/(?:^|\s)(?:פתרון|פתרונות|solution|solutions|answer key)(?:\s|:|$)/.test(head)) return { type: 'solution', why: 'כותרת "פתרון" בתחילת המסמך', strong: true };
  if (/סילבוס|syllabus|מרכיבי הציון|דרישות הקורס|course requirements/.test(head)) return { type: 'syllabus', why: 'דרישות הקורס ומרכיבי ציון', strong: true };
  if (/(?:^|\s)(?:מטלה|מטלת|assignment|homework|תרגיל בית)/.test(head) && /הגש|מועד|ציון|submit|due|grade/.test(all)) return { type: 'assignment', why: 'מטלה עם הגשה או ציון', strong: true };
  if (questions >= 2) return { type: 'exercise', why: `${questions} שאלות ממוספרות`, strong: true };
  if (ext === 'pptx' || chunks.some(c => c.loc_type === 'slide')) return { type: 'slides', why: 'שקופיות', strong: true };
  if (/(?:^|\s)(?:סיכום|summary)(?:\s|:|$)/.test(head)) return { type: 'summary', why: 'כותרת "סיכום" בתוכן', strong: true };
  const sentences = (text.match(/[^\n.?!]{25,}[.?!](?=\s|$)/g) || []).length;
  if (sentences >= 3) return { type: 'reading', why: `טקסט הסברי (${sentences} משפטים)`, strong: true };
  return { type: 'other', why: 'לא נמצא סימן ברור בתוכן', strong: false };
}

// ctx.courses: [{ id, name, code, planned, topics: [{ id, name, aliases: [], keywords: [], parent_id }] }]
export function classify(file, ctx) {
  const { name = '', relPath = '', chunks = [] } = file;
  const ext = (/\.([a-z0-9]+)$/i.exec(name)?.[1] || '').toLowerCase();
  const text = chunks.map(c => `${c.heading}\n${c.text}`).join('\n');
  // PDFs and plain text have no heading markup: the first line of the document counts as its title.
  const body = norm(text), heads = norm([...chunks.map(c => c.heading), chunks[0]?.text.split('\n')[0] || ''].join('\n'));
  const clue = norm(`${relPath} ${name}`.replace(/[_\-./\\]+/g, ' '));
  const evidence = [], reasons = [];
  const type = detectType({ name, ext, chunks, text });
  evidence.push({ kind: 'type', text: `סוג: ${TYPES[type.type]} (${type.why})` });
  if (/סיכום|summary/.test(clue) && type.type !== 'summary' && type.strong) evidence.push({ kind: 'conflict', text: `בשם הקובץ כתוב "סיכום", אבל התוכן הוא ${TYPES[type.type]}. נקבע לפי התוכן.` });

  // Course + topic matching on content. A term counts when it appears in a heading, or at least twice in the body.
  const scored = ctx.courses.map(c => {
    let score = 0; const topics = [], hits = [];
    const cn = norm(c.name);
    const nameHits = count(body, cn);
    if (nameHits) { score += 3; hits.push(`שם הקורס "${c.name}" מופיע בתוכן`); }
    if (c.code && count(body, norm(c.code))) { score += 3; hits.push(`קוד הקורס ${c.code} מופיע בתוכן`); }
    for (const t of c.topics) {
      const terms = [t.name, ...(t.aliases || [])].map(norm).filter(x => x.length >= 3);
      const kws = (t.keywords || []).map(norm).filter(x => x.length >= 2);
      const inHead = terms.some(x => count(heads, x));
      const n = terms.reduce((s, x) => s + count(body, x), 0);
      const kw = kws.filter(x => count(body, x)).length;
      if (inHead || n >= 2 || (n >= 1 && kw >= 1) || kw >= 3) {
        topics.push(t.id);
        score += (inHead ? 2 : 0) + (n >= 3 ? 2 : n >= 1 ? 1 : 0) + (kw >= 2 ? 1 : 0);
        hits.push(`נושא "${t.name}": ${[inHead && 'בכותרת', n && `${n} אזכורים`, kw && `${kw} מילות מפתח`].filter(Boolean).join(', ')}`);
      }
    }
    return { c, score, topics, hits, clue: count(clue, cn) > 0 || c.topics.some(t => norm(t.name).length >= 3 && count(clue, norm(t.name))) };
  }).sort((a, b) => b.score - a.score);
  const best = scored[0], second = scored[1];
  for (const s of scored.filter(s => s.clue)) evidence.push({ kind: 'clue', text: `רמז משם הקובץ או התיקייה: ${s.c.name} (רמז בלבד, לא קובע)` });

  // Deepest matches only: a parent is implied by its child.
  const byId = new Map((best?.c.topics || []).map(t => [t.id, t]));
  const ancestors = id => { const out = []; for (let p = byId.get(id)?.parent_id; p; p = byId.get(p)?.parent_id) out.push(p); return out; };
  const topicIds = best ? best.topics.filter(id => !best.topics.some(o => o !== id && ancestors(o).includes(id))) : [];

  // New-topic proposals from headings that repeat or open the document (slides, reading, summaries only).
  const known = new Set((best?.c.topics || []).flatMap(t => [t.name, ...(t.aliases || [])].map(textKey)));
  const freq = new Map();
  const courseNames = ctx.courses.map(c => c.name);
  for (const c of chunks) { const h = stripNumbering(c.heading.trim()); const k = textKey(h); if (h.length < 3 || h.length > 60 || isMetaHeading(h, { courseNames }) || known.has(k) || [...known].some(x => x && (k.includes(x) || x.includes(k)))) continue; freq.set(k, { name: h, n: (freq.get(k)?.n || 0) + 1, first: freq.get(k)?.first ?? c.ord ?? 0 }); }
  // A heading on most slides is a running header (institution, course, deck title), not a topic. A real topic is also discussed
  // in the body text, not only named in a heading.
  const running = n => chunks.length >= 4 && n / chunks.length > 0.4;
  const discussed = h => { const w = norm(h).split(' ').filter(x => x.length >= 3); return w.length > 0 && w.filter(x => chunks.some(c => norm(c.text).includes(x))).length >= Math.ceil(w.length / 2); };
  const newTopics = ['slides', 'reading', 'summary'].includes(type.type) ? [...freq.values()].filter(h => (h.n >= 2 || h.first === 0) && !running(h.n) && discussed(h.name)).slice(0, 3).map(h => h.name) : [];

  // Confidence: content evidence for one course, clearly ahead of the next one, and a type read from content.
  // A document that also matches two or more topics of another course is mixed: ask, do not guess.
  // Calibration note (eval/classify.mjs, held-out run 1): a mixed article with ONE strong topic of a second course was placed confidently.
  // So any second course with real evidence (score >= 2) now needs a 3x lead, not 2x.
  const contentOk = best && best.score >= 3, margin = best && (!second || (best.score >= (second.score >= 2 ? 3 : 2) * Math.max(1, second.score) && second.topics.length < 2));
  let course_id = contentOk && margin ? best.c.id : null;
  if (!best || best.score === 0) reasons.push(best?.clue ? 'רק שם הקובץ מרמז על קורס. התוכן לא מזכיר אף קורס או נושא מוכר.' : 'התוכן לא מזכיר אף קורס או נושא מוכר.');
  else if (!contentOk) reasons.push(`מעט ראיות בתוכן לקורס "${best.c.name}".`);
  else if (!margin) reasons.push(`התוכן מתאים גם ל"${best.c.name}" וגם ל"${second.c.name}" (${second.topics.length} נושאים שלו מוזכרים).`);
  if (!type.strong) reasons.push(`הסוג לא ברור מהתוכן (${type.why}).`);
  if (course_id && best.c.planned) evidence.push({ kind: 'future', text: `"${best.c.name}" בסמסטר עתידי. הקובץ יסווג אליו, והקורס לא יופעל.` });
  if (best?.hits.length) evidence.push(...best.hits.slice(0, 6).map(h => ({ kind: 'content', text: h })));
  const confident = !!course_id && type.strong;
  return {
    confidence: confident ? 'confident' : 'clarify',
    course_id, suggested_course_id: best?.score ? best.c.id : null, future: !!(course_id && best.c.planned),
    material_type: type.type, topic_ids: course_id ? topicIds : [], suggested_topic_ids: best?.score ? topicIds : [], new_topics: course_id ? newTopics : [],
    reasons, evidence, score: best?.score || 0, second: second?.score || 0,
  };
}

// Same heading at the start of two documents with different text = likely a new version (asked, never merged silently).
export const titleKey = chunks => textKey((chunks.find(c => c.heading?.trim())?.heading || chunks[0]?.text.split('\n')[0] || '').slice(0, 80));
