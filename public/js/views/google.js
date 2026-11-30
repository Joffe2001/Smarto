// "Google services": two separate connections with separate credentials and status.
//   Gemini: an API key from Google AI Studio, used by the local backend for tutoring, classification and question generation.
//   NotebookLM / Gemini Notebook: an OAuth sign-in to the user's own Google account, used only to create notebooks and upload sources.
// The saved key is never sent back to this page; only a 4-character hint. The reveal control shows only what is typed right now.
import { html, raw, str, api, toast, confirmDlg, $ } from '../util.js';
import { courses } from '../store.js';
import { bind, crumbs } from '../ui.js';

const LINKS = {
  key: 'https://aistudio.google.com/apikey', usage: 'https://aistudio.google.com/usage', spend: 'https://aistudio.google.com/spend',
  limits: 'https://aistudio.google.com/rate-limit', pricing: 'https://ai.google.dev/gemini-api/docs/pricing', permissions: 'https://myaccount.google.com/permissions',
  notebook: 'https://notebooklm.google.com/', nbdocs: 'https://developers.google.com/notebook/docs', console: 'https://console.cloud.google.com/',
  api: 'https://console.cloud.google.com/apis/library/notebook.googleapis.com', branding: 'https://console.cloud.google.com/auth/branding',
  audience: 'https://console.cloud.google.com/auth/audience', access: 'https://console.cloud.google.com/auth/scopes', clients: 'https://console.cloud.google.com/auth/clients',
};
const ext = (href, text) => html`<a href="${href}" target="_blank" rel="noopener noreferrer">${text}</a>`;
const STORAGE = { dpapi: 'מוצפן עם Windows DPAPI וקשור למשתמש Windows שלך', keychain: 'ב-Keychain של macOS', 'secret-service': 'ב-Keyring של לינוקס', file: 'בקובץ במחשב הזה, לא מוצפן, נגיש רק למשתמש שלך', env: 'ממשתנה סביבה (לא דרך המסך הזה)' };
const NB_SOURCE = { shared: 'האפליקציה המשותפת של Smarto', env: 'OAuth client של המפתח (פיילוט)', own: 'OAuth client מפרויקט Google Cloud שלך' };
const ago = iso => iso ? new Date(iso).toLocaleString('he-IL', { dateStyle: 'short', timeStyle: 'short' }) : '';

function geminiStatus(g) {
  if (!g.configured) return html`<span class="pill st-none">לא מחובר</span>`;
  const t = g.last_test;
  if (!t) return html`<span class="pill st-dev">מפתח שמור ${g.key_hint}, עוד לא נבדק</span>`;
  return t.ok ? html`<span class="pill st-ok">מחובר · נבדק ${ago(t.at)}</span>` : html`<span class="pill st-begin">הבדיקה נכשלה · ${ago(t.at)}</span>`;
}

