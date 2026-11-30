// The opening screen: continue the last lesson, or pick material (a file, several files, a topic) and start learning.
// Modelled on NotebookLM's sources list: tick what you want, then one action. Everything technical lives elsewhere.
import { html, raw, str, api, toast, errorToast, dialog, $ } from '../util.js';
import { bind, pickFiles } from '../ui.js';

const TYPE = { slides: 'מצגת', reading: 'קריאה', exercise: 'תרגול', solution: 'פתרון', assignment: 'מטלה', summary: 'סיכום', transcript: 'תמלול', syllabus: 'סילבוס', generated_summary: 'סיכום שנוצר' };
const UNREADABLE = { failed: 'לא הצלחנו לקרוא את הקובץ', unsupported: 'סוג קובץ שעוד לא נקרא', scanned: 'סרוק: צריך OCR', empty: 'אין בקובץ טקסט', none: 'אין טקסט לקריאה' };
const sel = new Set(); // "r:12" | "t:4"
let lib = null, poll = null, busy = '';

export async function studyHome(root, _, query) {
  lib = await api('GET', '/api/library');
  for (const id of (query?.get('files') || '').split(',').filter(Boolean)) sel.add(`r:${id}`);
  draw(root);
  clearTimeout(poll);
  if (lib.courses.some(c => c.resources.some(r => r.state === 'processing'))) poll = setTimeout(() => { if ((location.hash || '#/').split('?')[0] === '#/') studyHome(root); }, 2000);
}

function picked() {
  const res = new Set(), topics = [];
  for (const k of sel) {
    const [t, id] = k.split(':'); const n = +id;
    if (t === 'r') res.add(n);
    else { topics.push(n); for (const c of lib.courses) for (const r of c.resources) if (r.topic_ids.includes(n) && r.state === 'ready') res.add(r.id); }
  }
  const all = lib.courses.flatMap(c => c.resources.map(r => ({ ...r, course_id: c.id })));
  const files = all.filter(r => res.has(r.id) && r.state === 'ready');
  const coursesHit = new Set([...files.map(f => f.course_id), ...topics.map(t => lib.courses.find(c => c.topics.some(x => x.id === t))?.id)]);
  return { files, topics, courses: [...coursesHit].filter(Boolean) };
}

function draw(root) {
  const p = picked();
  const resume = lib.resume[0];
  const hasFiles = lib.courses.some(c => c.resources.length);
  root.innerHTML = str(html`<div class="page study">
    ${resume ? html`<a class="resume-card" href="#/learn/${resume.id}"><span class="small muted">להמשיך את השיעור האחרון</span>
      <strong dir="auto">${resume.topic || resume.file || resume.course}</strong>${resume.next_step ? html`<span class="small" dir="auto">${resume.next_step}</span>` : ''}</a>` : ''}
    <header class="study-head"><h1>מה לומדים?</h1>
      <button class="btn" data-act="upload">⇪ העלאת חומר</button></header>
    ${!lib.provider ? html`<div class="notice"><p><strong>עוד צעד אחד לפני השיעור הראשון:</strong> המורה עובד עם Gemini. מחברים פעם אחת עם מפתח API.</p><a class="btn btn-primary" href="#/settings/google">חיבור Gemini</a></div>` : ''}
    ${!hasFiles ? html`<section class="card empty-hero"><h2>עוד אין חומר</h2><p class="muted">מעלים מצגות, סיכומים, PDF או קבצי Word. Smarto קורא אותם ומסדר לפי קורס ונושא.</p>
      <div class="actions center"><button class="btn btn-primary" data-act="upload">העלאת חומר</button></div></section>` : html`
    <p class="muted small" id="lib-help">סמנו קובץ, כמה קבצים או נושא שלם, ואז בחרו מה לעשות.</p>
    <div class="library" aria-describedby="lib-help">${lib.courses.filter(c => c.resources.length).map(courseBlock)}</div>`}
    ${hasFiles ? html`<div class="study-bar" role="region" aria-label="פעולות על החומר שנבחר">
      <span class="small" role="status">${p.files.length ? `נבחרו ${p.files.length} קבצים` : 'לא נבחר חומר'}</span>
      <button class="btn btn-primary" data-act="go" data-mode="learn" ${busy ? raw('disabled') : ''}>${busy === 'learn' ? 'מכין שיעור…' : 'למד אותי'}</button>
      <button class="btn" data-act="go" data-mode="practice" ${busy ? raw('disabled') : ''}>${busy === 'practice' ? 'מכין שאלה…' : 'תרגל אותי'}</button>
      <button class="btn" data-act="summary" ${busy ? raw('disabled') : ''}>${busy === 'summary' ? 'מסכם…' : 'סכם'}</button>
      <p class="small bar-msg" id="bar-msg" aria-live="polite"></p></div>` : ''}
    <div id="summary-done"></div>
  </div>`);
  bind(root, {
    upload: () => pickFiles({}),
    go: el => start(root, el.dataset.mode),
    summary: () => summarize(root),
  });
  root.onchange = e => { const el = e.target.closest('[data-key]'); if (el) { el.checked ? sel.add(el.dataset.key) : sel.delete(el.dataset.key); draw(root); $(`[data-key="${el.dataset.key}"]`, root)?.focus(); } };
}

