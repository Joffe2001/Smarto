// Writes ORIGINAL synthetic study files for the bulk-import tests and the classification eval. No real course material.
// Office files are minimal OOXML packages (content types + relationships + parts); PDFs come from test/make_import_pdfs.py (Chromium print).
// Usage: node test/make_import_fixtures.mjs [out-dir]   (default: test/fixtures/import)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeZip } from '../server/zip.js';

const out = process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'import');
fs.mkdirSync(path.join(out, 'שיעורים'), { recursive: true });
fs.mkdirSync(path.join(out, 'הורדות'), { recursive: true });
const w = (name, data) => fs.writeFileSync(path.join(out, name), data);
const x = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const zip = (name, entries) => writeZip(path.join(out, name), entries.map(([n, d]) => ({ name: n, data: Buffer.from(d) })));

// ---- DOCX: paragraphs; [h] marks a Heading1 paragraph ----
function docx(name, paras) {
  const body = paras.map(p => { const h = p.startsWith('[h]'); const t = h ? p.slice(3) : p; return `<w:p>${h ? '<w:pPr><w:pStyle w:val="Heading1"/><w:bidi/></w:pPr>' : '<w:pPr><w:bidi/></w:pPr>'}<w:r><w:rPr><w:rtl/></w:rPr><w:t xml:space="preserve">${x(t)}</w:t></w:r></w:p>`; }).join('');
  zip(name, [
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'],
    ['word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`],
  ]);
}
// ---- PPTX: slides = [[title, ...bullets]] ----
function pptx(name, slides) {
  const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
  const sp = (i, txt, title) => `<p:sp><p:nvSpPr><p:cNvPr id="${i + 2}" name="t${i}"/><p:cNvSpPr/><p:nvPr>${title ? '<p:ph type="title"/>' : ''}</p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:p><a:r><a:t>${x(txt)}</a:t></a:r></a:p></p:txBody></p:sp>`;
  const slideXml = s => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld ${NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${s.map((t, i) => sp(i, t, i === 0)).join('')}</p:spTree></p:cSld></p:sld>`;
  const rel = (id, type, target) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
  const rels = items => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items}</Relationships>`;
  zip(name, [
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>${slides.map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join('')}</Types>`],
    ['_rels/.rels', rels(rel('rId1', 'officeDocument', 'ppt/presentation.xml'))],
    ['ppt/presentation.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation ${NS}><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 1}"/>`).join('')}</p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/></p:presentation>`],
    ['ppt/_rels/presentation.xml.rels', rels(slides.map((_, i) => rel(`rId${i + 1}`, 'slide', `slides/slide${i + 1}.xml`)).join(''))],
    ...slides.map((s, i) => [`ppt/slides/slide${i + 1}.xml`, slideXml(s)]),
  ]);
}

const VARS = [
  ['שיעור 2: משתנים ב-JavaScript', 'משתנה הוא שם שמצביע על ערך בזיכרון'],
  ['let ו-const', 'let יוצר משתנה שאפשר להציב בו ערך חדש', 'const יוצר קישור קבוע: אי אפשר להציב בו ערך אחר', 'ההבדל בין let ל-const חשוב כשקוראים קוד של אחרים'],
  ['null ו-undefined', 'משתנה שהוכרז ולא קיבל ערך מחזיק undefined', 'null הוא ערך שמציבים בכוונה כדי לומר "אין ערך"', 'typeof null מחזיר object, וזו טעות היסטורית בשפה'],
  ['תרגול קצר', 'מה ידפיס הקוד: let x; console.log(x);'],
];
pptx('שיעורים/שיעור 2 - משתנים.pptx', VARS);
// Byte-identical copy in another folder (exact duplicate).
fs.copyFileSync(path.join(out, 'שיעורים/שיעור 2 - משתנים.pptx'), path.join(out, 'הורדות/lesson2 (1).pptx'));
// Same opening title, changed text: a new version when imported after the original is in the library.
pptx('v2/שיעור 2 - משתנים (מעודכן).pptx', [VARS[0], [...VARS[1], 'עדכון: var הוא הדרך הישנה, ועדיף להימנע ממנו'], VARS[2], VARS[3]]);

docx('שיעורים/קריאה - לולאות.docx', ['[h]לולאות: חזרה על קוד', 'לולאה מאפשרת להריץ אותו קטע קוד כמה פעמים בלי לכתוב אותו שוב. בשפת JavaScript יש כמה סוגי לולאות.', '[h]לולאת for', 'לולאת for מתאימה כשיודעים מראש כמה פעמים לחזור. יש בה אתחול, תנאי וקידום. לדוגמה, ספירה מ-0 עד 9 מדפיסה עשרה מספרים.', '[h]לולאת while', 'לולאת while ממשיכה כל עוד התנאי מתקיים. אם התנאי לא הופך לשקר לעולם, נקבל לולאה אינסופית, ולכן צריך לוודא שמשהו בתוך הלולאה משנה את התנאי.', 'בחירה בין for לבין while היא שאלה של קריאות: for כשיש מונה, while כשמחכים למצב.']);
// Misleading file name: called "summary", the content is an exercise sheet.
docx('הורדות/סיכום לולאות.docx', ['[h]תרגיל 3: לולאות', 'שאלה 1: כתבו לולאת for שמדפיסה את המספרים 1 עד 5.', 'שאלה 2: מה ההבדל בין לולאת while ללולאת for? תנו דוגמה.', 'שאלה 3: מה יקרה אם בלולאת while התנאי תמיד אמת?', 'שאלה 4: כתבו לולאה שסוכמת את המספרים הזוגיים במערך.']);
docx('הורדות/פתרון תרגיל 3.docx', ['[h]פתרון תרגיל 3: לולאות', 'פתרון שאלה 1: for (let i = 1; i <= 5; i++) console.log(i);', 'פתרון שאלה 2: for מתאימה כשמספר החזרות ידוע מראש; while מתאימה כשממשיכים עד שמצב מסוים משתנה.', 'פתרון שאלה 3: הלולאה לא תיעצר: לולאה אינסופית.', 'פתרון שאלה 4: מאתחלים סכום ל-0, עוברים על המערך ומוסיפים רק מספרים שהשארית שלהם בחילוק ב-2 היא 0.']);
w('שיעורים/תנאים.md', '# תנאים: if ו-else\n\nמשפט if מריץ קוד רק כשהתנאי מתקיים. else מריץ קוד אחר כשהתנאי לא מתקיים.\n\n## אופרטורי השוואה\n\n=== בודק שוויון של ערך וגם של סוג. == ממיר סוגים לפני ההשוואה, ולכן עדיף ===.\n\n## תנאים מקוננים\n\nאפשר לשים if בתוך if, אבל קוד עם הרבה רמות קשה לקריאה. עדיף לפצל לתנאים פשוטים.\n');
w('סיכום מערכות מידע - ERP ו-CRM.md', '# סיכום: מערכות ERP ו-CRM\n\nמערכת ERP מרכזת את תהליכי הליבה של הארגון: רכש, מלאי, כספים וייצור, על בסיס נתונים אחד.\n\nמערכת CRM מנהלת את הקשר עם הלקוחות: פניות, מכירות ושירות.\n\n## ההבדל\n\nERP מסתכלת פנימה על התפעול; CRM מסתכלת החוצה על הלקוח. בארגון גדול שתי המערכות מחוברות.\n');
// Mixed-topic document: programming and information systems in equal measure (should ask, not guess).
w('הורדות/מאמר - טכנולוגיה בארגון.html', '<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8"><title>טכנולוגיה בארגון</title><body><h1>טכנולוגיה בארגון</h1><p>מערכת ERP ומערכת CRM נבנות על ידי מתכנתים. מתכנת שכותב לולאות ותנאים בקוד של מערכת ERP צריך להבין גם את תהליכי הארגון.</p><p>בקוד של מערכת CRM יש משתנים, לולאות ותנאים, ובארגון יש ERP ו-CRM.</p></body></html>');
w('הורדות/רשימת קניות.txt', 'חלב\nלחם\nעגבניות\nקפה\nלזכור להתקשר לבנק לפני יום חמישי\n');
// The folder name suggests a course; the content does not (filename/path are clues only).
w('שיעורים/מבוא לתכנות - הערות.txt', 'פגישה עם הקבוצה ביום שלישי בספרייה. להביא מחשב ומטען.\n');
fs.writeFileSync(path.join(out, 'הורדות/מצגת ישנה.ppt'), Buffer.from('D0CF11E0A1B11AE1000000000000000000000000000000003E000300FEFF0900', 'hex')); // legacy OLE header only
fs.writeFileSync(path.join(out, 'הורדות/פגום.docx'), Buffer.from('PK\u0003\u0004 this is not a complete zip archive'));
console.log('import fixtures written to', out);