export async function googlePage(root) {
  const d = await api('GET', '/api/google');
  const g = d.gemini, nb = d.notebook, cs = courses();
  const models = [...new Set([...g.models, ...(g.last_test?.listed || []).filter(m => /^gemini-/.test(m))])];
  const own = nb.client.source === 'own';
  root.innerHTML = str(html`<div class="page narrow">
    ${crumbs([['הגדרות', '#/settings'], ['שירותי Google']])}
    <h1>שירותי Google</h1>
    <p class="muted">שני חיבורים נפרדים, עם הרשאות נפרדות. אפשר לחבר אחד, את שניהם או אף אחד: הקבצים, הסידור והחיפוש בחומרים עובדים גם בלי חיבור.</p>

    <section class="card gcard" aria-labelledby="g-title">
      <div class="row-between"><h2 class="card-title" id="g-title">Gemini · הוראה, סיווג ויצירת שאלות</h2>${geminiStatus(g)}</div>
      <p class="small">מפתח API של Gemini נותן ל-Smarto להסביר, לבדוק תשובות ולהציע סיווג. הבקשות יוצאות מהמחשב שלך ישירות ל-Google. <strong>המפתח לא מחבר את NotebookLM</strong>, ומנוי צרכני (אפליקציית Gemini או מנוי Google AI) <strong>לא כולל</strong> שימוש ב-API: החיוב והמכסות של ה-API נקבעים בפרויקט של המפתח ב-AI Studio.</p>
      ${g.last_test && !g.last_test.ok ? html`<p class="notice notice-warn" role="alert">${g.last_test.message}</p>` : ''}
      ${g.last_test?.ok ? html`<p class="small ok-line" role="status">${g.last_test.message}</p>` : ''}
      ${g.key_source === 'env' ? html`<p class="small">המפתח מגיע ממשתנה הסביבה <code dir="ltr">GEMINI_API_KEY</code>. כדי לשנות אותו, שנו את המשתנה.</p>` : html`
      <details class="howto" ${g.configured ? '' : raw('open')}><summary>${g.configured ? 'החלפת מפתח' : 'איך מקבלים מפתח'}</summary>
        <ol class="small"><li>פתחו את ${ext(LINKS.key, 'דף מפתחות ה-API ב-Google AI Studio')} והתחברו עם חשבון Google.</li>
          <li>לחצו "Create API key". אם תתבקשו, בחרו או צרו פרויקט.</li><li>העתיקו את המפתח והדביקו אותו כאן. הוא נשמר רק במחשב הזה.</li></ol>
        <form id="g-form" class="form-stack" autocomplete="off">
          <label for="g-key">מפתח API של Gemini</label>
          <div class="key-row"><input id="g-key" type="password" dir="ltr" autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="${g.configured ? 'מפתח חדש שיחליף את הקיים' : 'הדביקו כאן את המפתח'}" aria-describedby="g-key-help">
            <button type="button" class="btn btn-sm" data-act="reveal" aria-pressed="false" aria-controls="g-key">הצגה</button></div>
          <p class="small muted" id="g-key-help">"הצגה" מראה רק את מה שהדבקתם עכשיו. מפתח שכבר נשמר לא נשלח חזרה למסך.</p>
          <div class="actions"><button class="btn btn-primary">${g.configured ? 'החלפה ובדיקה' : 'שמירה ובדיקה'}</button></div>
        </form></details>`}
      ${g.configured ? html`<dl class="facts-list small">
          <div><dt>מפתח</dt><dd><bdi dir="ltr">${g.key_hint}</bdi>${g.saved_at ? ` · נשמר ${ago(g.saved_at)}` : ''}</dd></div>
          <div><dt>איפה נשמר</dt><dd>${STORAGE[g.key_source] || g.key_source}</dd></div></dl>
        <label class="small">מודל<select id="g-model">${models.map(m => html`<option value="${m}" ${m === g.model ? raw('selected') : ''}>${m}${m === 'gemini-3.8-flash' ? ' (ברירת מחדל)' : ''}</option>`)}</select></label>
        <label class="small check"><input type="checkbox" id="g-consent" ${g.consent ? raw('checked') : ''}> מאשר/ת לשלוח ל-Gemini קטעים מהחומרים שלי כשאני לומד/ת (בלי זה Smarto לא ישלח תוכן)</label>
        <div class="actions">
          <button class="btn btn-sm" data-act="test">בדיקת חיבור</button>
          <button class="btn btn-sm" data-act="test-gen">בדיקה עם תשובה קצרה…</button>
          ${g.key_source !== 'env' ? html`<button class="btn btn-sm" data-act="remove">הסרת המפתח</button>` : ''}</div>
        <p class="small muted">"בדיקת חיבור" מבקשת מ-Google את רשימת המודלים: לא נשלח תוכן ולא נוצר טקסט. "בדיקה עם תשובה קצרה" שולחת משפט בדיקה קבוע ומבקשת תשובה של מילה אחת: זו בקשה אמיתית שעשויה להיות מחויבת.</p>` : ''}
      <details class="small"><summary>עלויות ומגבלות</summary><ul>
        <li>ל-Gemini API יש שכבה חינמית עם מגבלות קצב, ושכבה בתשלום. לפי Google, בשכבה החינמית התוכן עשוי לשמש לשיפור המוצרים שלהם. ${ext(LINKS.pricing, 'תמחור')}</li>
        <li>שימוש: ${ext(LINKS.usage, 'Usage')} · תקרת הוצאה: ${ext(LINKS.spend, 'Spend')} · מגבלות קצב: ${ext(LINKS.limits, 'Rate limits')}</li>
        <li>בנוסף, ל-Smarto יש תקציב משלו שעוצר קריאות לפני שהן יוצאות: <a href="#/settings/ai">המורה ו-AI ← תקציב</a>. זו לא הגבלה אצל Google.</li></ul></details>
    </section>

    <section class="card gcard" aria-labelledby="n-title">
      <div class="row-between"><h2 class="card-title" id="n-title">NotebookLM · מחברות ומקורות</h2>
        <span>${nb.connected ? html`<span class="pill st-ok">מחובר</span>` : html`<span class="pill st-none">לא מחובר</span>`} <span class="pill st-review">תצוגה מקדימה של Google</span></span></div>
      <p class="small">חיבור נפרד לחשבון Google שלך, דרך Gemini Notebook API. הוא יוצר מחברת לכל קורס ומעלה אליה קבצים. מפתח Gemini לא מספיק לזה, ו-Smarto לא צריך את החיבור הזה כדי ללמד.</p>
      ${nb.last_error ? html`<p class="notice notice-warn" role="alert">${{ not_eligible: 'החשבון שחובר הוא חשבון Workspace (מוסדי או של בית ספר), ו-Google לא תומכת בו בתצוגה המקדימה. אפשר להשתמש בקישור ידני ובהורדת קבצים למטה, או להתחבר עם חשבון Google אישי.', account_not_found: 'החשבון עוד לא נכנס ל-Gemini Notebook. פתחו את NotebookLM פעם אחת עם החשבון ונסו שוב.', auth: 'ההרשאה פגה או בוטלה. צריך להתחבר מחדש.' }[nb.last_error.code] || nb.last_error.message || nb.last_error.code}</p>` : ''}
      <details class="small"><summary>איזה חשבון מתאים?</summary><ul>
        <li><strong>חשבון Google אישי</strong> (בדרך כלל ‎@gmail.com): נתמך בתצוגה המקדימה.</li>
        <li><strong>חשבון מנוהל</strong> של מוסד לימודים, עבודה או ארגון (Google Workspace): לא נתמך כרגע ב-API, גם אם NotebookLM עצמו עובד בו בדפדפן.</li>
        <li>לפני החיבור צריך להיכנס פעם אחת ל-${ext(LINKS.notebook, 'NotebookLM')} עם אותו חשבון.</li></ul></details>
      ${nb.connected ? html`<p class="small">מחובר דרך ${NB_SOURCE[nb.client.source] || 'OAuth'}. ההרשאה נשמרת ${STORAGE[nb.storage] || 'במחשב הזה'}.</p>
        <div class="actions"><button class="btn btn-sm" data-act="nb-disconnect">ניתוק במחשב הזה</button><button class="btn btn-sm" data-act="nb-revoke">ניתוק וביטול הגישה ב-Google…</button></div>
        <p class="small muted">"ניתוק במחשב הזה" מוחק את ההרשאה מהמחשב בלבד: Google עדיין רושם ש-Smarto קיבל גישה. "ביטול הגישה" מבקש גם מ-Google לבטל את ההרשאה. אפשר תמיד לבדוק ולבטל ב-${ext(LINKS.permissions, 'הרשאות חשבון Google')}.</p>`
      : nb.client.configured ? html`<div class="actions"><button class="btn btn-primary" data-act="nb-connect">התחברות עם חשבון Google</button></div>
        <p class="small muted">דרך ${NB_SOURCE[nb.client.source]}. ייפתח דף של Google; אחרי האישור חוזרים לכאן. ההרשאה המבוקשת: יצירה וקריאה של מחברות ומקורות ב-NotebookLM בלבד.</p>`
      : html`<p class="notice" role="status"><strong>החיבור בלחיצה אחת עוד לא זמין.</strong> האפליקציה המשותפת של Smarto עוד לא הוגדרה ואושרה אצל Google. עד אז אפשר: (1) להשתמש בקישור ידני ובהורדת קבצים למטה, בלי שום התחברות; או (2) הגדרה מתקדמת עם פרויקט Google Cloud משלך.</p>`}
      ${!nb.connected ? html`<details class="small" ${own ? raw('open') : ''}><summary>הגדרה מתקדמת: פרויקט Google Cloud משלך</summary>
        <ol>
          <li>פתחו את ${ext(LINKS.console, 'Google Cloud Console')} וצרו פרויקט (למשל smarto-personal). לא צריך להפעיל חיוב.</li>
          <li>הפעילו את ${ext(LINKS.api, 'Gemini Notebook API')} בפרויקט.</li>
          <li>${ext(LINKS.branding, 'Branding')}: שם אפליקציה ומייל. ${ext(LINKS.audience, 'Audience')}: External, מצב Testing, והוסיפו את החשבון האישי שלכם כ-Test user.</li>
          <li>${ext(LINKS.access, 'Data access')}: הוסיפו את ה-scope <code dir="ltr">https://www.googleapis.com/auth/notebook</code>.</li>
          <li>${ext(LINKS.clients, 'Clients')}: Create client ← סוג <strong>Desktop app</strong>. העתיקו את ה-Client ID וה-Client secret לכאן.</li>
        </ol>
        <p class="muted">במצב Testing, Google מבטלת את ההרשאה אחרי 7 ימים, וצריך להתחבר שוב. ה-client secret של אפליקציית Desktop לא נחשב סודי לפי Google, אבל Smarto שומר אותו יחד עם שאר האישורים.</p>
        <form id="nb-client" class="form-stack" autocomplete="off">
          <label>Client ID<input name="id" dir="ltr" autocomplete="off" spellcheck="false" placeholder="${own ? nb.client.id_hint : '….apps.googleusercontent.com'}"></label>
          <label>Client secret<input name="secret" type="password" dir="ltr" autocomplete="off" spellcheck="false"></label>
          <div class="actions"><button class="btn btn-sm">שמירה</button>${own ? html`<button type="button" class="btn btn-sm" data-act="nb-client-remove">הסרת ה-client שלי</button>` : ''}</div>
        </form></details>` : ''}
      <h3 class="small-title">קורסים</h3>
      <ul class="items">${cs.map(c => { const m = nb.map[c.id] || {}; const st = nb.sync.filter(x => x.course_id === c.id); const link = nb.manual[c.id] || '';
        return html`<li class="item nb-course"><div class="item-main"><bdi>${c.name}</bdi>
          <div class="item-meta">${nb.connected ? (m.notebook ? `מחברת: ${m.notebook}` : 'עוד אין מחברת') + (st.length ? ' · ' + st.map(x => `${x.state}: ${x.n}`).join(' · ') : '') : link ? html`${ext(link, 'פתיחת המחברת שקישרתי')}` : 'אין קישור למחברת'}</div>
          <div class="nb-manual"><label class="small">קישור ידני למחברת<input data-manual="${c.id}" dir="ltr" value="${link}" placeholder="https://notebooklm.google.com/notebook/…"></label>
            <a class="btn btn-sm" href="/api/download/notebook-files/${c.id}${m.include_solutions ? '?solutions=1' : ''}" download>הורדת קבצי הקורס</a></div></div>
          <div class="nb-actions"><label class="small"><input type="checkbox" data-sol="${c.id}" ${m.include_solutions ? raw('checked') : ''}> לכלול פתרונות</label>
          ${nb.connected ? html`<button class="btn btn-sm" data-act="nb-sync" data-id="${c.id}" ${nb.syncing ? raw('disabled') : ''}>${nb.syncing === c.id ? 'מעלה…' : 'העלאה למחברת'}</button><button class="btn btn-sm" data-act="nb-refresh" data-id="${c.id}">רענון מצב</button>` : ''}</div></li>`; })}</ul>
      <p class="small muted">בלי חיבור: מורידים את קבצי הקורס, מעלים אותם ב-NotebookLM בעצמכם ושומרים כאן את הקישור. פתרונות לא נכללים, אלא אם סימנתם.</p>
    </section>
  </div>`);

  const key = $('#g-key', root);
  $('#g-form', root)?.addEventListener('submit', async e => {
    e.preventDefault();
    const v = key.value.trim(); if (!v) return toast('הדביקו מפתח');
    try { await api('PUT', '/api/ai/key/gemini', { key: v }); } catch (err) { return toast(err.message, { error: true }); }
    key.value = ''; // the typed key does not stay in the page
    if (!g.consent && !(await api('GET', '/api/ai')).primary) await api('PUT', '/api/settings/ai.primary', { value: 'gemini' });
    await api('POST', '/api/ai/test/gemini', {}); googlePage(root);
  });
  bind(root, {
    reveal: b => { const on = key.type === 'password'; key.type = on ? 'text' : 'password'; b.setAttribute('aria-pressed', String(on)); b.textContent = on ? 'הסתרה' : 'הצגה'; },
    test: async () => { await api('POST', '/api/ai/test/gemini', {}); googlePage(root); },
    'test-gen': async () => {
      if (!await confirmDlg('בדיקה עם תשובה קצרה', 'Smarto ישלח ל-Gemini את המשפט הקבוע "Connection test from Smarto. Reply OK." ויבקש תשובה של מילה אחת. לא נשלח שום דבר מהחומרים שלך. זו בקשה אמיתית: אם הפרויקט שלך בשכבה בתשלום, היא עשויה להיות מחויבת (סכום זניח), ובשכבה החינמית היא נספרת במכסה.', 'לשלוח בדיקה')) return;
      await api('POST', '/api/ai/test/gemini', { generate: true }); googlePage(root);
    },
    remove: async () => { if (!await confirmDlg('הסרת המפתח', 'המפתח יימחק מהמחשב הזה. הוא עדיין קיים ב-Google AI Studio: כדי לבטל אותו לגמרי, מחקו אותו שם.', 'הסרה')) return; await api('PUT', '/api/ai/key/gemini', { key: '' }); toast('המפתח הוסר מהמחשב'); googlePage(root); },
    'nb-connect': async () => { try { const r = await api('POST', '/api/notebook/connect'); window.open(r.url, '_blank', 'noopener'); } catch (e) { toast(e.message, { error: true }); } },
    'nb-disconnect': async () => { await api('POST', '/api/notebook/disconnect', {}); toast('ההרשאה נמחקה מהמחשב הזה'); googlePage(root); },
    'nb-revoke': async () => {
      if (!await confirmDlg('ביטול הגישה ב-Google', 'Smarto יבקש מ-Google לבטל את ההרשאה וימחק אותה מהמחשב. המחברות והקבצים שכבר הועלו נשארים ב-NotebookLM.', 'ביטול הגישה')) return;
      const r = await api('POST', '/api/notebook/disconnect', { revoke: true });
      toast(r.revoked ? 'הגישה בוטלה ב-Google ונמחקה מהמחשב' : 'נמחק מהמחשב. Google לא אישר את הביטול: בדקו בהרשאות החשבון.', r.revoked ? {} : { error: true }); googlePage(root);
    },
    'nb-client-remove': async () => { await api('PUT', '/api/notebook/client', { id: '' }); googlePage(root); },
    'nb-sync': async b => { try { const r = await api('POST', `/api/notebook/sync/${b.dataset.id}`); toast(r.started ? `מעלה ${r.files} קבצים ברקע` : 'העלאה אחרת עדיין רצה'); } catch (e) { toast(e.message, { error: true }); } setTimeout(() => googlePage(root), 1500); },
    'nb-refresh': async b => { await api('POST', `/api/notebook/refresh/${b.dataset.id}`); googlePage(root); },
  });
  $('#nb-client', root)?.addEventListener('submit', async e => { e.preventDefault(); const f = e.target; if (!f.id.value.trim()) return toast('הדביקו Client ID'); await api('PUT', '/api/notebook/client', { id: f.id.value, secret: f.secret.value }); googlePage(root); });
  root.onchange = async e => {
    const t = e.target;
    if (t.id === 'g-model') { await api('PUT', '/api/settings/ai.gemini.model', { value: t.value }); toast('המודל נשמר'); }
    if (t.id === 'g-consent') await api('PUT', '/api/settings/ai.gemini.consent', { value: t.checked ? '1' : '' });
    if (t.dataset.sol) await api('PUT', `/api/notebook/map/${t.dataset.sol}`, { notebook: nb.map[t.dataset.sol]?.notebook || '', include_solutions: t.checked });
    if (t.dataset.manual) { try { await api('PUT', `/api/notebook/manual/${t.dataset.manual}`, { url: t.value }); toast(t.value ? 'הקישור נשמר' : 'הקישור הוסר'); } catch (err) { toast(err.message, { error: true }); } }
  };
}
