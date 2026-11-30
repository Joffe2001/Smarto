// Learning state from graded answers only, recomputed on every read. Three separate things, never one number:
//   performance  — what the RECENT answers show (latest answer per distinct question, newest few questions)
//   confidence   — how much that assessment can be trusted (variety of questions, formats, difficulty, delayed recall)
//   review_due   — whether a delayed retrieval check is due now
// ponytail: transparent heuristic, deliberately conservative, not calibrated against real learners. The window size and the
// review intervals are starting values documented in docs/PROGRESS_MODEL.md; change them there and here together.
export const STATES = {
  not_assessed: 'עוד אין ראיות',
  beginning: 'עדיין מתקשה',
  developing: 'בתהליך: עוד אין מספיק הצלחות עצמאיות',
  supported: 'מצליח עם עזרה',
  demonstrated: 'מצליח לבד בשאלות האחרונות',
  mixed: 'מעורב: תתי-הנושאים שונים',
};
export const CONFIDENCE = { none: 'אין', low: 'נמוכה', medium: 'בינונית', high: 'גבוהה' };
const DAY = 864e5;
const WINDOW = 4; // most recent distinct questions that define current performance
const REVIEW_AFTER = { low: 2, medium: 5, high: 14 }; // days after the last independent success

const counted = a => !a.voided && a.verdict && a.verdict !== 'ungraded' && a.question_status !== 'invalid';
const indep = a => a.verdict === 'correct' && a.independent && !a.hints_used;

