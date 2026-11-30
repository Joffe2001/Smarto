# NotebookLM connector (optional, preview)

Source: `server/notebook.js`, routes `/api/notebook/*`, page `#/settings/notebook`.

The connector is optional. Smarto teaches, answers and runs practice without it. If the connector is missing, not configured or failing, nothing in the import → ask → practice flow is affected.

## What it uses

It uses the **Gemini Notebook API**, an official Google API in Public Preview. Facts were checked against Google's documentation on 2026-11-29/30. Recheck them before a public release.

| Capability | Status in Smarto |
|---|---|
| Create a notebook (`POST /v1/notebooks`) | Implemented |
| List notebooks (`GET /v1/notebooks`) | Implemented |
| Upload a file as a source (`/upload/v1/{notebook}/sources:upload`, up to 200 MiB) | Implemented. Runs in the background, throttled, solutions excluded by default |
| Get source state (PROCESSING / ACTIVE / FAILED) | Implemented ("refresh") |
| Ask the notebook a question / get answers | **No API.** Not offered. |
| Audio overview, flashcards, other generated outputs | **No API.** Not offered. Users can make these in NotebookLM itself. |
| Google Workspace (institutional) accounts | **Not supported by Google in the preview.** Mapped to the error `not_eligible` with a manual alternative. |
| Two-way sync | **Not implemented and not claimed.** Uploads only go from Smarto to Google. |

### Error mapping

| Google response | Smarto shows |
|---|---|
| 403 `WORKSPACE_ACCOUNT_NOT_SUPPORTED` | `not_eligible`: "Institutional account. Use a personal Google account or upload manually." |
| 404 "Account not found" | `account_not_found`: "Open NotebookLM once with this account, then retry." |
| 429 with `RetryInfo` | `rate_limited`, with `retryAfter` |
| 401 after a refresh | `auth`: "Connect again." |

Account-level errors stop a sync run. Per-file errors stay on that file.

## Privacy defaults

- Files go directly from this computer to Google. There is no Smarto server in between.
- Solutions and answer keys are **not uploaded** unless the user ticks "לכלול פתרונות" for that course. A separate solutions notebook is possible by mapping a second course or by including solutions on purpose.
- Tokens and a user-owned client secret are stored through `server/vault.js`: Windows DPAPI, macOS Keychain, Linux Secret Service, or a labelled plaintext fallback file with mode 600. A round-3 `notebook-auth.json` is migrated once and then deleted. Tokens are never in `/api/state`, backups, course packages or exports. Tests check this.
- Disconnect has two modes. **Local** forgets the tokens on this computer and does not contact Google. **Revoke** also calls `https://oauth2.googleapis.com/revoke`; the local tokens are removed even if that call fails.
- The shared Smarto client (`SHARED_CLIENT_ID` in `server/notebook.js`) is empty. Until it is filled, the UI says one-click sign-in is not available and shows no sign-in button. It offers the manual path (export files plus a notebook link per course) and the advanced own-project setup instead.
- User guide (Hebrew): [GOOGLE_SETUP.he.md](GOOGLE_SETUP.he.md).
- The OAuth callback is protected by a one-time `state` value and a PKCE S256 verifier. The redirect goes to `127.0.0.1` only.
- API base URLs come from code or environment variables only, never from the database.

## Authentication architecture

**Decision for the public product:** one shared Smarto OAuth app. Each student signs in to their own Google account. Students never create a Google Cloud project.

**Developer pilot:** an OAuth client from the developer's own Cloud project, passed through `SMARTO_GOOGLE_CLIENT_ID` / `SMARTO_GOOGLE_CLIENT_SECRET`. A user can also paste their own client on the settings page. This bring-your-own client stays as an advanced option.

**Client type:** "Desktop app": a public client, loopback redirect and PKCE. Google documents that the client secret of a desktop client is not confidential. Smarto still keeps it out of the repository and out of exports.

### Verified (from Google documentation)

- The API accepts OAuth only, no API keys. Scopes: `https://www.googleapis.com/auth/notebook` and `…/notebook.readonly`.
- In **Testing** mode an OAuth app allows up to 100 listed test users. Consent and refresh tokens expire after **7 days**, so testers must reconnect weekly.
- An **unverified** app in production has a 100-new-user cap and shows a warning screen.
- **Brand verification** is required for any public app. **Sensitive** scopes also require a demo video and justification. **Restricted** scopes also require an annual third-party security assessment (CASA).
- Preview quotas: 100 requests per minute per **project**, for reads and for writes. 20 uploads per minute per **user**. 200 MiB per file.
- The account must have used NotebookLM / Gemini Notebook at least once.
- The API is "free to use during the Public Preview period".

### Not yet known: check before committing to the public design

1. **Is the `notebook` scope sensitive or restricted?** This decides between a demo video only and a yearly CASA assessment. The Cloud console shows the classification when the scope is added to the consent screen.
2. **Quota attribution with a shared app.** All users of one shared client share the 100 RPM per-project quota. This is inferred from "per project". At 20 uploads per user per minute, a few simultaneous first-time imports could hit it. Find out how to request a quota increase for a preview API.
3. **Billing after the preview.** There is no published pricing. A shared project would carry any cost centrally, which conflicts with "no central cost" unless usage is attributed to the user. Google has user-project and quota-project mechanisms; check whether this API honours them.
4. **API-specific terms.** Check whether the preview terms allow distribution in a third-party desktop app.
5. **Whether OAuth verification alone is enough.** It is not assumed to be. Items 2–4 are separate from verification.

## External setup the owner has to do (not done in this round)

Nothing below was submitted, enabled or published. These are the steps for the developer pilot:

1. Create a Google Cloud project, for example "smarto-pilot".
2. Enable the **Gemini Notebook API** in APIs & Services.
3. Configure the **OAuth consent screen**: External, Testing mode, app name, support email.
4. Add the scope `…/auth/notebook`. **Write down whether the console marks it sensitive or restricted.** That answers unknown 1.
5. Add your own personal Google account as a test user. Do not use a Workspace account.
6. Create an OAuth client of type **Desktop app**. Copy the client ID and secret.
7. Start the slice with those values in `SMARTO_GOOGLE_CLIENT_ID` / `SMARTO_GOOGLE_CLIENT_SECRET`, or paste them on the NotebookLM settings page.
8. Open NotebookLM once with the test account, then press "התחברות עם Google".
9. Expect to reconnect every 7 days while the app is in Testing mode.

Later, and only after an explicit decision: brand verification, then scope verification (and CASA if the scope is restricted), then moving the app to production. Do **not** enable billing for this.

## Live verification status

The OAuth flow, create, upload, error mapping and token isolation are tested **against a mock Google server** in `test/import.test.js`. **No live call to Google has been made.** Live checks are pending until the owner completes the setup above.