function courseBlock(c) {
  const byTopic = new Map(c.topics.map(t => [t.id, []]));
  const loose = [];
  for (const r of c.resources) { const ts = r.topic_ids.filter(t => byTopic.has(t)); ts.length ? ts.forEach(t => byTopic.get(t).push(r)) : loose.push(r); }
  const anySel = c.resources.some(r => sel.has(`r:${r.id}`)) || c.topics.some(t => sel.has(`t:${t.id}`));
  return html`<details class="lib-course" ${c.resources.length && (anySel || lib.courses.filter(x => x.resources.length).length <= 3) ? raw('open') : ''}>
    <summary><span class="dot" style="--c:${c.color || 'var(--accent)'}"></span><bdi>${c.name}</bdi> <span class="muted small">${c.resources.length} קבצים</span></summary>
    ${c.topics.filter(t => byTopic.get(t.id).length).map(t => html`<div class="lib-topic">
      <label class="lib-row lib-topic-row"><input type="checkbox" data-key="t:${t.id}" ${sel.has(`t:${t.id}`) ? raw('checked') : ''}> <strong dir="auto">${t.name}</strong> <span class="muted small">נושא · ${byTopic.get(t.id).length} קבצים</span></label>
      <ul class="lib-files">${byTopic.get(t.id).map(fileRow)}</ul></div>`)}
    ${loose.length ? html`<div class="lib-topic">${c.topics.length ? html`<p class="small muted lib-loose">בלי נושא</p>` : ''}<ul class="lib-files">${loose.map(fileRow)}</ul></div>` : ''}
  </details>`;
}

function fileRow(r) {
  const ready = r.state === 'ready';
  const why = r.state === 'processing' ? 'בעיבוד… אפשר להתחיל מחומר אחר בינתיים' : r.state === 'unreadable' ? (UNREADABLE[r.reason] || 'לא נקרא') : r.state === 'empty' ? 'אין קובץ' : '';
  return html`<li><label class="lib-row ${ready ? '' : 'not-ready'}"><input type="checkbox" data-key="r:${r.id}" ${sel.has(`r:${r.id}`) ? raw('checked') : ''} ${ready ? '' : raw('disabled aria-describedby="why-' + r.id + '"')}>
    <span dir="auto">${r.title}</span>${TYPE[r.type] ? html` <span class="tag">${TYPE[r.type]}</span>` : ''}
    ${why ? html`<span class="small ${r.state === 'processing' ? 'loading' : 'muted'}" id="why-${r.id}">${why}</span>` : ''}</label>
    <a class="small lib-open" href="#/r/${r.id}" aria-label="פתיחת ${r.title}">פתיחה</a></li>`;
}

