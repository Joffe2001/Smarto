# Progress model

Source: `server/mastery.js`. Tests: `test/import.test.js` ("progress: …") and `test/smarto.test.js` ("mastery: …").

This is a transparent, conservative starting heuristic. It has **not** been calibrated against real learners. Every number below is a starting value chosen to be explainable, not a measured threshold. If a value changes, change it here and in `server/mastery.js` together.

## Three separate outputs, never one score

| Output | Meaning | Values |
|---|---|---|
| `state` | What the **recent** graded answers show | `not_assessed`, `beginning`, `supported`, `developing`, `demonstrated`, plus `mixed` for a parent topic |
| `confidence` | How much that assessment can be trusted | `none`, `low`, `medium`, `high` |
| `review_due` / `due_at` | Whether a delayed retrieval check is due | boolean / date |

The UI always shows `state` together with `confidence`, and shows review separately. There is no percentage.

## What counts as evidence

- Only graded attempts count. Voided attempts (progress reset, invalid question) do not count.
- Ungraded attempts do not count.
- Attempts on questions marked invalid do not count.
- **Independent correct** means: verdict `correct`, `independent = 1` and no hints.
- **Correct with hints** is recorded and shown, but it is a different kind of evidence.
- A learner can correct a grading from the evidence dialog: regrade one attempt, or mark the question invalid. The state is recomputed on every read, so a correction takes effect immediately. The original verdict stays visible ("תוקן מ: …").

## Current performance (`state`)

1. Take the **latest attempt per distinct question**. A repeated question counts once, and a later answer replaces an earlier one. This means early mistakes do not outweigh later improvement, and repeating the same question cannot inflate the result.
2. Keep the **newest 4 distinct questions** (`WINDOW = 4`). Older questions are listed in the reasons but do not decide the state.
3. Rules, in order:
   - `demonstrated`: at least 2 independent correct answers in the window, the last answer is not incorrect, and independent correct answers outnumber incorrect plus partial answers.
   - `beginning`: no correct answers at all in the window, independent or hinted.
   - `supported`: more hinted correct answers than independent ones, and no more incorrect answers than hinted ones.
   - `developing`: everything else.
4. No graded attempts gives `not_assessed`, labelled "עוד אין ראיות". This state means there is no information. It is not a low score and is never shown as one.

## Confidence

| Level | Needs |
|---|---|
| `low` | Default. |
| `medium` | At least 3 distinct questions, and either 2 or more question formats or at least one question with difficulty 2 or more. |
| `high` | Medium, plus at least 4 distinct questions and at least one independent success that is delayed. A success is delayed when it comes a day or more after the first attempt on the topic, or when it was a scheduled retrieval question. |

A single strong answer can never give more than `low` confidence.

## Delayed review

- The review date is the last independent success plus `REVIEW_AFTER[confidence]` days: low 2, medium 5, high 14.
- Review is also due right away when the last answer is incorrect after earlier successes.
- Review is also due when there has been no independent success and a day has passed.

## Nested topics (`combine`)

- A parent topic combines its own state with the states of its children.
- If all of them have the same state and every child has evidence, the parent shows that state.
- Otherwise the parent shows `mixed`, labelled "מעורב: תתי-הנושאים שונים". Its confidence is the lowest confidence among the parts.
- A child with no evidence keeps the parent `mixed`. A strong child must not hide an untested one.

## Known limitations

- The window size, the thresholds and the review intervals are guesses. They are deliberately strict about `demonstrated` and generous about showing uncertainty.
- Difficulty and format come from the question generator. They are only as good as the model's own labels.
- The model only sees answers given in Smarto. Studying outside Smarto is invisible to it.
- The model does not detect guessing on multiple-choice questions.
- Grading quality depends on the AI provider. That is why correcting a grading is a first-class action.
