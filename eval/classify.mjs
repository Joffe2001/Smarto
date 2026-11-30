// Held-out labelled cases for the local classifier. Written after the classifier was tuned on test/fixtures/import and NOT used for tuning.
// Measures what matters for the review flow: when Smarto says "confident", is it right? How much is sent to review?
// Usage: node eval/classify.mjs        (exit code 1 if any confident placement is wrong)
import { classify } from '../server/classify.js';

let id = 0;
const T = (name, extra = {}) => ({ id: ++id, name, aliases: [], keywords: [], parent_id: null, ...extra });
const acc = { id: 101, name: 'חשבונאות פיננסית', code: '', planned: false, topics: [] };
const psy = { id: 102, name: 'מבוא לפסיכולוגיה', code: '', planned: false, topics: [] };
const db = { id: 103, name: 'מסדי נתונים', code: '', planned: false, topics: [] };
const eco = { id: 104, name: 'מיקרו כלכלה', code: '', planned: true, topics: [] };
const add = (c, t) => (c.topics.push(t), t);
const bal = add(acc, T('מאזן', { keywords: ['נכסים', 'התחייבויות', 'הון עצמי'] }));
add(acc, T('דוח רווח והפסד', { keywords: ['הכנסות', 'הוצאות'] }));
add(acc, T('פחת', { parent_id: bal.id, keywords: ['רכוש קבוע'] }));
add(psy, T('זיכרון', { keywords: ['זיכרון עבודה', 'קידוד', 'שליפה'] }));
add(psy, T('התניה קלאסית', { aliases: ['פבלוב'], keywords: ['גירוי', 'תגובה'] }));
const sql = add(db, T('SQL', { keywords: ['SELECT', 'WHERE', 'JOIN'] }));
add(db, T('נרמול', { keywords: ['תלות', 'מפתח ראשי'] }));
add(db, T('JOIN', { parent_id: sql.id }));
add(eco, T('היצע וביקוש', { keywords: ['מחיר', 'כמות', 'עקומה'] }));
add(eco, T('גמישות', { keywords: ['גמישות המחיר'] }));
const courses = [acc, psy, db, eco];
const C = { acc: 101, psy: 102, db: 103, eco: 104, none: null };