export function topicMastery(attempts, { now = Date.now(), stale = false } = {}) {
  const valid = attempts.filter(counted).sort((a, b) => a.created_at.localeCompare(b.created_at));
  const base = { evidence_items: valid.slice(-8).reverse().map(a => ({ id: a.id, question_id: a.question_id, prompt: a.prompt || '', verdict: a.verdict, independent: !!indep(a), hints: a.hints_used || 0, difficulty: a.difficulty || 1, format: a.format || '', grader: a.grader || '', at: a.created_at, regraded_from: a.regraded_from || null })) };
  if (!valid.length) return { state: 'not_assessed', label: STATES.not_assessed, confidence: 'none', confidence_label: CONFIDENCE.none, review_due: false, due_at: null,
    evidence: 'none', reasons: ['עוד אין תשובות שנבדקו בנושא הזה. זה לא ציון נמוך: פשוט אין ראיה.'], counts: { attempts: 0, questions: 0 }, last_at: null, ...base };

  // Latest attempt per question: a repeated question counts once, and a later answer replaces an earlier one (improvement wins).
  const latest = new Map(); for (const a of valid) latest.set(a.question_id, a);
  const perQ = [...latest.values()].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const recent = perQ.slice(-WINDOW);
  const rIndep = recent.filter(indep).length, rHelped = recent.filter(a => a.verdict === 'correct' && !indep(a)).length;
  const rWrong = recent.filter(a => a.verdict === 'incorrect').length, rPartial = recent.filter(a => a.verdict === 'partial').length;
  const last = recent.at(-1);

  let state;
  if (rIndep >= 2 && last.verdict !== 'incorrect' && rIndep > rWrong + rPartial) state = 'demonstrated';
  else if (rIndep + rHelped === 0) state = 'beginning';
  else if (rHelped > rIndep && rWrong <= rHelped) state = 'supported';
  else state = 'developing';

  // Confidence in that judgement.
  const t = a => Date.parse(a.created_at);
  const firstSeen = t(valid[0]);
  const indepAll = valid.filter(indep);
  const delayed = indepAll.filter(a => t(a) - firstSeen >= DAY || a.retrieval).length;
  const formats = new Set(recent.map(a => a.format).filter(Boolean)).size;
  const harder = recent.some(a => (a.difficulty || 1) >= 2);
  const repeats = valid.length - latest.size;
  let confidence = 'low';
  if (perQ.length >= 3 && (formats >= 2 || harder)) confidence = 'medium';
  if (confidence === 'medium' && delayed >= 1 && perQ.length >= 4) confidence = 'high';

  // Delayed review.
  const lastIndep = indepAll.at(-1);
  const dueAt = lastIndep ? t(lastIndep) + REVIEW_AFTER[confidence] * DAY : null;
  const reviewDue = state !== 'not_assessed' && ((dueAt && now >= dueAt) || (last.verdict === 'incorrect' && indepAll.length > 0) || (!lastIndep && now - t(last) >= DAY));

  const reasons = [];
  reasons.push(`בשאלות האחרונות (${recent.length} שאלות שונות): ${rIndep} נכונות לבד, ${rHelped} נכונות עם רמז, ${rPartial} חלקיות, ${rWrong} שגויות.`);
  if (perQ.length > recent.length) reasons.push(`${perQ.length - recent.length} שאלות מוקדמות יותר לא קובעות את המצב הנוכחי; טעויות ישנות לא נשארות לתמיד.`);
  if (repeats) reasons.push(`${repeats} תשובות חוזרות על אותה שאלה נספרו פעם אחת: הצלחה חוזרת באותה שאלה יכולה להיות זיכרון של התשובה.`);
  if (rHelped) reasons.push('תשובה נכונה אחרי רמז היא ראיה שימושית, אבל לא כמו תשובה לבד.');
  reasons.push(`ודאות ${CONFIDENCE[confidence]}: ${perQ.length} שאלות שונות, ${formats} סוגי שאלה, ${harder ? 'כולל' : 'בלי'} שאלה ברמה קשה יותר, ${delayed ? 'יש' : 'אין עדיין'} הצלחה בחזרה אחרי יום או יותר.`);
  if (reviewDue) reasons.push(last.verdict === 'incorrect' && indepAll.length ? 'התשובה האחרונה שגויה אחרי הצלחות: כדאי לחזור עכשיו.' : 'הגיע הזמן לבדיקה חוזרת אחרי הפסקה.');
  if (stale) reasons.push('חומר המקור של חלק מהשאלות השתנה; כדאי לתרגל על השאלות המעודכנות.');
  return { state, label: STATES[state], confidence, confidence_label: CONFIDENCE[confidence], review_due: !!reviewDue, due_at: dueAt ? new Date(dueAt).toISOString() : null,
    evidence: confidence === 'low' ? 'insufficient' : confidence === 'medium' ? 'some' : 'solid', reasons,
    counts: { attempts: valid.length, questions: perQ.length, independent_correct: indepAll.length, hinted_correct: valid.filter(a => a.verdict === 'correct' && !indep(a)).length, delayed_ok: delayed, formats, repeats },
    last_at: valid.at(-1).created_at, ...base };
}

// A parent never claims more than its children show: different child states stay visible as "mixed".
export function combine(own, children) {
  const parts = [own, ...children].filter(m => m && m.state !== 'not_assessed');
  const untouched = children.filter(m => !m || m.state === 'not_assessed').length;
  if (!parts.length) return { ...own, children: children.length };
  const states = new Set(parts.map(m => m.state));
  if (states.size === 1 && !untouched) return { ...parts[0], children: children.length, reasons: [`בכל תתי-הנושאים: ${parts[0].label}.`, ...parts[0].reasons] };
  const byState = [...states].map(s => `${STATES[s]}: ${parts.filter(m => m.state === s).length}`);
  const order = ['low', 'medium', 'high'];
  const conf = parts.map(m => m.confidence).sort((a, b) => order.indexOf(a) - order.indexOf(b))[0];
  return { state: 'mixed', label: STATES.mixed, confidence: conf, confidence_label: CONFIDENCE[conf], review_due: parts.some(m => m.review_due), due_at: null, evidence: 'mixed',
    reasons: [`תתי-הנושאים במצבים שונים (${byState.join(', ')}${untouched ? `, בלי ראיות: ${untouched}` : ''}). נושא האב לא מסכם אותם לציון אחד.`], counts: {}, last_at: parts.map(m => m.last_at).sort().at(-1), evidence_items: [], children: children.length };
}

export const dueForReview = m => !!m.review_due;
