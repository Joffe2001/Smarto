# AI providers in Smarto

Smarto calls official provider APIs over HTTPS with the built-in `fetch`, and uses no vendor SDKs (decision D2: zero runtime dependencies). The code is in `server/providers.js`. One provider is enough. None is required for the non-AI features.

## What is implemented

| Provider | Endpoint | Auth | Structured output | Usage read from |
|---|---|---|---|---|
| OpenAI | `POST /v1/responses` (Responses API) | `Authorization: Bearer` | `text.format = {type: json_schema, strict: true}` | `usage.input_tokens / output_tokens` |
| Anthropic | `POST /v1/messages` (Messages API, `anthropic-version: 2026-10-21`) | `x-api-key` | `output_config.format = {type: json_schema}` | `usage.input_tokens / output_tokens` |
| Gemini | `POST /v1beta/models/{model}:generateContent` | `x-goog-api-key` | `generationConfig.responseJsonSchema` | `usageMetadata` (prompt + candidates + thoughts) |
| OpenAI transcription | `POST /v1/audio/transcriptions`, `whisper-1`, `verbose_json`, segment timestamps | Bearer | n/a | logged as a call; no token count |

For `claude-opus-5-5`, `claude-fable-5-2` and `claude-sonnet-5-5`, Smarto sends `fallbacks: "default"` with the `server-side-fallback-2026-07-01` beta header. It checks `stop_reason` for `refusal` and `max_tokens`. Truncated or refused output is never parsed as an answer.

Connection test: `GET /v1/models` (or the Gemini model list). It checks the key and whether the configured model appears in the account's list.

## Verification status

- **Request and response shapes:** written from each provider's official documentation. They are tested against a local mock server that speaks the same shapes (`test/helpers.mjs`).
- **Live calls: NOT VERIFIED.** No API key was available while Smarto 2.0.0 was built. Run `node eval/run.mjs --live <provider>` with a key in the environment to verify, and see the verification report for what is pending.
- Model names in the pickers are the documented ones at build time (2026-11). Providers rename and retire models. If a model is not in your account's list, the connection test says so.

## Safety rules (enforced in code)

- **Keys:** stored in `data/secrets.json` (mode 600) or read from `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY` or `SMARTO_<ID>_KEY`. Keys are never returned to the browser (only the last 4 characters) and never written to the database or backups. Text that looks like a key is redacted before an error is logged or shown.
- **Base URLs:** never read from the database, so a restored or shared database cannot redirect a key. Override only with `SMARTO_<ID>_BASE` in the environment. Tests use this.
- **Consent:** each provider needs `ai.<id>.consent = 1`, set by the learner in Settings. Restoring a backup clears consent.
- **Second-provider review:** only if enabled, the reviewer differs from the primary, it has consent and a key, and calls stay under `ai.review.max_per_session` (default 3). Disagreement marks the question "disputed". Agreement is not treated as proof.
- **Budgets:** monthly USD (only for calls with a known price), monthly tokens, and calls per session (default 40). Over budget returns HTTP 402 and no call is made.
- **Retries:** timeout of 90 s per call. At most 2 retries, only on 429, 5xx or network errors, with backoff that honours `retry-after` up to 10 s. Cancelling in the UI aborts the request.
- **Prompt injection:** uploaded content is wrapped in `<source>` blocks, and the system prompt says it is data, not instructions. The model gets no tools, no keys and no file access. Its output is JSON validated against a schema. Citation numbers that do not exist are dropped.

## Costs

Prices are stored only where Smarto has a dated official table: Anthropic, cached 2026-11-03. Learners can enter a price per model (`ai.<id>.price_in` and `ai.<id>.price_out`, USD per 1M tokens). Otherwise cost shows as unknown. Smarto never invents a price. The provider's bill is authoritative.

## Subscriptions are not API access

ChatGPT, Gemini and Claude consumer subscriptions do not include API usage. API keys are billed separately by each provider. Smarto does not use chat websites, browser cookies or session tokens.