// chunk helpers
const slides = (...s) => s.map((x, i) => ({ ord: i, loc_type: 'slide', loc: `שקופית ${i + 1}`, heading: x[0], text: x.join('\n') }));
const doc = (...p) => p.map((x, i) => ({ ord: i, loc_type: 'section', loc: `קטע ${i + 1}`, heading: x.startsWith('#') ? x.slice(1).trim().split('\n')[0] : '', text: x.replace(/^#/, '') }));
const page = (...p) => p.map((x, i) => ({ ord: i, loc_type: 'page', loc: `עמוד ${i + 1}`, heading: '', text: x }));

// expect: { course: key, type, confident?: true|false } — "confident: false" means the right answer is to ask.
const CASES = [
  ['מצגת שיעור 1.pptx', slides(['המאזן', 'המאזן מציג נכסים, התחייבויות והון עצמי ביום מסוים'], ['נכסים', 'נכסים שוטפים ונכסים לא שוטפים'], ['התחייבויות והון עצמי', 'סך הנכסים שווה לסך ההתחייבויות וההון העצמי']), { course: 'acc', type: 'slides', confident: true }],
  ['pachat.docx', doc('#פחת קו ישר', 'פחת מחלק את עלות הרכוש הקבוע על פני שנות השימוש. בשיטת הקו הישר הפחת השנתי קבוע.', 'רכוש קבוע מוצג במאזן בעלות בניכוי פחת שנצבר. זו לא הערכה של שווי השוק.'), { course: 'acc', type: 'reading', confident: true }],
  ['סיכום.pdf', page('תרגיל 4 בחשבונאות\nשאלה 1: חשבו את הפחת השנתי של מכונה שעלתה 50,000.\nשאלה 2: הציגו את המאזן לאחר רכישת רכוש קבוע.\nשאלה 3: מה ההבדל בין הוצאה לבין נכס?'), { course: 'acc', type: 'exercise', confident: true }],
  ['פתרונות תרגיל 4.pdf', page('פתרון תרגיל 4\nשאלה 1: 50,000 חלקי 10 שנים = 5,000 פחת בשנה.\nשאלה 2: נכסים גדלים ברכוש קבוע ומזומן קטן.'), { course: 'acc', type: 'solution', confident: true }],
  ['lecture3.pptx', slides(['זיכרון', 'שלושה שלבים: קידוד, אחסון ושליפה'], ['זיכרון עבודה', 'זיכרון עבודה מחזיק מעט פריטים לזמן קצר'], ['שליפה', 'שליפה מוצלחת תלויה ברמזים מהקידוד']), { course: 'psy', type: 'slides', confident: true }],
  ['pavlov.md', doc('#התניה קלאסית', 'פבלוב הראה שגירוי ניטרלי יכול לעורר תגובה אחרי שהוצמד לגירוי טבעי. הכלב למד לרייר לשמע פעמון.', 'כיבוי מתרחש כשהגירוי המותנה מופיע שוב ושוב בלי הגירוי הטבעי. התגובה נחלשת עם הזמן.'), { course: 'psy', type: 'reading', confident: true }],
  ['מטלה 2.pdf', page('מטלה 2: SQL\nמועד הגשה: יום ראשון. המטלה שווה 15% מהציון.\nכתבו שאילתת SELECT עם WHERE שמחזירה את כל הסטודנטים מעל ציון 80.\nכתבו JOIN בין טבלת סטודנטים לטבלת קורסים.'), { course: 'db', type: 'assignment', confident: true }],
  ['normalization.docx', doc('#נרמול', 'נרמול מפרק טבלה גדולה לטבלאות קטנות כדי למנוע כפילות. כל טבלה מתארת ישות אחת.', 'תלות חלקית במפתח ראשי מורכב מפרה את הצורה הנורמלית השנייה. מפרקים את הטבלה כך שכל עמודה תלויה במפתח כולו.'), { course: 'db', type: 'reading', confident: true }],
  ['joins.pptx', slides(['JOIN', 'מחבר שורות משתי טבלאות לפי עמודה משותפת'], ['INNER JOIN', 'מחזיר רק שורות עם התאמה'], ['LEFT JOIN', 'מחזיר את כל השורות מהטבלה השמאלית']), { course: 'db', type: 'slides', confident: true }],
  ['supply-demand.pdf', page('היצע וביקוש\nעקומת הביקוש יורדת: כשהמחיר עולה, הכמות המבוקשת יורדת. עקומת ההיצע עולה.\nשיווי משקל הוא המחיר שבו הכמות המבוקשת שווה לכמות המוצעת. במחיר גבוה יותר נוצר עודף היצע.'), { course: 'eco', type: 'reading', confident: true, future: true }],
  // Filename suggests one course, content is another.
  ['חשבונאות - שיעור 5.pptx', slides(['זיכרון', 'קידוד ושליפה'], ['זיכרון עבודה', 'קיבולת מוגבלת']), { course: 'psy', type: 'slides', confident: true }],
  ['psychology notes.docx', doc('#מאזן', 'במאזן הנכסים שווים להתחייבויות ולהון העצמי. כל עסקה משנה לפחות שני סעיפים.', 'הון עצמי גדל כשיש רווח ונקטן כשיש הפסד. דוח רווח והפסד מסביר את השינוי.'), { course: 'acc', type: 'reading', confident: true }],
  // Mixed topic documents: should ask.
  ['מאמר.pdf', page('פסיכולוגיה וחשבונאות\nמחקרים על זיכרון עבודה מראים שמנהלים שוכחים פרטים מהמאזן. גירוי ותגובה משפיעים על קבלת החלטות. נכסים והתחייבויות מוצגים בצורה שמקלה על שליפה מהזיכרון.\nהתניה קלאסית משמשת בפרסום, ודוח רווח והפסד נקרא טוב יותר עם רמזים.'), { course: 'none', confident: false }],
  ['db-and-econ.docx', doc('#נתונים וכלכלה', 'שאילתת SELECT עם WHERE מחזירה מחירים וכמויות. JOIN מחבר טבלת מחיר עם טבלת כמות כדי לחשב עקומה של ביקוש. בניתוח היצע וביקוש משתמשים בנתונים רבים.'), { course: 'none', confident: false }],
  // Unrelated or empty of course content.
  ['todo.txt', page('לקנות מתנה לאמא\nלתאם תור לרופא\nלשלם חשבון חשמל'), { course: 'none', confident: false }],
  ['מסדי נתונים - הערות.txt', page('נפגשים ביום רביעי בשעה 18:00 בקפטריה.'), { course: 'none', confident: false }],
  ['scan.pdf', page('a b c 1 2'), { course: 'none', confident: false }],
  // Weak evidence: one passing mention.
  ['article.html', doc('#חדשות', 'הכתבה עוסקת בשוק הדיור. אחד המרואיינים הזכיר את המאזן של החברה שלו בקצרה.'), { course: 'acc', confident: false }],
  // Syllabus and summary.
  ['syllabus.pdf', page('סילבוס הקורס מבוא לפסיכולוגיה\nדרישות הקורס: נוכחות ו-3 מטלות.\nמרכיבי הציון: מבחן 70%, מטלות 30%.\nנושאים: זיכרון, התניה קלאסית.'), { course: 'psy', type: 'syllabus', confident: true }],
  ['סיכום גמישות.docx', doc('#סיכום: גמישות', 'גמישות המחיר מודדת כמה הכמות המבוקשת משתנה כשהמחיר משתנה. גמישות גבוהה פירושה תגובה חזקה לשינוי מחיר.'), { course: 'eco', type: 'summary', confident: true, future: true }],
  // English content.
  ['week2.pptx', slides(['SQL basics', 'SELECT columns FROM table WHERE condition'], ['JOIN', 'combine rows from two tables'], ['WHERE', 'filter rows before grouping']), { course: 'db', type: 'slides', confident: true }],
  // Exercises with English numbering.
  ['hw-db.pdf', page('Exercise sheet\nQuestion 1: write a SELECT with WHERE.\nQuestion 2: explain INNER JOIN vs LEFT JOIN.\nQuestion 3: when is a table not normalized?'), { course: 'db', type: 'exercise', confident: true }],
  // Short ambiguous note: course clear, type unclear.
  ['note.md', doc('#פחת', 'פחת. רכוש קבוע.'), { course: 'acc', confident: false }],
  ['transcript.vtt', [{ ord: 0, loc_type: 'time', loc: '0:00–1:00', heading: '', text: 'היום נדבר על זיכרון עבודה ועל קידוד ושליפה. זיכרון עבודה מחזיק מעט פריטים.' }], { course: 'psy', type: 'transcript', confident: true }],
];

const rows = CASES.map(([name, chunks, exp]) => {
  const r = classify({ name, relPath: '', chunks }, { courses });
  const wantConf = exp.confident;
  const courseRight = (r.course_id ?? null) === C[exp.course] || (!wantConf && r.course_id == null);
  const typeRight = !exp.type || r.material_type === exp.type;
  return { name, exp, r, confidentWrong: r.confidence === 'confident' && (r.course_id !== C[exp.course] || !typeRight || wantConf === false),
    missed: wantConf && r.confidence !== 'confident', suggestionRight: r.confidence !== 'confident' && (r.suggested_course_id ?? null) === C[exp.course], courseRight, typeRight };
});
const conf = rows.filter(x => x.r.confidence === 'confident');
const shouldAsk = rows.filter(x => x.exp.confident === false);
const out = {
  cases: rows.length,
  confident: conf.length,
  confident_correct: conf.filter(x => !x.confidentWrong).length,
  confident_wrong: conf.filter(x => x.confidentWrong).map(x => `${x.name}: got course ${x.r.course_id}, type ${x.r.material_type}`),
  sent_to_review: rows.length - conf.length,
  should_ask_and_asked: shouldAsk.filter(x => x.r.confidence !== 'confident').length + '/' + shouldAsk.length,
  confident_expected_but_asked: rows.filter(x => x.missed).map(x => `${x.name}: ${x.r.reasons.join(' ')}`),
  type_accuracy_on_typed_cases: `${rows.filter(x => x.exp.type && x.typeRight).length}/${rows.filter(x => x.exp.type).length}`,
  future_flagged: rows.filter(x => x.exp.future).every(x => x.r.future),
};
console.log(JSON.stringify(out, null, 2));
process.exitCode = out.confident_wrong.length ? 1 : 0;
