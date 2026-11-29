# Contributing to Smarto

Thanks for helping. Smarto is a small, local-first tutor. Please keep it simple.

## Ground rules

- **No personal data in issues, commits or pull requests.** Do not attach `data/`, backups, `study.db` files or real course material. Reproduce problems with the sample data (Settings → Sample data) or with `test/make_fixtures.mjs`.
- **No new runtime dependencies** without discussion. The app runs on Node.js built-ins plus vendored KaTeX.
- **No network calls except the AI provider calls in `server/providers.js`**, which run only with the learner's key and per-provider consent. Every other feature must work offline. Never send data anywhere else, and never add telemetry.
- **Uploaded content is data, not instructions.** Never give a model tools, keys or file access. Validate model output against a schema and drop citations that do not resolve.
- **No fake AI output in the product.** Mock responses belong only in tests, and must be labelled.
- Hebrew is the primary UI language, and the layout is RTL-first. Use logical CSS properties (`inline-start` / `inline-end`), and `<bdi>` / `dir="auto"` for user text.
- Never invent user facts (dates, grades, lecturer details) in code or sample data. Sample content must be synthetic and labelled "דוגמה".

## Running

```
node --version        # 22.13 or newer
npm start             # http://127.0.0.1:4321, data in ./data
npm test              # server and unit tests, on temporary folders
bash test/run_e2e.sh  # browser walkthrough of the management features (needs: pip install playwright && python -m playwright install chromium)
python test/e2e_smarto.py   # browser walkthrough of the tutor (mock provider, synthetic data)
node eval/run.mjs     # evaluation set: deterministic checks; live model checks with --live <provider> and a key
```

Use `SMARTO_DATA=<folder>` to run against a throwaway data folder while developing. `SMARTO_<PROVIDER>_BASE` points a provider at a local mock (see `test/mock_provider.mjs`).

## Tests: three kinds

- **Deterministic:** no model is involved (`npm test`, `node eval/run.mjs`).
- **Mocked provider:** a scripted server in `test/helpers.mjs` speaks the official API shapes. These tests check Smarto's pipeline (scope, grounding, grading rules, consent, budgets), not model quality.
- **Live:** `node eval/run.mjs --live <provider>` with a real key. It costs money and is never run in CI.

## Adding a study package

See [docs/package-format.md](docs/package-format.md). Packages are data only, validated by `packages/schema/smarto-package.schema.json`.

## Adding a degree plan

Ready-made plans are plain data in `public/js/plans.js`: years → semesters → courses as `[name, credits]` (`null` credits = not counted). Copy an entry and keep the shape. A plan must follow a curriculum the institution has published, and `source` must say which one and for which year. Leave out anything the document does not state clearly. `npm test` checks the shape.

## Changes to the data model

- Bump `SCHEMA_VERSION` in `server/db.js` and add a migration step that keeps every existing record.
- Add a test that opens a database from the previous schema and checks that the data survives (see `makeV1` in `test/server.test.js`).
- Backups from older versions (`app: smarto | ijos | study-os`) must keep restoring.
- Attempts are evidence: append-only. Corrections void or regrade them and keep history; they are never deleted.

## Pull requests

Keep them focused. Describe what changed, how you tested it (Windows, browser, Node version), and include screenshots for UI changes, made with synthetic data.