function say(root, text) { const m = $('#bar-msg', root); if (m) m.textContent = text; }
function check(root) {
  const p = picked();
  if (!p.files.length) { say(root, 'קודם מסמנים חומר: קובץ, כמה קבצים או נושא.'); $('.library input:not([disabled])', root)?.focus(); return null; }
  if (p.courses.length > 1) { say(root, 'בחרו חומר מקורס אחד בכל פעם.'); return null; }
  if (!lib.provider) { say(root, 'צריך לחבר את Gemini לפני השיעור.'); location.hash = '#/settings/google'; return null; }
  return p;
}
async function start(root, mode) {
  const p = check(root); if (!p) return;
  busy = mode; draw(root);
  try {
    const v = await api('POST', '/api/tutor/sessions', { mode, course_id: p.courses[0], topic_id: p.topics.length === 1 && p.files.every(f => f.topic_ids.includes(p.topics[0])) ? p.topics[0] : '', resource_ids: p.files.map(f => f.id) });
    busy = ''; sel.clear(); location.hash = `#/learn/${v.session.id}`;
  } catch (e) { busy = ''; draw(root); say(root, e.message); errorToast(e); }
}
async function summarize(root) {
  const p = check(root); if (!p) return;
  busy = 'summary'; draw(root);
  try {
    const r = await api('POST', '/api/summaries/generate', { course_id: p.courses[0], topic_id: p.topics.length === 1 ? p.topics[0] : '', resource_ids: p.files.map(f => f.id) });
    busy = ''; lib = await api('GET', '/api/library'); draw(root); summaryDone(root, r);
  } catch (e) { busy = ''; draw(root); say(root, e.message); errorToast(e); }
}

// Where the summary went, with Open / Move / Undo. An edited summary is never overwritten: the new text waits as a proposal.
function summaryDone(root, r) {
  const box = $('#summary-done', root);
  const id = r.resource?.id || r.resource_id;
  const place = [r.where?.course, r.where?.topic].filter(Boolean).join(' › ');
  box.innerHTML = str(html`<div class="notice summary-done" role="status">
    <p>${r.proposal ? html`יש כבר סיכום שערכת, לכן הוא לא נדרס. הגרסה החדשה מחכה כהצעה בתוך הסיכום: <bdi>${place}</bdi>.` : html`${r.updated ? 'הסיכום עודכן (הגרסה הקודמת נשמרה)' : 'הסיכום נשמר'} ב: <strong><bdi>${place}</bdi></strong>, עם הפניות למקורות.`}</p>
    <div class="actions"><a class="btn btn-primary" href="#/r/${id}">פתיחה</a>${r.proposal ? '' : html`<button class="btn" data-act="move">העברה לנושא אחר</button><button class="btn" data-act="undo">ביטול</button>`}</div></div>`);
  bind(box, {
    undo: async () => {
      if (r.created) await api('DELETE', `/api/rows/resources/${id}`); else await api('POST', `/api/versions/${r.undo_version_id}/restore`);
      box.innerHTML = str(html`<p class="small" role="status">${r.created ? 'הסיכום הועבר לסל המחזור.' : 'הסיכום הוחזר לגרסה הקודמת.'}</p>`); studyHome(root);
    },
    move: async () => {
      const c = lib.courses.find(x => x.id === r.where.course_id);
      const v = await dialog('העברה לנושא', html`<label>נושא<select name="topic"><option value="">בלי נושא</option>${c.topics.map(t => html`<option value="${t.id}" ${t.id === r.where.topic_id ? raw('selected') : ''}>${t.name}</option>`)}</select></label>`, { submit: 'העברה' });
      if (!v) return;
      await api('DELETE', '/api/join/resource_topics', { resource_id: id });
      if (v.topic) await api('POST', '/api/join/resource_topics', { resource_id: id, topic_id: Number(v.topic) });
      await api('PATCH', `/api/rows/resources/${id}`, { gen_topic_id: v.topic ? Number(v.topic) : null });
      toast('הסיכום הועבר'); studyHome(root);
    },
  });
}
