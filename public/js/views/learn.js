// Smarto learning screens: "what next" panel, tutor session (sources beside the explanation), progress with explanations,
// topic coverage facts, detection review, assignment scope, and the out-of-the-way settings for AI, packages and diagnostics.
import { html, raw, str, api, toast, errorToast, dialog, confirmDlg, $, download, options } from '../util.js';
import { md } from '../md.js';
import { S, T, byId, courses, courseName, setting } from '../store.js';
import { bind, refresh, crumbs, courseCrumbs, empty } from '../ui.js';

export const MODES = { learn: 'למד אותי', practice: 'תרגל אותי', stuck: 'נתקעתי', exam: 'הכן אותי למבחן' };
const MODE_HINT = { learn: 'הסבר קצר ואז שאלה אחת', practice: 'שאלות ברמה מתאימה', stuck: 'נפרק את מה שתקוע, צעד אחר צעד', exam: 'שאלות בסגנון מבחן, בלי רמזים מוקדמים' };
const STATE_CLASS = { not_assessed: 'st-none', beginning: 'st-begin', developing: 'st-dev', supported: 'st-dev', demonstrated: 'st-ok', mixed: 'st-review' };
export const masteryPill = m => html`<span class="pill ${STATE_CLASS[m?.state] || 'st-none'}" title="${(m?.reasons || []).join(' ')}">${m?.label || 'לא נבדק עדיין'}</span>`;
const LINKS = { openai: ['https://platform.openai.com/api-keys', 'https://openai.com/api/pricing/'], anthropic: ['https://console.anthropic.com/settings/keys', 'https://www.anthropic.com/pricing#api'], gemini: ['https://aistudio.google.com/apikey', 'https://ai.google.dev/gemini-api/docs/pricing'] };
const PURPOSE = { teach: 'הסבר ושאלה', grade: 'בדיקת תשובה', hint: 'רמז', review: 'בדיקה בספק שני', summary: 'סיכום', transcribe: 'תמלול', test: 'בדיקת חיבור' };
const MSG_LABEL = { enrichment: 'העשרה: מעבר לחומר הקורס', bank: 'שאלה שמורה (ללא AI)' };
const VERDICT = { correct: 'נכון', partial: 'נכון חלקית', incorrect: 'עדיין לא', pending_self: 'ממתין לבדיקה עצמית' };

// Fill an async section after the page rendered (its own click handlers, so the page's bind() is untouched).
export async function slot(root, sel, make, handlers = {}, mount) {
  const el = root.querySelector(sel); if (!el) return;
  try { el.innerHTML = str(await make()); bind(el, handlers); mount?.(el); el.classList.remove('loading'); }
  catch (e) { el.classList.remove('loading'); el.innerHTML = str(html`<p class="muted small">לא נטען: ${e.message}</p>`); }
}

// ---------- home panel: "what should I learn next?" ----------
export async function nextPanel() {
  let t;
  try { t = await api('GET', '/api/smarto/today'); } catch { return html``; }
  const provider = S.data.meta?.provider;
  const first = t.resume[0] ? { href: `#/learn/${t.resume[0].id}`, title: `להמשיך: ${t.resume[0].topic || t.resume[0].course}`, why: t.resume[0].next_step || 'שיחה שלא הסתיימה' }
    : t.due[0] ? { href: `#/learn?course=${t.due[0].course_id}&topic=${t.due[0].id}&mode=practice`, title: `חזרה: ${t.due[0].name}`, why: t.due[0].mastery.reasons[0] }
    : t.taught_new[0] ? { href: `#/learn?course=${t.taught_new[0].course_id}&topic=${t.taught_new[0].id}&mode=learn`, title: `לתרגל: ${t.taught_new[0].name}`, why: 'נלמד בשיעור ועוד לא תורגל' } : null;
  return html`<section class="card card-accent learn-next" aria-labelledby="h-next">
    <p class="eyebrow">Smarto · מה ללמוד עכשיו</p>
    ${first ? html`<h2 id="h-next" dir="auto">${first.title}</h2><p class="muted small" dir="auto">${first.why}</p><a class="btn btn-primary" href="${first.href}">להתחיל</a>`
      : html`<h2 id="h-next">בחרו קורס ונושא</h2><p class="muted small">אחרי שתעלו חומר ותאשרו מה נלמד בשיעור, כאן יופיע הצעד הבא.</p>`}
    <div class="mode-row" role="group" aria-label="סוג למידה">${Object.entries(MODES).map(([k, l]) => html`<a class="mode-btn" href="#/learn?mode=${k}"><strong>${l}</strong><span class="small muted">${MODE_HINT[k]}</span></a>`)}</div>
    ${!provider ? html`<p class="small muted">אין ספק AI מחובר: אפשר לתרגל שאלות שמורות ולבדוק לבד לפי מפתח. <a href="#/settings/ai">חיבור ספק</a></p>` : ''}
    ${t.due.length > 1 || t.taught_new.length > 1 ? html`<details><summary class="small">עוד הצעות</summary><ul class="items">${[...t.due.slice(1).map(x => [x, 'practice', 'חזרה מומלצת']), ...t.taught_new.slice(1).map(x => [x, 'learn', 'נלמד, לא תורגל'])].map(([x, m, why]) => html`<li class="item"><div class="item-main"><a href="#/learn?course=${x.course_id}&topic=${x.id}&mode=${m}" dir="auto">${x.name}</a><div class="item-meta"><bdi>${courseName(x.course_id)}</bdi> · ${why}</div></div></li>`)}</ul></details>` : ''}
  </section>`;
}

