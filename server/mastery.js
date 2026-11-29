// Learning state from evidence only (attempts), recomputed on every read. No clicks, no reading time, no percentages.
// Voided attempts and attempts on invalidated questions never count. Hinted successes count as practice, not as independent evidence.
export const STATES = {
  not_assessed: 'לא נבדק עדיין',
  beginning: 'בתחילת הדרך',
  developing: 'מתפתח',
  demonstrated: 'הבנה הודגמה',
  review: 'מומלץ לחזור',
};
const DAY = 864e5;

export function topicMastery(attempts, { now = Date.now(), stale = false } = {}) {
  const valid = attempts.filter(a => !a.voided && a.verdict && a.verdict !== 'ungraded' && a.question_status !== 'invalid').sort((a, b) => a.created_at.localeCompare(b.created_at));
  const counts = { attempts: valid.length, independent_correct: 0, distinct_questions: 0, formats: 0, retrieval_ok: 0, hinted_correct: 0 };
  if (!valid.length) return { state: 'not_assessed', label: STATES.not_assessed, evidence: 'none', reasons: ['עדיין אין תשובות שנבדקו בנושא הזה. זה לא אומר שאתם לא יודעים: פשוט אין ראיה.'], counts, last_at: null };
  const t = a => Date.parse(a.created_at);
  const first = t(valid[0]);
  const indep = valid.filter(a => a.verdict === 'correct' && a.independent && !a.hints_used);
  counts.independent_correct = indep.length;
  counts.hinted_correct = valid.filter(a => a.verdict === 'correct' && !(a.independent && !a.hints_used)).length;
  counts.distinct_questions = new Set(indep.map(a => a.question_id)).size;
  counts.formats = new Set(indep.map(a => a.format)).size;
  counts.retrieval_ok = indep.filter(a => t(a) - first >= DAY).length;
  const maxDiff = Math.max(0, ...indep.map(a => a.difficulty || 1));
  const recent = valid.slice(-3), recentOk = recent.filter(a => a.verdict === 'correct').length;
  const lastOk = indep.length ? t(indep.at(-1)) : null;
  // Evidence volume counts distinct questions, not repeats: answering one question five times is still little evidence.
  const answered = new Set(valid.map(a => a.question_id)).size;
  const evidence = answered < 3 ? 'insufficient' : answered < 6 ? 'some' : 'solid';
  const reasons = [];
  const qs = counts.distinct_questions;
  reasons.push(`${valid.length} תשובות נבדקו; ${counts.independent_correct} נכונות בלי רמזים, על ${qs} שאלות שונות.`);
  if (counts.hinted_correct) reasons.push(`${counts.hinted_correct} תשובות נכונות אחרי רמז (נחשבות תרגול, לא הוכחת הבנה).`);
  const demonstrated = qs >= 3 && (counts.formats >= 2 || maxDiff >= 2) && counts.retrieval_ok >= 1 && recentOk >= 2;
  let state;
  if (demonstrated) {
    state = 'demonstrated';
    reasons.push('הצלחה עצמאית בכמה שאלות שונות, גם בחזרה אחרי יום או יותר.');
    if (now - lastOk > 21 * DAY) { state = 'review'; reasons.push('ההצלחה האחרונה הייתה לפני יותר משלושה שבועות.'); }
    else if (recent.at(-1).verdict === 'incorrect') { state = 'review'; reasons.push('התשובה האחרונה הייתה שגויה אחרי הצלחות קודמות.'); }
  } else if (recentOk === 0 || counts.independent_correct === 0) {
    state = 'beginning';
    reasons.push(counts.independent_correct === 0 ? 'עדיין אין תשובה נכונה בלי עזרה.' : 'שלוש התשובות האחרונות לא היו נכונות.');
  } else {
    state = 'developing';
    const missing = [];
    if (qs < 3) missing.push(`עוד ${3 - qs} שאלות שונות נכונות בלי רמז`);
    if (counts.formats < 2 && maxDiff < 2) missing.push('שאלה מסוג אחר או ברמה קשה יותר');
    if (!counts.retrieval_ok) missing.push('חזרה מוצלחת אחרי יום לפחות');
    if (recentOk < 2) missing.push('שתיים מתוך שלוש התשובות האחרונות נכונות');
    reasons.push('כדי להראות הבנה חסרים: ' + missing.join('; ') + '.');
    if (qs === 1 && counts.independent_correct >= 2) reasons.push('הצלחה חוזרת באותה שאלה לא נחשבת הבנה: יכול להיות זיכרון של התשובה.');
  }
  if (stale && state !== 'not_assessed') reasons.push('חומר המקור של חלק מהשאלות השתנה; כדאי לתרגל על השאלות המעודכנות.');
  if (evidence === 'insufficient') reasons.push('יש מעט ראיות, לכן המצב עדיין לא יציב.');
  return { state, label: STATES[state], evidence, reasons, counts, last_at: valid.at(-1).created_at };
}

// Spaced retrieval: when to suggest this topic again.
export function dueForReview(m, now = Date.now()) {
  if (!m.last_at) return false;
  const age = now - Date.parse(m.last_at);
  return m.state === 'review' || (m.state === 'developing' && age > 2 * DAY) || (m.state === 'demonstrated' && age > 10 * DAY) || (m.state === 'beginning' && age > DAY);
}
