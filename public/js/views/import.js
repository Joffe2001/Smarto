// Bulk import and review, "ask my materials" with verifiable sources, and the optional NotebookLM connector page.
// The review is the core of the slice: confident files can be accepted in one step, uncertain ones are fixed in batches,
// and every file in the batch is always visible with exactly one outcome.
import { html, raw, str, api, toast, dialog, confirmDlg, $, $$, options, fmtSize } from '../util.js';
import { md } from '../md.js';
import { T, byId, courses, courseName, reload } from '../store.js';
import { bind, crumbs, empty } from '../ui.js';

const OUT = { confident: 'בטוח', clarify: 'צריך הבהרה', duplicate: 'כפול', version: 'גרסה חדשה', unreadable: 'לא נקרא', failed: 'נכשל' };
const OUT_CLASS = { confident: 'st-ok', clarify: 'st-dev', duplicate: 'st-none', version: 'st-review', unreadable: 'st-begin', failed: 'st-begin' };
const TYPES = { slides: 'מצגת', reading: 'חומר קריאה', exercise: 'תרגול', solution: 'פתרון', assignment: 'מטלה', summary: 'סיכום', transcript: 'תמלול', syllabus: 'סילבוס', other: 'אחר' };
const STATUS = { waiting_upload: 'ממתין להעלאה', processing: 'בעיבוד', proposed: 'ממתין להחלטה', applied: 'שובץ', skipped: 'לא נשמר', undone: 'בוטל' };
const EV_LABEL = { type: 'סוג', content: 'תוכן', clue: 'רמז משם הקובץ', conflict: 'סתירה', coverage: 'קריאה', future: 'קורס עתידי', ai: 'הצעת AI', sent: 'נשלח' };

// Topic tree of a course as "parent › child" labels, depth-first.
function topicPaths(courseId) {
  const all = T('topics').filter(t => t.course_id === Number(courseId));
  const out = [];
  const walk = (parent, prefix, depth) => all.filter(t => (t.parent_id || null) === parent).sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name, 'he'))
    .forEach(t => { out.push({ id: t.id, label: prefix + t.name, depth }); walk(t.id, `${prefix}${t.name} › `, depth + 1); });
  walk(null, '', 0);
  return out;
}
const isFuture = cid => { const c = byId('courses', cid); return c && byId('semesters', c.semester_id)?.status === 'planned' && !c.study_now; };

// ---------- start: pick files or a folder ----------
export async function importStart(root) {
  const recent = await api('GET', '/api/imports').catch(() => []);
  root.innerHTML = str(html`<div class="page narrow">
    ${crumbs([['ייבוא קבצים']])}
    <h1>ייבוא קבצים</h1>
    <p class="muted">אפשר להכניס הרבה קבצים מעורבים בבת אחת. Smarto קורא את התוכן במחשב שלך ומציע לאיזה קורס, נושא וסוג כל קובץ שייך. שום דבר לא משתבץ עד שתאשר, ושום נושא לא מסומן כ"נלמד".</p>
    <div class="card dropzone" id="dz" tabindex="0" role="button" aria-label="בחירת קבצים לייבוא">
      <p><strong>גוררים לכאן קבצים או תיקייה</strong></p>
      <p class="small muted">PDF, PowerPoint, Word, Excel, HTML, Markdown, טקסט. הקלטות לא נכללות בשלב הזה.</p>
      <div class="actions"><button class="btn btn-primary" data-act="files">בחירת קבצים</button><button class="btn" data-act="folder">בחירת תיקייה</button></div>
    </div>
    <div id="up" aria-live="polite"></div>
    ${recent.length ? html`<section class="card"><h2 class="card-title">ייבואים קודמים</h2><ul class="items">${recent.map(i => html`<li class="item"><div class="item-main"><a href="#/import/${i.id}">${i.label || `ייבוא ${i.id}`}</a><div class="item-meta">${i.expected} קבצים · ${i.created_at.slice(0, 10)} · ${{ receiving: 'בהעלאה', processing: 'בעיבוד', review: 'ממתין לבדיקה', done: 'הושלם', undone: 'בוטל' }[i.status] || i.status}</div></div></li>`)}</ul></section>` : ''}
  </div>`);
  const pick = dir => { const input = document.createElement('input'); input.type = 'file'; input.multiple = true; if (dir) input.webkitdirectory = true; input.onchange = () => bulkImport([...input.files]); input.click(); };
  bind(root, { files: () => pick(false), folder: () => pick(true) });
  const dz = $('#dz', root);
  dz.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(false); } };
  dz.ondragover = e => e.preventDefault();
  dz.ondrop = async e => { e.preventDefault(); e.stopPropagation(); bulkImport(await droppedFiles(e.dataTransfer)); };
}