// ---------- start a session ----------
export async function startPage(root, _, query) {
  const cs = courses().filter(c => byId('semesters', c.semester_id)?.status === 'active');
  const cid = Number(query.get('course')) || cs[0]?.id;
  const mode = MODES[query.get('mode')] ? query.get('mode') : 'learn';
  const tid = Number(query.get('topic')) || '';
  const aid = Number(query.get('assignment')) || '';
  // Links from a topic or an assignment start the lesson straight away. Anything else goes to the material picker.
  // The full form (time, scope, notes) stays available at #/learn?advanced=1.
  if (!query.get('advanced')) {
    if (!tid && !aid) return location.replace('#/');
    root.innerHTML = str(html`<div class="page narrow"><p class="loading" role="status">מכין שיעור מהחומר…</p></div>`);
    try { const v = await api('POST', '/api/tutor/sessions', { course_id: cid, topic_id: tid, assignment_id: aid, mode }); return location.replace(`#/learn/${v.session.id}`); }
    catch (e) { root.innerHTML = str(html`<div class="page narrow"><div class="notice"><p>${e.message}</p><a class="btn" href="#/">חזרה לבחירת חומר</a></div></div>`); return; }
  }
  const topics = cid ? await api('GET', `/api/courses/${cid}/topics`) : [];
  const asg = T('assignments').filter(a => a.course_id === cid);
  const prefs = await api('GET', '/api/tutor/prefs');
  root.innerHTML = str(html`<div class="page narrow">
    ${crumbs([['ללמוד', '#/learn']])}
    <h1>${MODES[mode]}</h1>
    ${!cs.length ? empty('עוד אין קורסים בסמסטר פעיל.', html`<a class="btn" href="#/settings/packages">התקנת חבילת לימודים</a> <a class="btn" href="#/welcome">הגדרה ידנית</a>`) : html`
    <form class="card form-stack" id="start">
      <fieldset class="seg" aria-label="סוג למידה">${Object.entries(MODES).map(([k, l]) => html`<label class="seg-item"><input type="radio" name="mode" value="${k}" ${k === mode ? raw('checked') : ''}>${l}</label>`)}</fieldset>
      <label>קורס<select name="course_id" id="pick-course">${cs.map(c => html`<option value="${c.id}" ${c.id === cid ? raw('selected') : ''}>${c.name}</option>`)}</select></label>
      <label>נושא<select name="topic_id"><option value="">כל מה שנלמד עד עכשיו</option>${topics.map(t => html`<option value="${t.id}" ${t.id === tid ? raw('selected') : ''}>${t.name}${t.facts.taught ? ' · נלמד' : t.facts.planned ? ' · מתוכנן' : ''}</option>`)}</select></label>
      ${asg.length ? html`<label>במסגרת מטלה (נשארים בהיקף שנשמר לה)<select name="assignment_id"><option value="">ללא</option>${asg.map(a => html`<option value="${a.id}" ${a.id === aid ? raw('selected') : ''}>${a.title}</option>`)}</select></label>` : ''}
      <fieldset class="seg" aria-label="היקף"><label class="seg-item"><input type="radio" name="scope" value="course" checked>להישאר בחומר הקורס</label><label class="seg-item"><input type="radio" name="scope" value="explore">להרחיב מעבר לקורס (יסומן כהעשרה)</label></fieldset>
      <label>כמה זמן יש לי (דקות)<input type="number" name="minutes" min="5" max="120" step="5" value="${prefs.session_minutes}"></label>
      <label>מה כבר ידוע לי / איפה נתקעתי (לא חובה)<textarea name="note" rows="2" dir="auto" placeholder="למשל: הבנתי מה זה משתנה, לא הבנתי למה const"></textarea></label>
      <div class="actions"><button class="btn btn-primary">להתחיל</button><span class="muted small" id="start-status" role="status"></span></div>
    </form>`}
  </div>`);
  const f = $('#start', root); if (!f) return;
  $('#pick-course', root).onchange = e => { location.hash = `#/learn?course=${e.target.value}&mode=${new FormData(f).get('mode')}`; };
  f.onsubmit = async e => {
    e.preventDefault();
    const b = Object.fromEntries(new FormData(f));
    $('#start-status', root).textContent = S.data.meta?.provider ? 'מכין הסבר ושאלה מתוך החומרים…' : 'פותח…';
    f.querySelector('button').disabled = true;
    try { const v = await api('POST', '/api/tutor/sessions', b); location.hash = `#/learn/${v.session.id}`; }
    catch (err) { errorToast(err); f.querySelector('button').disabled = false; $('#start-status', root).textContent = ''; }
  };
}

