# Smarto implementation checklist

Persistent record so work can resume across sessions. Update the boxes and the decision log as work lands.
Started 2026-11-29 from IJOS 1.0.0-rc.1 (commit 0de734e, schema v3).

## Decisions (do not re-litigate without a reason)

- D1. Keep the zero-dependency stack: Node 22.13+/24 built-ins (`node:sqlite`, `fetch`), vanilla ES modules UI. No npm install for users.
- D2. AI providers are called over raw HTTPS with `fetch` (OpenAI Responses API, Anthropic Messages API, Gemini `generateContent`), not vendor SDKs, to keep D1. Each adapter takes a `baseUrl` so tests run against a local mock server.
- D3. API keys live in `<data>/secrets.json` (or env vars), never in the database, never in `/api/state`, never in backups or packages. The UI only sees "configured: yes/no" and the last 4 characters.
- D4. Learning evidence is append-only (`attempts`). Corrections void or re-grade attempts; they never delete history. Mastery is recomputed from evidence on read, so provider changes cannot lose it.
- D5. Topic coverage is five separate facts: planned (package/syllabus), present (linked to material), taught (confirmed by the learner for a lesson), practiced (has attempts), mastery (computed). Ingestion only ever proposes links; it never sets taught or mastery.
- D6. Assignment scope = versioned snapshot rows (`assignment_scopes`). Tutoring for an assignment always uses the latest snapshot of *that assignment*, never the live course topic list. A new version is created only by an explicit correction.
- D7. Packages are declarative JSON validated against `packages/schema/smarto-package.schema.json` by a small built-in validator. No code, no URLs fetched, no HTML. Install/update is a 3-way merge: package-provided values are remembered (`pkg_base`); a field the learner changed is never overwritten.
- D8. Code execution runs only in the browser in a sandboxed, opaque-origin iframe with a CSP that forbids all network access, inside a Worker with a hard timeout. The local server never executes learner/model code.
- D9. Citations are chunk ids. A chunk stores resource id, blob sha (= source version) and a location (page, slide, section, sheet!range, timestamp). The model may only cite chunk ids it was given; others are dropped and counted.
- D10. Uploaded content is wrapped as data in prompts (delimited, labelled untrusted) and is never interpreted by the server. The tutor has no tools.
- D11. GitHub: authenticated account has WRITE (not ADMIN) on `Joffe2001/IJOS`, so renaming the repository is expected to be blocked. Do not pick another repository. Push to `main` only after tests pass (repo has no branch rule).

## Milestones

- [x] M0 Inspect repo, data, tests (28/28 pass), PDF, syllabi. Back up live data to `../smarto-pre-migration-backup-20261129-094534/` (integrity ok).
- [x] M1 Schema v4 migration (additive). The schema 1→4 upgrade test passes. Dry run on a copy of the real data (`scripts/migrate-ijos.mjs`) showed no records lost.
- [x] M2 Package format, schema, validator, install/preview/update/remove/export; Ono package (+ README of sources and discrepancies).
- [x] M3 Ingestion: located chunks, background jobs (cancel, retry, restart recovery, dedup, twin copy), capability matrix, extraction preview + manual correction, topic detection proposals, subtitle import, lexical slide alignment.
- [x] M4 Providers: three adapters, connection test, budgets, usage log, consent, redaction, timeouts/retries/cancel; tested against a mock server only.
- [x] M5 Tutor sessions (learn/practice/stuck/exam), deterministic + model grading, hint ladder, scope modes, offline mode, disputes/invalidation/regrade.
- [x] M6 Mastery model with explanations; progress page, evidence dialog, reset + undo.
- [x] M7 Summaries with real citations, proposals instead of overwriting edits, contradictions section, staleness on source change.
- [x] M8 UI rebrand + navigation + home "what to learn now" + course learn tab + assignment scope + material extraction panel.
- [x] M9 Sandboxed code runner (`public/sandbox.html`, opaque origin, `connect-src 'none'`, worker, 3 s timeout).
- [x] M10 Tests: 44 node tests (A–O), eval set (12 deterministic pass, 9 live pending), browser walkthroughs (11 Smarto steps + 24 legacy steps), synthetic screenshots.
- [x] M11 Live migration done 2026-11-29 after a fresh backup (`../smarto-pre-live-migration-20261129-103751/` + `data/backups/smarto-backup-2026-11-29-10-42.zip`). v3→v4, Ono package adopted all 8 courses, 37/37 files processed, profile name set, ReSeGo/Tori kept as local projects (sample flag cleared).
- [~] M12 README, docs, verification report and push are done. **Repository rename and description are BLOCKED:** `gh repo rename` → `HTTP 404: Not Found`, because the account has push but not admin rights.

## Known blockers / pending

- No AI API keys in this environment: live provider verification is PENDING. Adapters are tested against a local mock HTTP server only. Run `node eval/run.mjs --live <provider>`.
- OCR: Tesseract and `pdftoppm` are not installed here; OCR path is not verified.
- Video: `ffmpeg` is not installed here; video-to-audio extraction is unavailable until configured.
- GitHub rename to `smarto` + description/topics need the repository owner (admin). Renaming in the GitHub UI keeps history and redirects the old URL.
- Code runner is JavaScript only; other languages get analysis-only feedback.
- Notifications only while the app is open in the browser.