// Folder drops: walk directory entries so nested files keep their relative path (a clue, never a decision).
async function droppedFiles(dt) {
  const entries = [...dt.items].map(i => i.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return [...dt.files];
  const out = [];
  const walk = async (e, prefix) => {
    if (e.isFile) { const f = await new Promise((res, rej) => e.file(res, rej)); f.relPath = prefix + f.name; out.push(f); }
    else { const r = e.createReader(); let batch; do { batch = await new Promise((res, rej) => r.readEntries(res, rej)); for (const x of batch) await walk(x, `${prefix}${e.name}/`); } while (batch.length); }
  };
  for (const e of entries) await walk(e, '');
  return out;
}

export async function bulkImport(files) {
  files = files.filter(f => !/^(\.|~\$|desktop\.ini$|thumbs\.db$)/i.test(f.name));
  if (!files.length) return;
  location.hash = '#/import';
  await new Promise(r => setTimeout(r, 30));
  const box = $('#up');
  const imp = await api('POST', '/api/imports', { label: `ייבוא ${new Date().toLocaleDateString('he-IL')}`, files: files.map(f => ({ name: f.name, size: f.size, rel_path: f.relPath || f.webkitRelativePath || '' })) });
  let done = 0, failed = 0;
  const draw = () => { if (box) box.innerHTML = str(html`<div class="card"><p>מעלה ${done} מתוך ${files.length} קבצים${failed ? ` · ${failed} לא הועלו` : ''}</p><progress max="${files.length}" value="${done}"></progress></div>`); };
  draw();
  for (const [i, f] of files.entries()) {
    try {
      const res = await fetch(`/api/imports/${imp.import.id}/items/${imp.items[i].id}/file`, { method: 'POST', headers: { 'x-smarto': '1' }, body: f });
      if (!res.ok) failed++;
    } catch { failed++; }
    done++; draw();
  }
  await api('POST', `/api/imports/${imp.import.id}/finish`);
  location.hash = `#/import/${imp.import.id}`;
}

// ---------- review ----------
let filter = 'all';
const selected = new Set();
// Files from this import that were read and can be taught from right now (filing them is not required first).
const readyIds = v => v.items.filter(i => i.resource_id && ['applied', 'proposed'].includes(i.status) && !['unreadable', 'failed', 'duplicate'].includes(i.outcome)).map(i => i.resource_id);
export async function importReview(root, [id]) {
  const v = await api('GET', `/api/imports/${id}`);
  await reload();
  const it = v.items, c = v.counts;
  const pending = c.pending > 0;
  const open = it.filter(i => i.status === 'proposed');
  const shown = filter === 'all' ? it : filter === 'open' ? open : it.filter(i => i.outcome === filter);
  const confidentOpen = open.filter(i => ['confident', 'duplicate'].includes(i.outcome)).length;
  root.innerHTML = str(html`<div class="page page-wide">
    ${crumbs([['ייבוא קבצים', '#/import'], [v.import.label || `ייבוא ${id}`]])}
    <div class="row-between"><h1>${pending ? 'קורא את הקבצים…' : 'מה Smarto מציע'}</h1>
      ${v.import.status !== 'undone' ? html`<button class="btn" data-act="undo">ביטול כל הייבוא</button>` : html`<span class="pill st-none">הייבוא בוטל</span>`}</div>
    <section class="card import-sum" aria-label="סיכום">
      <p class="sum-line"><strong>${it.length} קבצים</strong> = ${Object.keys(OUT).map(k => html`<span class="sum-part"><span class="pill ${OUT_CLASS[k]}">${OUT[k]}</span> ${c[k]}</span>`)}${c.pending ? html`<span class="sum-part"><span class="pill st-none">בעיבוד</span> ${c.pending}</span>` : ''}</p>
      <p class="small ${v.invariant.ok ? 'muted' : 'flag-danger'}">${v.invariant.ok ? (pending ? `${v.invariant.settled} מתוך ${v.invariant.total} כבר קיבלו תוצאה.` : `כל ${v.invariant.total} הקבצים קיבלו תוצאה אחת.`) : `שגיאת מעקב: ${v.invariant.without_outcome.join(', ') || 'מספר הקבצים לא תואם'}`}${c.partial ? ` ${c.partial} מהם נקראו חלקית (מסומן בנוסף לתוצאה).` : ''}</p>
      ${!pending && open.length ? html`<div class="actions">
        ${confidentOpen ? html`<button class="btn btn-primary" data-act="accept">לאשר את ${confidentOpen} הבטוחים והכפולים</button>` : ''}
        <button class="btn" data-act="filter" data-f="open">לעבור רק על מה שמחכה (${open.length})</button>
        ${open.some(i => i.outcome === 'clarify') ? html`<button class="btn" data-act="ai" title="שולח לספק ה-AI עד 2,500 תווים ראשונים מכל קובץ לא ודאי">הצעה בעזרת AI…</button>` : ''}
      </div>` : ''}
      ${readyIds(v).length && v.import.status !== 'undone' ? html`<div class="notice ready-cta"><p><strong>החומר מוכן — בוא נלמד.</strong>${pending ? ` עוד ${pending} קבצים בעיבוד; אפשר להתחיל ממה שמוכן.` : ''}${open.length ? ' לא חייבים לסיים לסדר קודם.' : ''}</p><a class="btn btn-primary" href="#/?files=${readyIds(v).join(',')}">ללמוד מהחומר הזה</a></div>` : ''}
    </section>
    <nav class="tabs tabs-sm" aria-label="סינון">${[['all', `הכול (${it.length})`], ['open', `מחכים להחלטה (${open.length})`], ...Object.keys(OUT).filter(k => c[k]).map(k => [k, `${OUT[k]} (${c[k]})`])].map(([k, l]) => html`<button class="tab" data-act="filter" data-f="${k}" aria-pressed="${filter === k}">${l}</button>`)}</nav>
    ${open.length ? html`<div class="card bulk-bar" id="bulk"><span id="sel-n">${selected.size} נבחרו</span>
      <label>קורס<select id="b-course"><option value="">ללא שינוי</option>${courses().map(x => html`<option value="${x.id}">${x.name}${isFuture(x.id) ? ' (עתידי)' : ''}</option>`)}</select></label>
      <label>סוג<select id="b-type"><option value="">ללא שינוי</option>${options(TYPES)}</select></label>
      <button class="btn btn-sm" data-act="bulk-accept">לשבץ את הנבחרים</button><button class="btn btn-sm" data-act="bulk-skip">לא לשמור את הנבחרים</button></div>` : ''}
    ${shown.length ? html`<div class="table-wrap"><table class="table import-table"><thead><tr><th scope="col"><span class="sr-only">בחירה</span></th><th scope="col">קובץ</th><th scope="col">תוצאה</th><th scope="col">שיבוץ</th><th scope="col">פעולה</th></tr></thead>
      <tbody>${shown.map(row)}</tbody></table></div>` : empty('אין קבצים בסינון הזה.')}
  </div>`);
  bind(root, {
    filter: b => { filter = b.dataset.f; importReview(root, [id]); },
    accept: async () => { const r = await api('POST', `/api/imports/${id}/accept-confident`); toast(`שובצו ${r.applied} קבצים`); importReview(root, [id]); },
    ai: async () => {
      if (!await confirmDlg('הצעה בעזרת AI', `לכל קובץ לא ודאי (עד 15) יישלחו לספק ה-AI 2,500 התווים הראשונים ורשימת הקורסים והנושאים שלך. ההצעה תתקבל רק אם היא מסכימה עם הראיות בתוכן; אחרת היא תוצג לך כהצעה.`, 'לשלוח')) return;
      try { const r = await api('POST', `/api/imports/${id}/ai`); toast(`נבדקו ${r.ai_checked} קבצים`); } catch (e) { toast(e.message, { error: true }); }
      importReview(root, [id]);
    },
    undo: async () => { if (!await confirmDlg('ביטול כל הייבוא', 'הקבצים מהייבוא הזה יעברו לסל המחזור (אפשר לשחזר משם), ונושאים חדשים שנוצרו בו יימחקו אם אין בהם שימוש.', 'ביטול הייבוא')) return; await api('POST', `/api/imports/${id}/undo`); importReview(root, [id]); },
    row: async b => decide(id, [rowDecision(b.closest('tr'), b.dataset.action)], root),
    'study-now': async b => { await api('POST', `/api/courses/${b.dataset.course}/study-now`); toast('הקורס נוסף ללמידה עכשיו'); importReview(root, [id]); },
    'bulk-accept': async () => decide(id, [...selected].map(x => rowDecision($(`tr[data-id="${x}"]`, root), 'accept', true)).filter(Boolean), root),
    'bulk-skip': async () => decide(id, [...selected].map(x => ({ id: x, action: 'skip' })), root),
    evidence: b => { const d = $(`#ev-${b.dataset.id}`, root); d.hidden = !d.hidden; b.setAttribute('aria-expanded', !d.hidden); },
  });
  root.onchange = e => {
    if (e.target.matches('.sel')) { const x = +e.target.value; e.target.checked ? selected.add(x) : selected.delete(x); const n = $('#sel-n', root); if (n) n.textContent = `${selected.size} נבחרו`; }
    if (e.target.matches('.r-course')) { const tr = e.target.closest('tr'); $('.r-topics', tr).innerHTML = str(topicOptions(e.target.value, [])); }
  };
  if (pending) setTimeout(() => { if (location.hash === `#/import/${id}`) importReview(root, [id]); }, 900);
}

function topicOptions(courseId, sel) {
  return courseId ? topicPaths(courseId).map(t => html`<option value="${t.id}" ${sel.includes(t.id) ? raw('selected') : ''}>${t.label}</option>`) : '';
}
function row(i) {
  const p = i.proposal || {};
  const open = i.status === 'proposed';
  const cid = p.applied?.course_id ?? p.course_id ?? p.suggested_course_id ?? '';
  const tids = p.applied?.topic_ids ?? (p.topic_ids?.length ? p.topic_ids : p.suggested_topic_ids) ?? [];
  const placeable = open && !['duplicate', 'failed'].includes(i.outcome);
  return html`<tr data-id="${i.id}" class="${open ? '' : 'row-done'}">
    <td>${open ? html`<input type="checkbox" class="sel" value="${i.id}" ${selected.has(i.id) ? raw('checked') : ''} aria-label="בחירת ${i.name}">` : ''}</td>
    <td class="file-cell"><bdi>${i.name}</bdi>${i.rel_path && i.rel_path !== i.name ? html`<div class="small muted" dir="ltr">${i.rel_path}</div>` : ''}<div class="small muted">${fmtSize(i.size)}${p.partial ? ' · נקרא חלקית' : ''}</div></td>
    <td><span class="pill ${OUT_CLASS[i.outcome] || 'st-none'}">${OUT[i.outcome] || STATUS[i.status]}</span>${!open && OUT[i.outcome] ? html`<div class="small muted">${STATUS[i.status]}</div>` : ''}
      ${i.reason ? html`<div class="small" dir="auto">${i.reason}</div>` : ''}
      ${i.evidence?.length ? html`<button class="btn-link small" data-act="evidence" data-id="${i.id}" aria-expanded="false">למה?</button><ul class="small evidence" id="ev-${i.id}" hidden>${i.evidence.map(e => html`<li><span class="muted">${EV_LABEL[e.kind] || e.kind}:</span> <span dir="auto">${e.text}</span></li>`)}</ul>` : ''}</td>
    <td class="place-cell">${placeable ? html`<label class="small">קורס <select class="r-course"><option value="">${i.outcome === 'unreadable' ? 'בלי קורס (לא ממוין)' : 'לבחור קורס'}</option>${courses().map(x => html`<option value="${x.id}" ${x.id === Number(cid) ? raw('selected') : ''}>${x.name}${isFuture(x.id) ? ' (עתידי)' : ''}</option>`)}</select></label>
      ${cid && isFuture(cid) ? html`<div class="small">קורס עתידי, לא הופעל. <button class="btn-link" data-act="study-now" data-course="${cid}">להתחיל ללמוד אותו עכשיו</button></div>` : ''}
      ${p.ai?.course_id && p.ai.course_id !== p.course_id ? html`<div class="small muted">הצעת AI: ${courseName(p.ai.course_id)}</div>` : ''}
      <label class="small">סוג <select class="r-type">${options(TYPES, p.applied?.material_type || p.material_type || 'other')}</select></label>`
      : html`<span class="small">${cid ? courseName(cid) : 'לא ממוין'} · ${TYPES[p.applied?.material_type || p.material_type] || '–'}</span>`}
    ${placeable && i.outcome !== 'unreadable' ? html`<label class="small">נושאים (אפשר כמה)<select class="r-topics" multiple size="3">${topicOptions(cid, tids)}</select></label>
      ${p.new_topics?.length ? html`<fieldset class="small new-topics"><legend>נושאים חדשים מוצעים</legend>${p.new_topics.map(n => html`<label><input type="checkbox" class="r-new" value="${n}" checked> <bdi>${n}</bdi></label>`)}</fieldset>` : ''}`
      : !placeable && tids.length ? html`<div class="small">${tids.map(t => byId('topics', t)?.name).filter(Boolean).join(', ')}</div>` : ''}</td>
    <td class="actions-cell">${open ? (i.outcome === 'version'
      ? html`<button class="btn btn-sm" data-act="row" data-action="as_version">כגרסה חדשה</button><button class="btn btn-sm" data-act="row" data-action="accept">כקובץ נפרד</button>`
      : i.outcome === 'duplicate' || i.outcome === 'failed' ? html`<button class="btn btn-sm" data-act="row" data-action="skip">${i.outcome === 'duplicate' ? 'לא לשמור שוב' : 'הבנתי'}</button>`
      : html`<button class="btn btn-sm btn-primary" data-act="row" data-action="accept">לשבץ</button>`) : ''}
      ${open && placeable ? html`<button class="btn btn-sm" data-act="row" data-action="skip">לא לשמור</button>` : ''}</td></tr>`;
}
function rowDecision(tr, action, bulk = false) {
  if (!tr) return null;
  const id = +tr.dataset.id;
  if (action !== 'accept') return { id, action };
  const course = $('#b-course')?.value && bulk ? $('#b-course').value : $('.r-course', tr)?.value;
  const type = $('#b-type')?.value && bulk ? $('#b-type').value : $('.r-type', tr)?.value;
  const topics = $$('.r-topics option', tr).filter(o => o.selected).map(o => +o.value);
  const nt = $$('.r-new', tr).filter(x => x.checked).map(x => ({ name: x.value }));
  return { id, action, ...(course !== undefined ? { course_id: course ? +course : null } : {}), ...(type ? { material_type: type } : {}), topic_ids: topics, new_topics: nt };
}
async function decide(id, decisions, root) {
  try { const r = await api('POST', `/api/imports/${id}/apply`, { decisions }); toast(`עודכנו ${r.applied} קבצים`); selected.clear(); }
  catch (e) { toast(e.message, { error: true }); }
  importReview(root, [id]);
}

// ---------- ask my materials ----------
export async function askPage(root, _, query) {
  const sid = Number(query.get('s')) || null;
  const v = sid ? await api('GET', `/api/ask/${sid}`) : null;
  const past = await api('GET', '/api/ask');
  const cs = courses();
  root.innerHTML = str(html`<div class="page narrow">
    ${crumbs([['לשאול את החומרים']])}
    <h1>לשאול את החומרים שלי</h1>
    <p class="muted small">התשובה נבנית רק מהקבצים ששובצו לקורסים. כל טענה מפנה למיקום בקובץ; "הציטוט נמצא" אומר שהמילים המצוטטות באמת מופיעות שם. פתרונות לא משמשים לתשובות.</p>
    <div class="convo" id="convo">${v ? v.messages.map(m => html`<article class="msg ${m.role === 'user' ? 'msg-user' : m.kind === 'notice' ? 'msg-review' : ''}">
      ${m.role === 'user' ? html`<p dir="auto">${m.content}</p>` : html`<div class="md" dir="auto">${raw(md(m.content || ''))}</div>`}
      ${(m.citations || []).length ? html`<ul class="cite-list">${m.citations.map(c => html`<li><button type="button" class="cite" data-act="cite" data-chunk="${c.chunk_id}">[${c.n}] <bdi>${c.title}</bdi> · ${c.loc}</button>
        <span class="small ${c.verified ? 'ok' : 'warn'}">${c.check === 'quote_found' ? '✓ הציטוט נמצא במקור' : c.check === 'excerpt' ? 'קטע מהמקור' : c.check === 'quote_not_found' ? '⚠ הציטוט לא נמצא: בדקו במקור' : '⚠ בלי ציטוט'}</span>
        ${c.quote ? html`<q class="small" dir="auto">${c.quote}</q>` : ''}</li>`)}</ul>` : ''}</article>`) : ''}</div>
    <div id="cite-view" class="cite-view" aria-live="polite"></div>
    <form class="card form-stack" id="ask">
      <label>קורס<select name="course_id"><option value="">כל הקורסים</option>${cs.map(c => html`<option value="${c.id}" ${v?.session.course_id === c.id ? raw('selected') : ''}>${c.name}</option>`)}</select></label>
      <label>שאלה<textarea name="q" rows="2" required dir="auto" placeholder="למשל: מה ההבדל בין null ל-undefined?"></textarea></label>
      <div class="actions"><button class="btn btn-primary">לשאול</button></div>
      <p class="small muted" id="ask-note">${v?.provider || (await api('GET', '/api/ai')).primary ? 'נשלחים לספק: השאלה וקטעי המקור הרלוונטיים בלבד.' : 'אין ספק AI מחובר: יוצגו הקטעים המתאימים מהחומרים, בלי תשובה מנוסחת.'}</p>
    </form>
    ${past.length ? html`<details class="card"><summary>שאלות קודמות</summary><ul class="items">${past.map(p => html`<li class="item"><a href="#/ask?s=${p.id}" dir="auto">${p.first || 'שיחה'}</a><span class="small muted"> · ${p.updated_at.slice(0, 10)}</span></li>`)}</ul></details>` : ''}
  </div>`);
  const f = $('#ask', root);
  f.onsubmit = async e => {
    e.preventDefault();
    const btn = $('button', f); btn.disabled = true; btn.textContent = 'מחפש בחומרים…';
    try { const r = await api('POST', '/api/ask', { question: f.q.value, course_id: f.course_id.value || null, session_id: sid }); location.hash = `#/ask?s=${r.session.id}`; if (sid === r.session.id) askPage(root, _, new URLSearchParams(`s=${sid}`)); }
    catch (err) { toast(err.message, { error: true }); btn.disabled = false; btn.textContent = 'לשאול'; }
  };
  bind(root, { cite: async b => { const c = await api('GET', `/api/citations/${b.dataset.chunk}`); $('#cite-view', root).innerHTML = str(html`<article class="card cite-card"><p class="eyebrow"><bdi>${c.title}</bdi> · ${c.loc}${c.current ? '' : ' · גרסה קודמת של הקובץ'}</p><pre class="chunk" dir="auto">${c.text}</pre><a class="btn btn-sm" href="${c.href}">פתיחת הקובץ</a></article>`); $('#cite-view', root).scrollIntoView({ block: 'nearest' }); } });
}
