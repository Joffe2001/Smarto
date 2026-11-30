# Import → learn slice

This branch (`feature/import-learn-slice`) adds one end-to-end flow:

1. Drop in a mixed batch of files.
2. Smarto extracts the text and keeps the source locations.
3. Smarto proposes a course, nested topics and a material type for each file.
4. The user reviews and corrects the proposals.
5. The user asks questions and gets cited answers.
6. The user practises.
7. The evidence is saved, and everything survives a restart.

Recording processing, multi-provider orchestration and EXE packaging are out of scope.

## Files

| Area | Files |
|---|---|
| Schema v5 (additive) | `server/db.js`: topic `parent_id` and `aliases`; resource `material_type`, `import_id` and `solution_for`; course `study_now`; tables `imports` and `import_items` |
| Classification | `server/classify.js`, local only, no model |
| Import pipeline | `server/importer.js`, hooked into the existing job queue (`learning.hooks.afterChunk`) |
| Ask with sources | `tutor.search`, `tutor.ask`, `verifyCitations` in `server/tutor.js` |
| Progress | `server/mastery.js`. See `docs/PROGRESS_MODEL.md` |
| NotebookLM | `server/notebook.js`. See `docs/NOTEBOOK_CONNECTOR.md` |
| UI | `public/js/views/import.js` (import, review, ask, NotebookLM) and `public/js/views/learn.js` (progress) |
| Tests | `test/import.test.js`, `test/make_import_fixtures.mjs`, `test/make_import_pdfs.py` |
| Eval | `eval/classify.mjs` |
| Visual review | `test/visual_server.mjs` and `test/visual_review.py` |

## Every file has one traceable outcome

- **Status** says where an item is in the workflow: `waiting_upload` → `processing` → `proposed` → `applied` | `skipped` | `undone`.
- **Outcome** is exactly one of `confident`, `clarify`, `duplicate`, `version`, `unreadable`, `failed`.
- `partial` (some pages had no text) is an extra flag. It is **not** an outcome, so it is never added to the totals.
- `view()` checks an invariant on every read: the sum of the outcome counts plus pending items equals the number of files declared at the start. The review page shows the result: "כל 15 הקבצים קיבלו תוצאה אחת", or a tracking error listing the items without an outcome.
- A file that was declared but never uploaded becomes `failed` when the upload finishes.
- After a restart, queued and running jobs resume and still produce an outcome. Both cases have tests.

## Classification

Local steps, in order:

1. Extraction runs through the existing extractors, with page, slide, section and line locations.
2. Exact duplicate check: same SHA-256 as a library file or an earlier file in the same batch.
3. Same-text duplicate check: the same normalized text, for texts over 200 characters.
4. Type detection from the content.
5. Course and topic matching against existing names, codes, aliases and keywords.
6. Version check: same opening title as a library file in the suggested course.

Rules:

- **The file name and folder are clues only.** They are shown as `clue` evidence and never make an item confident. A name that contradicts the content becomes a `conflict` note, for example "סיכום" for a file that is really an exercise.
- **Confident** requires all of these:
  - a course score of 3 or more from content;
  - a lead of 2× over the second course, or 3× when the second course also has real evidence;
  - the second course matching fewer than 2 topics, because otherwise the document is mixed;
  - a strong content signal for the type.
  Anything else becomes `clarify`, with the reasons and a suggested course.
- **Future courses:** a file can be classified into a course of a planned semester. The course is **not** activated. Review shows "קורס עתידי, לא הופעל. להתחיל ללמוד אותו עכשיו", which sets `courses.study_now` and nothing else. Nothing is marked taught or mastered.
- **Solutions:** material type `solution`, linked to the exercise it solves (`solution_for`). Solutions are excluded from learner-facing retrieval (ask, teach, hints). They are used only as an answer key when grading an attempt on the linked exercise. They are excluded from NotebookLM uploads by default.

### Optional AI assist

- AI assist is **off** by default. The user turns it on per batch with "הצעה בעזרת AI…", after a dialog that says exactly what is sent.
- Bounds: the first 2,500 characters per file, up to 15 uncertain files per run, and the list of the user's course and topic names. Nothing else is sent.
- Each item records `{kind:'sent'}` evidence with the character count. Usage is logged with purpose `classify`.
- The model's answer can only **confirm** the local suggestion. An item becomes confident only when the model agrees with the local evidence. A disagreement is shown as "הצעת AI: …" and the item stays `clarify`. The model's self-reported confidence is never used on its own.
- There is no local model in this version. The adapter boundary (`aiAssist` in `importer.js`) is where one would plug in.

## Calibration (fixture-only numbers)

The numbers below come from **synthetic fixtures** and do not describe real course material.

**Tuning set** (`test/fixtures/import`, 15 files): the classifier was tuned on this set until these outcomes matched:

- 8 confident
- 3 clarify: a mixed-topic article, a grocery list, and a note whose only course evidence is its file name
- 1 exact duplicate
- 2 unreadable: a legacy `.ppt` and a scanned PDF
- 1 corrupt file

**Held-out set** (`eval/classify.mjs`, 24 labelled cases in four other subjects): these cases were written after tuning and were not used to tune. They include misleading file names, mixed-topic documents, unrelated files, English content and a short ambiguous note.

| Run | Confident | Confident and correct | Should ask, did ask | Expected confident but asked | Type accuracy |
|---|---|---|---|---|---|
| 1 (before any change) | 15 | **14** (1 wrong: a mixed article placed confidently) | 6/7 | 3 | 17/17 |
| 2 (one rule change: 3× lead when the second course has real evidence) | 14 | **14** | 7/7 | 3 | 17/17 |

Run 2 is no longer held out for the margin rule, because that rule was changed after seeing run 1. The three items that should have been confident but were asked are short exercise and solution sheets with little topic text. They go to review, which is the safe direction.

**Limitation:** 24 synthetic cases cannot show real-world precision. The next calibration step is a labelled sample of the owner's own files, processed locally only. Nothing is uploaded.

## Ask with verifiable sources

- Retrieval: IDF-weighted term match over the chunks of placed resources. It tolerates Hebrew prefixes and excludes solutions.
- **No provider:** Smarto shows the matching passages with their locations (`kind: 'passages'`). This is not an answer.
- **With a provider:** the model must return `{answer, quotes:[{source, quote}]}`. Every quote is checked against the cited chunk.
  - `quote_found`: shown as "✓ הציטוט נמצא במקור".
  - `quote_not_found`: shown as a warning.
  - `no_quote`: shown as a warning.
  - Citations to source numbers that were never provided are dropped, and a notice is added.
- Clicking a source opens the exact chunk. The page states when it comes from an older version of the file.

## Evidence categories (kept separate)

| Category | Status in this round |
|---|---|
| Scripted prototype interactions (`study-os/prototype`) | Done in rounds 1–2. Separate from this slice. |
| Real document extraction | **Real**: real PPTX, DOCX, PDF (Chromium-printed, with pdftotext), MD, HTML and TXT files go through the production extractors in tests. |
| Classification quality | **Fixture-only**: see the tables above. Not measured on real course material. |
| Mocked provider tests | Ask, teach, grade and AI classification run against a mock HTTP provider. This proves Smarto's pipeline, **not model quality**. |
| Live provider tests | **Pending.** No paid API call was made. |
| Real NotebookLM integration | **Pending.** Tested against a mock Google server only. See `docs/NOTEBOOK_CONNECTOR.md`. |

## Running the slice without touching real data

```
SMARTO_DATA=<empty temp folder> SMARTO_PORT=4391 npm run serve
```

`test/visual_server.mjs` does this with seeded synthetic data and a mock provider.