// ---------- tutor session ----------
let inflight = null, draft = null, failed = null, waitT0 = 0; // draft: what the learner typed, kept across redraws, failures and cancels
export async function session(root, [id]) {
  failed = null;
  const v = await api('GET', `/api/tutor/sessions/${id}`);
  drawSession(root, v);
}
function citeChips(list) {
  return (list || []).length ? html`<span class="cites">${list.map(c => html`<button type="button" class="cite" data-act="cite" data-chunk="${c.chunk_id}" title="${c.title} · ${c.loc}">[${c.n}] <bdi>${c.title}</bdi> · ${c.loc}</button>`)}</span>` : '';
}
function drawSession(root, v) {
  const s = v.session, q = v.question, c = byId('courses', s.course_id);
  const busy = !!inflight;
  const answered = ['answered', 'explained', 'done'].includes(s.step);
  const allCites = [...new Map(v.messages.flatMap(m => m.citations || []).map(x => [x.chunk_id, x])).values()];
  root.innerHTML = str(html`<div class="page learn-page">
    ${courseCrumbs(s.course_id, [[MODES[s.mode]]])}
    <header class="page-head"><div><h1>${MODES[s.mode]}${v.topic ? html`: <bdi>${v.topic.name}</bdi>` : v.resources?.length === 1 ? html`: <bdi>${v.resources[0].title}</bdi>` : ''}</h1>
      <p class="muted small">${v.resources?.length > 1 ? html`מתוך ${v.resources.length} קבצים: <bdi>${v.resources.map(r => r.title).join(' · ')}</bdi>` : v.scope.kind === 'assignment' ? html`היקף מטלה, גרסה ${v.scope.version}` : v.scope.kind === 'explore' ? 'כולל העשרה מעבר לקורס, מסומנת' : 'מתוך חומרי הקורס'}${v.provider ? '' : html` · <a href="#/settings/google">המורה לא מחובר: חיבור Gemini</a>`}</p></div>
      <div class="actions">${v.topic ? masteryPill(v.topic.mastery) : ''}<button class="btn btn-sm" data-act="end" ${s.status !== 'active' ? raw('disabled') : ''}>סיום</button></div></header>
    <div class="learn-grid">
      <section class="convo" aria-label="שיחה" aria-live="polite">
        ${v.messages.filter(m => !(q && s.status === 'active' && m.kind === 'question' && m.content === q.prompt)).map(m => html`<article class="msg msg-${m.role} msg-${m.kind || 'text'}">
          ${m.label ? html`<p class="msg-label">${MSG_LABEL[m.label] || m.label}</p>` : ''}
          <div class="md" dir="auto">${raw(md(m.content || ''))}</div>${citeChips(m.citations)}</article>`)}
        ${q && s.status === 'active' ? html`<article class="card question" aria-labelledby="q-h">
          <p class="eyebrow" id="q-h">שאלה · ${S.data.meta?.formats?.[q.format] || q.format}${q.difficulty ? ` · רמה ${q.difficulty}` : ''}${q.enrichment ? ' · העשרה מעבר לקורס' : ''}${q.status === 'disputed' ? ' · בבדיקה' : ''}</p>
          <div class="md" dir="auto">${raw(md(q.prompt))}</div>
          ${q.code ? html`<pre dir="ltr"><code>${q.code}</code></pre>` : ''}
          ${citeChips(q.citations)}
          ${s.step === 'self_check' ? html`<div class="notice"><p>אין ספק AI לבדיקה. השוו לתשובה המצופה וסמנו בכנות:</p>${q.rubric ? html`<p dir="auto">${q.rubric}</p>` : ''}
              <div class="actions">${['correct', 'partial', 'incorrect'].map(k => html`<button class="btn" data-act="self" data-v="${k}">${VERDICT[k]}</button>`)}</div></div>`
            : answered ? '' : html`<form id="ans" class="form-stack">
              ${q.format === 'mcq' && q.choices.length ? html`<fieldset class="choices">${q.choices.map((ch, i) => html`<label><input type="radio" name="answer" value="${i}" required> <span dir="auto">${ch}</span></label>`)}</fieldset>`
                : html`<label class="sr-only" for="answer-box">התשובה שלי</label><textarea id="answer-box" name="answer" rows="${/code/.test(q.format) ? 6 : 3}" dir="auto" required ${/code/.test(q.format) ? raw('class="mono" spellcheck="false"') : ''} placeholder="התשובה שלי…"></textarea>`}
              <div class="actions"><button class="btn btn-primary" ${busy ? raw('disabled') : ''}>בדיקה</button>
                <button type="button" class="btn" data-act="hint" ${busy || s.hint_level >= 3 ? raw('disabled') : ''}>רמז${s.hint_level ? ` (${s.hint_level}/3)` : ''}</button>
                ${/code/.test(q.format) ? html`<button type="button" class="btn" data-act="run">הרצה בארגז חול</button>` : ''}</div>
              <output id="run-out" class="run-out" hidden></output></form>`}
          <p class="small"><button type="button" class="btn-link" data-act="dispute">השאלה לא תקינה / הבדיקה לא הוגנת</button></p>
        </article>` : ''}
        ${s.status === 'active' ? html`<div class="actions">${answered || s.step === 'offline_empty' || !q ? html`<button class="btn btn-primary" data-act="next" ${busy ? raw('disabled') : ''}>${answered ? 'לשאלה הבאה' : 'להתחיל'}</button>` : ''}${busy ? html`<span class="loading muted small" role="status">המורה חושב… <span id="wait-s"></span></span><button class="btn" data-act="cancel">ביטול</button>` : ''}${!busy && failed ? html`<p class="notice error-line" role="alert">${failed.message}${/Gemini|מפתח|ספק|אישרת/.test(failed.message) ? html` · <a href="#/settings/google">לשירותי Google</a>` : ''} <button class="btn btn-sm" data-act="retry">לנסות שוב</button></p>` : ''}</div>`
          : html`<div class="notice"><p>השיעור הסתיים ונשמר.${s.next_step ? html` הצעד הבא: <span dir="auto">${s.next_step}</span>` : ''}</p><a class="btn" href="#/">שיעור חדש</a></div>`}
        ${s.status === 'active' ? html`<form id="say" class="say-bar"><label class="sr-only" for="say-box">שאלה למורה</label>
          <input id="say-box" name="text" dir="auto" autocomplete="off" placeholder="לא הבנתי משהו? שאלו כאן…" ${busy ? raw('disabled') : ''}>
          <button class="btn" ${busy ? raw('disabled') : ''}>שליחה</button><button type="button" class="btn" data-act="explain" ${busy ? raw('disabled') : ''}>רק תסביר</button></form>` : ''}
      </section>
      <aside class="sources" aria-label="מקורות">
        <h2 class="card-title">מקורות</h2>
        ${allCites.length ? html`<ul class="src-list">${allCites.map(x => html`<li><button type="button" class="btn-link" data-act="cite" data-chunk="${x.chunk_id}"><bdi>${x.title}</bdi></button><span class="muted small"> · ${x.loc}</span></li>`)}</ul>` : html`<p class="muted small">עוד אין הפניות. כל הסבר ושאלה יציגו כאן מאיפה הם באו.</p>`}
        <div id="cite-view" class="cite-view" aria-live="polite"></div>
        <details class="small"><summary>מה נשלח מהמחשב</summary>${v.sent.length ? html`<ul>${v.sent.map(u => html`<li><bdi dir="ltr">${u.model || u.provider}</bdi> · ${PURPOSE[u.purpose] || u.purpose} · ${u.shared_summary || ''} · ${u.status === 'ok' ? 'הצליח' : u.status}</li>`)}</ul>` : html`<p>בשיחה הזו לא נשלח דבר.</p>`}<p class="muted">נשלחים רק קטעי החומר שמוצגים כמקורות, ההנחיות שלכם והתשובה שלכם. לא שמכם, לא קבצים מלאים ולא מפתחות.</p></details>
        ${v.topic ? html`<details class="small"><summary>למה "${v.topic.mastery.label}"?</summary><ul>${v.topic.mastery.reasons.map(r => html`<li>${r}</li>`)}</ul></details>` : ''}
      </aside>
    </div></div>`);

  const go = async (url, body = {}) => {
    draft = { sid: s.id, answer: $('#answer-box', root)?.value ?? body.answer ?? '', say: $('#say-box', root)?.value ?? '' };
    const ac = new AbortController(); inflight = ac; failed = null; waitT0 = Date.now(); drawSession(root, v);
    const tick = setInterval(() => { const el = $('#wait-s', root); if (el) { const sec = Math.round((Date.now() - waitT0) / 1000); el.textContent = `${sec} שנ׳${sec > 20 ? ' · המודל עמוס, Smarto מנסה גם מודל חלופי של Gemini' : ''}`; } }, 1000);
    try { const r = await fetch(url, { method: 'POST', signal: ac.signal, headers: { 'x-smarto': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await r.json(); if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`); inflight = null; draft = null; drawSession(root, data); if (data.attempt) announce(data.attempt); }
    catch (e) { inflight = null; if (e.name !== 'AbortError') failed = { message: e.message, url, body }; drawSession(root, v); if (e.name === 'AbortError') toast('בוטל. מה שכתבת נשמר בשדה.'); }
    finally { clearInterval(tick); }
  };
  // Restore what the learner typed (redraw while waiting, after a failure or a cancel).
  if (draft?.sid === s.id) { const a = $('#answer-box', root), b = $('#say-box', root); if (a && !a.value) a.value = draft.answer; if (b && !b.value) b.value = draft.say; }
  const base = `/api/tutor/sessions/${s.id}`;
  const f = $('#ans', root);
  if (f) f.onsubmit = e => { e.preventDefault(); go(`${base}/answer`, { answer: new FormData(f).get('answer') }); };
  const sf = $('#say', root);
  if (sf) sf.onsubmit = e => { e.preventDefault(); const t = new FormData(sf).get('text').trim(); if (t) go(`${base}/say`, { text: t }); };
  bind(root, {
    next: () => go(`${base}/next`),
    retry: () => failed && go(failed.url, failed.body),
    explain: () => go(`${base}/say`, { explain: true, text: $('#say-box', root)?.value.trim() || '' }),
    hint: () => go(`${base}/hint`),
    cancel: () => inflight?.abort(),
    self: b => go(`${base}/answer`, { self_verdict: b.dataset.v }),
    end: async () => { await api('POST', `${base}/end`, {}); session(root, [s.id]); },
    cite: async b => showCite($('#cite-view', root), b.dataset.chunk),
    dispute: () => disputeDlg(q, () => session(root, [s.id])),
    run: () => runSandbox(f.answer.value, $('#run-out', root)),
  });
}
const announce = a => toast(`${VERDICT[a.verdict] || a.verdict}${a.hints_used ? ' · עם רמז (לא נספר כעצמאי)' : ''}`);

async function showCite(box, chunkId) {
  try {
    const c = await api('GET', `/api/citations/${chunkId}`);
    box.innerHTML = str(html`<article class="card cite-card"><p class="eyebrow"><bdi>${c.title}</bdi> · ${c.loc}${c.current ? '' : ' · גרסה קודמת של הקובץ'}</p>
      <blockquote dir="auto">${c.text.slice(0, 1500)}</blockquote><a class="small" href="${c.file_href}" target="_blank" rel="noopener">פתיחת הקובץ המקורי</a> · <a class="small" href="#/r/${c.resource_id}">החומר באפליקציה</a></article>`);
  } catch (e) { errorToast(e); }
}

async function disputeDlg(q, done) {
  const v = await dialog('דיווח על שאלה', html`<p class="muted small">שאלה שמסומנת "בבדיקה" לא נספרת בהתקדמות עד שתחליטו. אם היא לא תקינה, כל התשובות אליה יוצאות מהחישוב (ונשמרות בהיסטוריה).</p>
    <label>מה הבעיה?<textarea name="note" rows="3" dir="auto" required autofocus placeholder="למשל: גם התשובה שלי נכונה, או: השאלה לא מופיעה בחומר"></textarea></label>`, { submit: 'שליחה לבדיקה' });
  if (!v) return;
  await api('POST', `/api/questions/${q.id}/dispute`, { note: v.note });
  const r = await dialog('ההחלטה שלכם', html`<p>אחרי שבדקתם מול המקור:</p><fieldset class="form-stack">
    <label><input type="radio" name="resolution" value="invalid" checked> השאלה לא תקינה: להוציא מהחישוב</label>
    <label><input type="radio" name="resolution" value="regrade"> הבדיקה טעתה: התשובה שלי נכונה</label>
    <label><input type="radio" name="resolution" value="valid"> השאלה בסדר: להחזיר לחישוב</label></fieldset>`, { submit: 'שמירה', cancel: 'להחליט אחר כך' });
  if (r) await api('POST', `/api/questions/${q.id}/resolve`, { resolution: r.resolution, verdict: 'correct', reason: v.note, attempt_id: null });
  toast(r ? 'נשמר. ההתקדמות חושבה מחדש.' : 'השאלה סומנה "בבדיקה" ולא נספרת עד ההחלטה.');
  done();
}

// Learner code runs only in /sandbox.html: opaque origin (no cookies, no same-origin API access), CSP connect-src 'none', worker with a hard timeout.
function runSandbox(code, out) {
  out.hidden = false; out.textContent = 'מריץ…';
  const fr = document.createElement('iframe');
  fr.setAttribute('sandbox', 'allow-scripts'); fr.src = '/sandbox.html'; fr.hidden = true; fr.title = 'ארגז חול';
  const finish = text => { out.textContent = text; window.removeEventListener('message', onMsg); fr.remove(); clearTimeout(t); };
  const onMsg = e => { if (e.source !== fr.contentWindow) return; const d = e.data || {}; if (d.ready) fr.contentWindow.postMessage({ code: String(code).slice(0, 20000) }, '*'); else finish((d.out || '') + (d.error ? `\nשגיאה: ${d.error}` : '') || '(אין פלט)'); };
  const t = setTimeout(() => finish('נעצר: חרג מ-3 שניות'), 4000);
  window.addEventListener('message', onMsg);
  document.body.append(fr);
}

// ---------- course tab: topics with the five facts ----------
export async function topicsFacts(c) {
  const [topics, dets] = await Promise.all([api('GET', `/api/courses/${c.id}/topics`), api('GET', `/api/courses/${c.id}/detections`)]);
  const byRes = Object.groupBy ? Object.groupBy(dets, d => d.resource_id) : dets.reduce((m, d) => ((m[d.resource_id] ||= []).push(d), m), {});
  return html`
  ${Object.keys(byRes).length ? html`<section class="card card-warn"><h2 class="card-title">זוהו נושאים בחומרים חדשים</h2><p class="small muted">זיהוי לא מסמן שום דבר כ"נלמד". אשרו מה שייך לשיעור.</p>
    <ul class="items">${Object.entries(byRes).map(([rid, ds]) => html`<li class="item"><div class="item-main"><bdi>${ds[0].resource_title}</bdi><div class="item-meta">${ds.map(d => d.name).join(' · ')}</div></div><button class="btn btn-sm" data-act="review-det" data-id="${rid}">לבדוק</button></li>`)}</ul></section>` : ''}
  ${topics.length ? html`<table class="facts"><caption class="sr-only">נושאים ומה ידוע עליהם</caption>
    <thead><tr><th scope="col">נושא</th><th scope="col">מתוכנן</th><th scope="col">יש חומר</th><th scope="col">נלמד בשיעור</th><th scope="col">תורגל</th><th scope="col">ראיות להבנה</th><th scope="col"><span class="sr-only">פעולות</span></th></tr></thead>
    <tbody>${topics.map(t => html`<tr><th scope="row"><bdi>${t.name}</bdi>${t.origin !== 'user' ? html` <span class="badge src-${t.origin === 'official' ? 'lecturer' : 'other'}">${t.origin === 'official' ? 'רשמי' : t.origin === 'inferred' ? 'משוער' : 'העשרה'}</span>` : ''}${t.planned_week ? html`<span class="muted small"> · ${t.planned_week}</span>` : ''}</th>
      <td>${t.facts.planned ? '✓' : '–'}</td><td>${t.facts.present ? html`${t.facts.present}` : '–'}</td>
      <td><button class="btn-link small" data-act="taught" data-id="${t.id}" data-on="${t.facts.taught ? 1 : 0}" aria-pressed="${t.facts.taught}">${t.facts.taught ? 'נלמד ✓' : 'לסמן'}</button></td>
      <td>${t.facts.practiced || '–'}</td><td>${masteryPill(t.mastery)}</td>
      <td><a class="btn btn-sm" href="#/learn?course=${c.id}&topic=${t.id}&mode=learn">ללמוד</a></td></tr>`)}</tbody></table>
    <p class="small muted">חמש עובדות נפרדות: מתוכנן בתוכנית ≠ יש חומר ≠ נלמד בשיעור ≠ תורגל ≠ הבנה שהודגמה. "נלמד" מסומן רק על ידכם.</p>`
    : empty('אין עדיין נושאים. אפשר להתקין חבילת לימודים, להוסיף נושא, או להעלות חומר ולאשר את הנושאים שזוהו.')}`;
}
export const topicsFactsHandlers = {
  taught: async b => { await api('POST', `/api/topics/${b.dataset.id}/taught`, { taught: b.dataset.on !== '1' }); refresh(); },
  'review-det': b => reviewDetections(+b.dataset.id),
};
export async function reviewDetections(rid) {
  const ds = await api('GET', `/api/detections/${rid}`);
  if (!ds.length) return toast('אין זיהויים פתוחים');
  const r = byId('resources', rid);
  const lessons = T('lessons').filter(l => l.course_id === r?.course_id);
  const v = await dialog('זוהו הנושאים האלה', html`<p>לקשר אותם לשיעור ולסמן שנלמדו?</p>
    <table class="facts"><thead><tr><th>נושא</th><th>לקשר לחומר</th><th>נלמד בשיעור</th></tr></thead><tbody>${ds.map(d => html`<tr><td><bdi>${d.name}</bdi>${d.topic_id ? '' : html` <span class="badge src-other">נושא חדש</span>`}</td>
      <td><input type="checkbox" name="link-${d.id}" ${d.topic_id ? raw('checked') : ''} aria-label="לקשר ${d.name}"></td><td><input type="checkbox" name="taught-${d.id}" aria-label="נלמד ${d.name}"></td></tr>`)}</tbody></table>
    <label>שיעור<select name="lesson"><option value="">ללא שיעור</option>${lessons.map(l => html`<option value="${l.id}">${l.title || l.date}</option>`)}<option value="new">שיעור חדש…</option></select></label>
    <label>כותרת לשיעור חדש<input name="title" dir="auto" placeholder="שיעור 3"></label>`, { submit: 'שמירה', wide: true });
  if (!v) return;
  const accept = ds.filter(d => v[`link-${d.id}`] || v[`taught-${d.id}`]).map(d => ({ id: d.id, taught: !!v[`taught-${d.id}`] }));
  const lesson = v.lesson === 'new' ? { title: v.title || 'שיעור' } : v.lesson ? { id: +v.lesson } : null;
  await api('POST', `/api/detections/${rid}/apply`, { accept, lesson });
  toast(`נשמר: ${accept.length} נושאים`); refresh();
}

// ---------- assignment scope ----------
export async function scopeSection(a) {
  const scopes = await api('GET', `/api/assignments/${a.id}/scopes`);
  const cur = scopes[0];
  const J = s => { try { return JSON.parse(s); } catch { return []; } };
  return html`<section class="card" aria-labelledby="h-scope"><h2 id="h-scope" class="card-title">היקף המטלה${cur ? ` · גרסה ${cur.version}` : ''}</h2>
    ${cur ? html`<p class="small">נושאים: ${J(cur.topics).map(t => t.name).join(', ') || '—'}</p><p class="small">טכניקות מותרות: ${J(cur.techniques).join(', ') || '—'}</p>${cur.restrictions ? html`<p class="small" dir="auto">הגבלות: ${cur.restrictions}</p>` : ''}<p class="small muted">מקורות נעולים: ${J(cur.source_refs).map(r => r.title).join(', ') || '—'}. חומר שיעלה אחר כך לא ירחיב את המטלה הזו.</p>
      ${scopes.length > 1 ? html`<details class="small"><summary>היסטוריית גרסאות</summary><ul>${scopes.map(s => html`<li>גרסה ${s.version}: ${s.reason}</li>`)}</ul></details>` : ''}`
      : html`<p class="muted small">שמרו את מה שמותר במטלה (נושאים, טכניקות, מקורות). הטיוטור יישאר בגבולות האלה גם אחרי שיעורים מאוחרים יותר.</p>`}
    <div class="actions"><button class="btn" data-act="scope">${cur ? 'תיקון ההיקף' : 'הגדרת היקף'}</button>${cur ? html`<a class="btn btn-primary" href="#/learn?course=${a.course_id}&assignment=${a.id}&mode=practice">לתרגל בהיקף המטלה</a>` : ''}</div></section>`;
}
export async function editScope(a) {
  const scopes = await api('GET', `/api/assignments/${a.id}/scopes`);
  const cur = scopes[0], J = s => { try { return JSON.parse(s); } catch { return []; } };
  const topics = T('topics').filter(t => t.course_id === a.course_id);
  const files = T('resources').filter(r => r.course_id === a.course_id && r.blob_sha && !r.gen_kind);
  const sel = new Set(J(cur?.topics).map(t => t.id)), selR = new Set(J(cur?.source_refs).map(r => r.resource_id));
  const v = await dialog('היקף המטלה', html`
    <label>נושאים<select name="topic_ids" multiple size="6">${topics.map(t => html`<option value="${t.id}" ${sel.has(t.id) ? raw('selected') : ''}>${t.name}</option>`)}</select></label>
    <label>מקורות (הגרסה הנוכחית שלהם נשמרת)<select name="resource_ids" multiple size="6">${files.map(r => html`<option value="${r.id}" ${selR.has(r.id) ? raw('selected') : ''}>${r.title}</option>`)}</select></label>
    <label>טכניקות מותרות (מופרדות בפסיק)<input name="techniques" dir="auto" value="${J(cur?.techniques).join(', ')}" placeholder="let, const, if"></label>
    <label>הגבלות של המרצה<textarea name="restrictions" rows="2" dir="auto">${cur?.restrictions || ''}</textarea></label>
    ${cur ? html`<label>סיבת התיקון (חובה)<input name="reason" required dir="auto" placeholder="המרצה עדכן את ההנחיות"></label>` : ''}`, { submit: 'שמירת גרסה', wide: true });
  if (!v) return;
  await api('POST', `/api/assignments/${a.id}/scopes`, { topic_ids: v.topic_ids, resource_ids: v.resource_ids, techniques: String(v.techniques || '').split(/[,،]/).map(x => x.trim()).filter(Boolean), restrictions: v.restrictions, reason: v.reason });
  refresh();
}

// ---------- progress page ----------
export async function progress(root) {
  const data = await api('GET', '/api/progress');
  // Nested topics: children under their parent, depth-first.
  const tree = topics => { const out = []; const walk = (pid, d) => topics.filter(t => (t.parent_id || null) === pid).forEach(t => { out.push({ ...t, depth: d }); walk(t.id, d + 1); }); walk(null, 0); return out; };
  root.innerHTML = str(html`<div class="page">
    <h1>תרגול והתקדמות</h1>
    <details class="card small"><summary>איך מחושב המצב?</summary>
      <p>שלושה דברים נפרדים, לא ציון אחד:</p>
      <ul><li><strong>מה התשובות האחרונות מראות</strong>: התשובה האחרונה לכל שאלה, בארבע השאלות השונות האחרונות. טעויות ישנות לא נשארות לתמיד; שאלה שחוזרת נספרת פעם אחת.</li>
      <li><strong>כמה אפשר לסמוך על זה</strong>: נמוכה עם מעט שאלות; עולה עם שאלות שונות, סוגים או רמות שונים והצלחה אחרי הפסקה.</li>
      <li><strong>האם הגיע זמן חזרה</strong>: כמה ימים אחרי ההצלחה העצמאית האחרונה, או אחרי טעות.</li></ul>
      <p>תשובה נכונה עם רמז היא ראיה, אבל לא כמו תשובה עצמאית. "עוד אין ראיות" הוא חוסר מידע, לא ציון נמוך. נושא אב עם תתי-נושאים במצבים שונים מוצג כ"מעורב". הכללים הם ניחוש זהיר התחלתי, לא מדידה מכוילת.</p></details>
    ${data.map(({ course: c, topics }) => html`<section class="card"><h2 class="card-title"><a href="#/course/${c.id}/learn"><bdi>${c.name}</bdi></a></h2>
      ${topics.length ? html`<ul class="items">${tree(topics).map(t => html`<li class="item" style="padding-inline-start:${t.depth * 1.4}rem"><div class="item-main">${t.depth ? html`<span class="muted" aria-hidden="true">↳ </span>` : ''}<bdi>${t.name}</bdi>
          <div class="item-meta">${t.mastery.state === 'not_assessed' ? 'עוד אין ראיות' : `ביטחון בהערכה: ${t.mastery.confidence_label}`}${t.mastery.review_due ? ' · הגיע זמן חזרה' : t.mastery.due_at ? ` · חזרה ב-${t.mastery.due_at.slice(0, 10)}` : ''}</div></div>
        ${masteryPill(t.mastery)}<button class="btn btn-sm" data-act="evidence" data-id="${t.id}">ראיות</button><a class="btn btn-sm" href="#/learn?course=${c.id}&topic=${t.id}&mode=practice">תרגול</a></li>`)}</ul>
        <p class="small"><button class="btn-link" data-act="reset" data-scope="course" data-id="${c.id}">איפוס התקדמות בקורס…</button></p>` : html`<p class="muted small">אין נושאים.</p>`}</section>`)}
    ${!data.length ? empty('אין קורסים פעילים.') : ''}</div>`);
  const showEvidence = async id => {
    const ev = await api('GET', `/api/topics/${id}/evidence`);
    const m = ev.mastery;
    await dialog('הראיות לנושא', html`<p>${masteryPill(m)} · ביטחון: ${m.confidence_label || '–'}${m.review_due ? ' · הגיע זמן חזרה' : ''}</p><ul>${m.reasons.map(r => html`<li>${r}</li>`)}</ul>
      ${ev.attempts.length ? html`<div class="table-wrap"><table class="facts"><thead><tr><th>מתי</th><th>שאלה</th><th>תוצאה</th><th>עצמאי</th><th>סטטוס</th><th><span class="sr-only">תיקון</span></th></tr></thead><tbody>${ev.attempts.map(a => html`<tr><td class="small">${a.created_at.slice(0, 10)}</td><td dir="auto" class="small">${a.prompt.slice(0, 80)}</td>
        <td>${VERDICT[a.verdict] || a.verdict}${a.regraded_from ? html`<div class="small muted">תוקן מ: ${VERDICT[a.regraded_from] || a.regraded_from}</div>` : ''}</td><td>${a.independent && !a.hints_used ? 'כן' : `רמזים: ${a.hints_used}`}</td>
        <td class="small">${a.voided ? `לא נספר: ${a.void_reason}` : a.question_status !== 'active' ? a.question_status : ''}</td>
        <td>${a.voided ? '' : html`<select class="regrade" data-q="${a.question_id}" data-a="${a.id}" aria-label="תיקון הבדיקה"><option value="">תיקון…</option>${options({ correct: 'למעשה נכון', partial: 'למעשה חלקי', incorrect: 'למעשה שגוי', invalid: 'השאלה עצמה לא תקינה' })}</select>`}</td></tr>`)}</tbody></table></div>` : html`<p class="muted">עוד אין תשובות.</p>`}`, {
      submit: null, cancel: 'סגירה', wide: true,
      onMount: dlg => dlg.addEventListener('change', async e => {
        const s = e.target.closest('.regrade'); if (!s?.value) return;
        const body = s.value === 'invalid' ? { resolution: 'invalid', reason: 'סומנה על ידי הלומד' } : { resolution: 'regrade', attempt_id: +s.dataset.a, verdict: s.value };
        await api('POST', `/api/questions/${s.dataset.q}/resolve`, body); toast('הבדיקה תוקנה. המצב חושב מחדש.'); dlg.close(); progress(root);
      }),
    });
  };
  bind(root, {
    evidence: b => showEvidence(b.dataset.id),
    reset: async b => {
      if (!await confirmDlg('איפוס התקדמות', 'התשובות לא נמחקות: הן מסומנות "לא נספר" ואפשר לבטל את האיפוס.', 'איפוס')) return;
      const r = await api('POST', '/api/progress/reset', { scope: b.dataset.scope, id: +b.dataset.id });
      toast(`אופסו ${r.voided} תשובות`, r.reset_id ? { action: { label: 'ביטול', run: async () => { await api('POST', `/api/progress/resets/${r.reset_id}/undo`); progress(root); } } } : {});
      progress(root);
    },
  });
}

// ---------- settings: AI providers ----------
export async function aiSettings(root) {
  const a = await api('GET', '/api/ai');
  const prefs = await api('GET', '/api/tutor/prefs');
  const st = k => setting(k) || '';
  const PREF = { one_question: 'שאלה אחת בכל פעם', short_steps: 'הסבר קצר ואז יישום', predict: 'לבקש ממני לנבא/להסביר/לפתור', progressive_hints: 'רמזים בהדרגה', respectful_feedback: 'הסבר טעויות מכבד וספציפי', new_example_check: 'לבדוק הבנה עם דוגמה אחרת' };
  root.innerHTML = str(html`<div class="page narrow">
    ${crumbs([['הגדרות', '#/settings'], ['מורה ו-AI']])}
    <h1>המורה ו-AI</h1>
    <section class="card form-stack"><h2 class="card-title">עליי</h2>
      <label>שם<input data-set="profile.name" value="${st('profile.name')}" dir="auto"></label>
      <label>שפת ממשק והסברים<select data-set="profile.language">${options({ he: 'עברית', en: 'English' }, st('profile.language') || 'he')}</select></label>
      <fieldset><legend>איך ללמד אותי</legend>${Object.entries(PREF).map(([k, l]) => html`<label><input type="checkbox" data-pref="${k}" ${prefs[k] ? raw('checked') : ''}> ${l}</label>`)}
        <label>אורך שיחה רגיל (דקות)<input type="number" min="5" max="120" step="5" data-pref="session_minutes" value="${prefs.session_minutes}"></label></fieldset>
      <label><input type="checkbox" data-set="profile.examples" data-bool ${st('profile.examples') !== '0' ? raw('checked') : ''}> להשתמש בפרויקטים שלי כדוגמאות (מתוך "פרויקטים")</label>
    </section>
    <section class="card"><h2 class="card-title">ספקי AI</h2>
      <p class="small">Smarto עובד גם בלי AI. כדי לקבל הסברים ושאלות חדשות צריך <strong>מפתח API</strong> מאחד הספקים. מנוי לצ׳אט (ChatGPT Plus, Gemini, Claude Pro) <strong>לא כולל</strong> גישת API ולא עובד כאן. חיוב API נפרד ולפי שימוש.</p>
      ${a.providers.map(p => html`<article class="prov"><h3><bdi dir="ltr">${p.label}</bdi> ${p.configured ? html`<span class="pill st-ok">מפתח שמור ${p.key_hint}${p.key_source === 'env' ? ' (ממשתנה סביבה)' : ''}</span>` : html`<span class="pill st-none">לא מחובר</span>`}</h3>
        <div class="form-grid"><label>מפתח API<input type="password" autocomplete="off" data-key="${p.id}" placeholder="${p.configured ? '•••• שמור (להחלפה הדביקו חדש)' : 'הדביקו מפתח'}" dir="ltr"></label>
          <label>מודל<input data-set="ai.${p.id}.model" value="${st(`ai.${p.id}.model`)}" placeholder="${p.model}" dir="ltr" list="models-${p.id}"><datalist id="models-${p.id}">${p.models.map(m => html`<option value="${m}">`)}</datalist></label></div>
        <label><input type="checkbox" data-set="ai.${p.id}.consent" data-bool ${st(`ai.${p.id}.consent`) === '1' ? raw('checked') : ''}> אני מאשר/ת לשלוח ל-<bdi dir="ltr">${p.label}</bdi> קטעים מהחומרים, ההנחיות והתשובות שלי</label>
        <div class="actions"><button class="btn btn-sm" data-act="save-key" data-id="${p.id}">שמירת מפתח</button><button class="btn btn-sm" data-act="test" data-id="${p.id}" ${!p.configured ? raw('disabled') : ''}>בדיקת חיבור</button>${p.configured && p.key_source !== 'env' ? html`<button class="btn btn-sm" data-act="del-key" data-id="${p.id}">מחיקת מפתח</button>` : ''}<span class="small muted" id="test-${p.id}" role="status"></span></div>
        <p class="small muted"><a href="${LINKS[p.id][0]}" target="_blank" rel="noopener">איפה מקבלים מפתח</a> · <a href="${LINKS[p.id][1]}" target="_blank" rel="noopener">מחירון רשמי</a>${p.price ? '' : ' · אין ל-Smarto מחיר שמור למודל הזה, לכן העלות תוצג כ"לא ידועה"'}</p></article>`)}
      <label>ספק ראשי<select data-set="ai.primary"><option value="">ללא (רק שאלות שמורות)</option>${a.providers.filter(p => p.configured).map(p => html`<option value="${p.id}" ${a.primary === p.id ? raw('selected') : ''}>${p.label}</option>`)}</select></label>
    </section>
    <section class="card form-stack"><h2 class="card-title">בדיקה בספק שני (רשות)</h2>
      <p class="small">ספק שני בודק אם השאלה מבוססת על המקור ואם מפתח התשובה נכון. הסכמה בין שני מודלים היא לא הוכחה; אי-הסכמה מסמנת את השאלה "בבדיקה". נשלח רק אם הפעלתם ואישרתם את הספק השני.</p>
      <label><input type="checkbox" data-set="ai.review.enabled" data-bool ${a.review.enabled ? raw('checked') : ''}> להפעיל</label>
      <div class="form-grid"><label>ספק בודק<select data-set="ai.review.provider"><option value="">—</option>${a.providers.filter(p => p.configured).map(p => html`<option value="${p.id}" ${a.review.provider === p.id ? raw('selected') : ''}>${p.label}</option>`)}</select></label>
        <label>לכל היותר בדיקות בשיחה<input type="number" min="0" max="20" data-set="ai.review.max_per_session" value="${a.review.max_per_session}"></label></div></section>
    <section class="card form-stack"><h2 class="card-title">תקציב ושימוש</h2>
      <div class="form-grid"><label>תקרה חודשית בדולרים (0 = ללא)<input type="number" min="0" step="0.5" data-set="ai.budget.monthly_usd" value="${a.budget.monthly_usd}"></label>
        <label>תקרת טוקנים חודשית (0 = ללא)<input type="number" min="0" step="10000" data-set="ai.budget.monthly_tokens" value="${a.budget.monthly_tokens}"></label>
        <label>קריאות לכל שיחה<input type="number" min="1" max="500" data-set="ai.budget.session_calls" value="${a.budget.session_calls}"></label></div>
      <p class="small">החודש: ${a.spend.calls} קריאות · ${a.spend.tokens} טוקנים · כ-$${a.spend.usd.toFixed(3)} לפי מחיר ידוע${a.spend.unknown_cost_calls ? ` (+${a.spend.unknown_cost_calls} קריאות בלי מחיר שמור)` : ''}. ההערכה לפי מחירון שמור ב-Smarto; החשבון אצל הספק הוא הקובע.</p>
      ${a.recent.length ? html`<details class="small"><summary>קריאות אחרונות: מה נשלח</summary><table class="facts"><thead><tr><th>מתי</th><th>ספק</th><th>מטרה</th><th>מה נשלח</th><th>טוקנים</th><th>מצב</th></tr></thead><tbody>${a.recent.map(u => html`<tr><td>${u.created_at.slice(5, 16).replace('T', ' ')}</td><td dir="ltr">${u.provider}/${u.model}</td><td>${PURPOSE[u.purpose] || u.purpose}</td><td>${u.shared_summary}</td><td>${u.input_tokens}+${u.output_tokens}</td><td>${u.status}${u.error ? `: ${u.error}` : ''}</td></tr>`)}</tbody></table></details>` : ''}</section>
  </div>`);
  const saveSetting = async (k, value) => { await api('PUT', `/api/settings/${k}`, { value }); S.data.settings[k] = value; };
  const onSettingChange = async e => {
    const el = e.target;
    try {
      if (el.dataset.set) { await saveSetting(el.dataset.set, el.dataset.bool !== undefined ? (el.checked ? '1' : '0') : el.value.trim()); toast('נשמר'); if (el.dataset.set === 'ai.primary') { await refresh(); } }
      if (el.dataset.pref) { const p = { ...prefs }; root.querySelectorAll('[data-pref]').forEach(x => { p[x.dataset.pref] = x.type === 'checkbox' ? x.checked : Number(x.value) || 15; }); await saveSetting('profile.prefs', JSON.stringify(p)); toast('נשמר'); }
    } catch (err) { errorToast(err); }
  };
  bind(root, {
    'save-key': async b => { const inp = root.querySelector(`[data-key="${b.dataset.id}"]`); if (!inp.value.trim()) return toast('הדביקו מפתח'); await api('PUT', `/api/ai/key/${b.dataset.id}`, { key: inp.value.trim() }); inp.value = ''; toast('המפתח נשמר במחשב הזה בלבד'); aiSettings(root); },
    'del-key': async b => { if (!await confirmDlg('מחיקת מפתח', 'המפתח יימחק מהמחשב. אפשר להדביק שוב אחר כך.', 'מחיקה')) return; await api('PUT', `/api/ai/key/${b.dataset.id}`, { key: '' }); aiSettings(root); },
    test: async b => { const out = $(`#test-${b.dataset.id}`, root); out.textContent = 'בודק…'; try { const r = await api('POST', `/api/ai/test/${b.dataset.id}`); out.textContent = (r.ok ? '✓ ' : '✗ ') + r.message; } catch (e) { out.textContent = e.message; } },
  });
  root.onchange = onSettingChange;
}

// ---------- settings: study packages ----------
export async function packagesPage(root) {
  const p = await api('GET', '/api/packages');
  root.innerHTML = str(html`<div class="page narrow">
    ${crumbs([['הגדרות', '#/settings'], ['חבילות לימודים']])}
    <h1>חבילות לימודים</h1>
    <p class="muted">חבילה היא קובץ נתונים (ללא קוד) עם שנים, סמסטרים, קורסים ונושאים. התקנה לא מוחקת דבר ולא דורסת שינויים שעשיתם. תמיד מוצגת תצוגה מקדימה קודם.</p>
    ${p.builtin.map(b => { const inst = p.installed.find(i => i.key === b.id && !i.removed_at); return html`<article class="card"><h2 class="card-title"><bdi>${b.name}</bdi> <span class="muted small" dir="ltr">v${b.version}</span></h2><p class="small" dir="auto">${b.description}</p>
      <p class="small">${inst ? html`מותקנת (גרסה ${inst.version})` : 'לא מותקנת'}</p>
      <div class="actions"><button class="btn btn-primary" data-act="preview" data-id="${b.id}">${inst ? 'בדיקת עדכון' : 'תצוגה מקדימה והתקנה'}</button>${inst ? html`<button class="btn" data-act="uninstall" data-id="${b.id}">ניתוק החבילה</button><button class="btn" data-act="export" data-id="${b.id}">הורדת קובץ החבילה</button>` : ''}</div></article>`; })}
    <section class="card"><h2 class="card-title">חבילה מקובץ</h2><p class="small">קובץ <code dir="ltr">smarto-package.json</code> שקיבלתם. הוא נבדק מול הסכמה לפני כל שינוי.</p><input type="file" accept=".json,application/json" id="pkg-file"></section>
    <section class="card"><h2 class="card-title">יצירת חבילה מהקורסים שלי</h2><p class="small">מייצא שנים, סמסטרים, קורסים ונושאים בלבד: בלי קבצים, הערות, תשובות או התקדמות.</p><button class="btn" data-act="mine">יצירה והורדה</button></section>
  </div>`);
  const flow = async (body) => {
    const pv = await api('POST', '/api/packages/preview', body);
    const pkgChoices = pv.choice_groups || [];
    const changes = pv.items.filter(i => i.action !== 'unchanged');
    const ok = await dialog(`${pv.package.name} v${pv.package.version}`, html`
      ${pv.review_notes?.length ? html`<div class="notice small"><strong>הערות מהחבילה</strong><ul>${pv.review_notes.map(n => html`<li>${n.text}</li>`)}</ul></div>` : ''}
      <p>${pv.summary.create} ייווצרו · ${pv.summary.adopt} קיימים יקושרו · ${pv.summary.update} יעודכנו · ${pv.summary.conflicts} שינויים שלכם יישמרו</p>
      ${pkgChoices.map(g => html`<label>${g.name}${g.note ? html` <span class="muted small">(${g.note})</span>` : ''}<select name="choice:${g.id}"><option value="">עוד לא בחרתי</option>${g.options.map(o => html`<option value="${o.id}" ${body.choices?.[g.id] === o.id ? raw('selected') : ''}>${o.name}</option>`)}</select></label>`)}
      <details ${changes.length < 15 ? raw('open') : ''}><summary>פירוט (${changes.length})</summary><ul class="small">${changes.map(i => html`<li>${({ create: 'חדש', adopt: 'קישור לקיים', update: 'עדכון' })[i.action] || i.action}: <bdi>${i.name}</bdi>${Object.keys(i.changes || {}).length ? ` (${Object.keys(i.changes).join(', ')})` : ''}${i.conflicts?.length ? html` <span class="pill st-review">נשמר השינוי שלכם: ${i.conflicts.map(c => c.field).join(', ')}</span>` : ''}</li>`)}</ul></details>
      ${pv.kept.length ? html`<p class="small muted">פריטים שכבר לא בחבילה נשארים אצלכם.</p>` : ''}`, { submit: 'התקנה', wide: true });
    if (!ok) return;
    const choices = Object.fromEntries(Object.entries(ok).filter(([k, v]) => k.startsWith('choice:') && v).map(([k, v]) => [k.slice(7), v]));
    if (JSON.stringify(choices) !== JSON.stringify(body.choices || {}) && Object.keys(choices).length) return flow({ ...body, choices });
    const r = await api('POST', '/api/packages/install', { ...body, choices });
    toast(`הותקן: ${r.create} חדשים, ${r.update} עודכנו`); await refresh();
  };
  bind(root, {
    preview: b => flow({ id: b.dataset.id }).catch(errorToast),
    uninstall: async b => { if (!await confirmDlg('ניתוק החבילה', 'הקורסים והנושאים נשארים אצלכם; רק הקישור לחבילה מוסר.', 'ניתוק')) return; await api('POST', `/api/packages/${b.dataset.id}/uninstall`); refresh(); },
    export: b => download(`/api/download/package/${b.dataset.id}`),
    mine: async () => { const pkg = await api('GET', '/api/packages/mine'); const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json' })); a.download = 'my.smarto-package.json'; a.click(); },
  });
  $('#pkg-file', root).onchange = async e => { try { const pkg = JSON.parse(await e.target.files[0].text()); await flow({ package: pkg }); } catch (err) { errorToast(err); } };
}

// ---------- settings: diagnostics (formats + jobs) ----------
export async function diagnostics(root) {
  const [caps, jobs] = await Promise.all([api('GET', '/api/capabilities'), api('GET', '/api/jobs')]);
  const ST = { supported: 'נתמך', supported_untested: 'נתמך, לא נבדק כאן', supported_provider: 'נתמך דרך ספק AI', needs_setup: 'צריך התקנה או מפתח', unavailable: 'לא נתמך' };
  const JS = { queued: 'ממתין', running: 'רץ', done: 'הסתיים', failed: 'נכשל', cancelled: 'בוטל' };
  root.innerHTML = str(html`<div class="page">
    ${crumbs([['הגדרות', '#/settings'], ['קבצים ועיבוד']])}
    <h1>קבצים ועיבוד</h1>
    <section class="card"><h2 class="card-title">מה Smarto יודע לקרוא</h2><table class="facts"><thead><tr><th>סוג</th><th>מצב</th><th>מה נשמר כמיקום</th><th>הערות</th></tr></thead>
      <tbody>${caps.map(c => html`<tr><th scope="row">${c.format}</th><td><span class="pill ${c.status === 'supported' ? 'st-ok' : c.status === 'unavailable' ? 'st-none' : 'st-review'}">${ST[c.status] || c.status}</span></td><td class="small">${c.locations}</td><td class="small">${c.detail}</td></tr>`)}</tbody></table></section>
    <section class="card"><h2 class="card-title">עבודות רקע</h2>${jobs.length ? html`<table class="facts"><thead><tr><th>קובץ</th><th>סוג</th><th>מצב</th><th>הודעה</th><th></th></tr></thead><tbody>${jobs.map(j => html`<tr><td><a href="#/r/${j.resource_id}"><bdi>${j.title || j.resource_id}</bdi></a></td><td>${j.kind === 'transcribe' ? 'תמלול' : 'עיבוד'}</td><td>${JS[j.status]}${j.status === 'running' ? ` ${Math.round(j.progress * 100)}%` : ''}</td><td class="small">${j.error || j.message}</td>
      <td>${['queued', 'running'].includes(j.status) ? html`<button class="btn btn-sm" data-act="cancel" data-id="${j.id}">ביטול</button>` : ['failed', 'cancelled'].includes(j.status) ? html`<button class="btn btn-sm" data-act="retry" data-id="${j.id}">ניסיון חוזר</button>` : ''}</td></tr>`)}</tbody></table>` : html`<p class="muted small">אין עבודות.</p>`}
      <p class="small muted">העיבוד רץ ברקע, אחד בכל פעם, וממשיך אחרי הפעלה מחדש. קובץ שלא השתנה לא מעובד שוב.</p></section></div>`);
  bind(root, { cancel: async b => { await api('POST', `/api/jobs/${b.dataset.id}/cancel`); diagnostics(root); }, retry: async b => { await api('POST', `/api/jobs/${b.dataset.id}/retry`); diagnostics(root); } });
  if (jobs.some(j => ['queued', 'running'].includes(j.status))) setTimeout(() => { if (location.hash === '#/settings/system') diagnostics(root); }, 1500);
}

// ---------- resource: extraction preview, coverage, corrections, recordings ----------
export async function extractionPanel(r) {
  if (!r.blob_sha) return html``;
  const x = await api('GET', `/api/resources/${r.id}/chunks`).catch(() => null);
  if (!x) return html``;
  const cov = x.coverage || {};
  const rec = /\.(mp3|m4a|wav|ogg|webm|mp4|mov|mkv|aac|flac)$/i.test(r.original_name || '');
  return html`<section class="card extract" aria-labelledby="h-ex"><h2 id="h-ex" class="card-title">מה Smarto קרא מהקובץ</h2>
    ${x.chunks.length ? html`<p class="small">${x.chunks.length} קטעים${cov.pages ? ` · ${cov.pages} עמודים` : ''}${cov.empty_pages?.length ? ` · ${cov.empty_pages.length} עמודים בלי טקסט` : ''}${cov.ocr ? ' · כולל OCR' : ''}${cov.copied_from ? ' · הועתק מעותק זהה' : ''}</p>` : html`<p class="small muted">${cov.status === 'needs_tool' || cov.status === 'needs_transcription' ? '' : 'עוד לא עובד, או שלא נמצא טקסט.'}</p>`}
    ${(cov.warnings || []).map(w => html`<p class="notice small">${w}</p>`)}
    ${rec ? html`<div class="actions"><button class="btn btn-sm" data-act="ex-transcribe">תמלול (OpenAI)</button><button class="btn btn-sm" data-act="ex-subs">ייבוא כתוביות / תמלול מתוקן</button><button class="btn btn-sm" data-act="ex-align">יישור לשקופיות</button></div>` : ''}
    <div class="actions"><button class="btn btn-sm" data-act="ex-reprocess">עיבוד מחדש</button>${x.chunks.length ? html`<label class="small"><input type="checkbox" data-act-change="ex-reviewed" ${x.reviewed ? raw('checked') : ''}> בדקתי את הקריאה</label><button class="btn btn-sm" data-act="ex-review" data-detect="${r.id}">נושאים שזוהו</button>` : ''}</div>
    ${x.chunks.length ? html`<details><summary class="small">תצוגה מקדימה ותיקון</summary>${x.chunks.slice(0, 80).map(c => html`<div class="chunk"><p class="eyebrow">${c.loc}${c.heading ? html` · <bdi>${c.heading}</bdi>` : ''}${JSON.parse(c.loc_json || '{}').corrected ? ' · תוקן ידנית' : ''}</p>
      <textarea rows="3" dir="auto" data-chunk="${c.id}" aria-label="טקסט הקטע ${c.loc}">${c.text}</textarea></div>`)}${x.chunks.length > 80 ? html`<p class="small muted">מוצגים 80 הראשונים.</p>` : ''}</details>` : ''}
  </section>`;
}
export function extractionHandlers(r, rerender) {
  return {
    'ex-reprocess': async () => { await api('POST', `/api/resources/${r.id}/process`, {}); toast('נכנס לתור העיבוד'); },
    'ex-transcribe': async () => { try { await api('POST', `/api/resources/${r.id}/transcribe`, {}); toast('התמלול נכנס לתור. אפשר להמשיך לעבוד.'); } catch (e) { errorToast(e); } },
    'ex-subs': async () => { const v = await dialog('ייבוא כתוביות', html`<label>קובץ VTT או SRT<input type="file" name="f" accept=".vtt,.srt,text/vtt" required></label>`, { submit: 'ייבוא', onSubmit: async (d, dlg) => { const t = await dlg.querySelector('[name=f]').files[0].text(); await api('POST', `/api/resources/${r.id}/transcript`, { text: t }); return true; } }); if (v) { toast('התמלול עודכן'); rerender(); } },
    'ex-align': async () => { const decks = T('resources').filter(x => x.course_id === r.course_id && x.kind === 'slides'); const v = await dialog('יישור לשקופיות', html`<label>מצגת<select name="deck">${decks.map(d => html`<option value="${d.id}">${d.title}</option>`)}</select></label><p class="small muted">היישור הוא הצעה לפי מילים משותפות, לא קריאה של הווידאו.</p>`, { submit: 'יישור' }); if (v?.deck) { const a = await api('POST', `/api/resources/${r.id}/align`, { deck_id: +v.deck }); toast(a ? `יושרו ${a.matched}/${a.total} מקטעים` : 'אין מה ליישר'); rerender(); } },
    'ex-review': () => reviewDetections(r.id),
  };
}
export function extractionMount(root, r) {
  root.querySelectorAll('textarea[data-chunk]').forEach(t => { t.onchange = async () => { await api('PATCH', `/api/chunks/${t.dataset.chunk}`, { text: t.value }); toast('התיקון נשמר. הקובץ המקורי לא שונה.'); }; });
  const rv = root.querySelector('[data-act-change="ex-reviewed"]');
  if (rv) rv.onchange = () => api('POST', `/api/resources/${r.id}/reviewed`, { reviewed: rv.checked });
}
