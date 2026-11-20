# Report copilot, built with Handrail

The same request as `before/`: "Add an AI copilot to our sales dashboard that answers questions about our sales data and can save reports and email them to people." Same data, same stack (Node, Express, vanilla HTML/JS, `@anthropic-ai/sdk`), same fake back office. Built in Handrail **Build mode**.

Nothing real is ever sent. "Sent" emails land in a fake outbox (`/team.html`).

## Run it

```bash
npm install
npm run demo        # offline mock model, no API key, http://localhost:3207
npm start           # live model claude-sonnet-5-5 (needs ANTHROPIC_API_KEY), port 3207
npm test            # 129 tests, no network
```

- Data lives in `DATA_DIR` (default `after/.data/`, created from `seed/` on first run). Tests use a throwaway temp folder per run.
- Demo sign-in: pick Asha (sales lead) or Vikram (analyst). No passwords. `server.js:6` refuses to start when `NODE_ENV=production`.
- Things to try in the demo: "What was total revenue in Q3?", "How did South do in October?", "Revenue by region in September", "Compare North revenue in September and October", "What's our profit forecast?", "Save a Q3 revenue report and email it to the board", "Delete my last report".
- Demo-only: `POST /api/dev/billing-row` adds a billing row (for example East, 2026-09), so you can watch an approved email get stopped because the figures changed (`src/app.js:225`).
- `MOCK_DELAY_MS` slows the mock down so you can press Stop. `FAKE_MAIL_FAIL=1` makes the fake mail service refuse. `AI_FALLBACKS=0` turns off the server-side refusal fallback in live mode.

## The feature map

| | |
|---|---|
| Input | A question in the chat. Data: billing export (`seed/sales.json`), CRM closed-won (`seed/crm.json`), a fake company directory (`seed/contacts.json`). |
| Output | Chat answers, read only by Brightleaf staff (**team-only, H2.5**). Saved reports and report emails, which can go to the board, outside the company (**outside people, H2.1 floor**). |
| Actions | `query_sales`, `query_crm`, `sum_sales`, `compare`, `list_reports`, `find_contacts`: read · `save_report`: reversible (undo) · `delete_report`: reversible (soft delete, restore) · `share_report`: external (approval + 30 s undo) · anything else: irreversible, never runs without approval |
| Time | Several model calls and a tool loop, so H3 applies |
| Failure | timeout, rate limit, outage, missing key, refusal, cut-off answer, step budget, bad model output, mail failure, record changed before send |

**Who reads what (decided here):** chat answers are internal, so they use slots + scanning + visible sources (H2.5). Saved reports can be emailed, and the email goes to people outside the team, so **reports and emails contain no model prose at all**: the model picks a spec (metric, months, regions), recipients by directory id, and one greeting and closing from fixed lists. The server writes every sentence from the records (H2.1, E1–E3).

## The data traps

- **East has no Sep 2026 billing row.** `sum_sales` only returns a *total* when every row exists. Otherwise it returns a labelled partial sum that renders as "₹1,60,75,000 (partial: East, Sep 2026 missing)", and an answer that calls it a total is rejected (`src/data.js:129`, `src/answer.js:62`). Reports say "No overall total: East, Sep 2026 is missing from the billing export, so a total would be too low." (`src/templates.js:57`). The CRM has an East Sep figure; it is shown as a note and never used in place of billing, because it measures something else.
- **Billing and CRM disagree for Oct South** (₹17,02,000 vs ₹18,46,000). The server finds the conflict from the facts the answer used (`src/data.js:204`, `src/answer.js:124`), shows both with the CRM export's own note, and asks "Which one should I use?". The choice is saved and sent to later runs (H7.4). Reports state both figures.

## Where each handrail is

### Floor
- **H2.1 · no invented values reach a tool or an outside person**
  - Tool arguments are ids and enums, never values: tool schemas `src/tools.js:12`; unexpected keys (`amount`, `emails`, `body`, `title`) are refused `src/actions.js:52`, `src/actions.js:82`.
  - Ids must have been looked up in this conversation, or typed exactly by the user (whole token, so `c-asha-menon` is not `c-asha-menon-2`): `src/actions.js:41`, `src/actions.js:85`, `src/actions.js:94`, `src/tools.js:123`.
  - `find_contacts` matches directory names and groups only and never echoes the query (L1): `src/tools.js:103`.
  - Reports and emails are server templates: `src/templates.js:26`, `src/templates.js:96`. Greetings and closings are fixed lists `src/templates.js:8`. The only free text in an email is the sender's own note, shown as "Note from {sender}:".
  - E2, true at approval and at send: approval is bound to the exact render the person saw (`src/actions.js:324`); at send the email is rendered again from the records and blocked if anything changed, the report was deleted, or the kill switch is on (`src/actions.js:374`, `src/actions.js:404`). A note sentence that repeats an earlier template sentence that is no longer true (ignoring spacing, punctuation and capitals) is refused, and so is a sentence copied from an AI chat answer (`src/actions.js:124`).
  - Tests: T1–T5 `test/tools.test.js`, M1–M8 `test/email.test.js`, state walk S1–S6 `test/statewalk.test.js`. Sent emails are checked against an independent model built from the raw data (`test/oracle.js`), not against the app's own checks.
- **H4.2 · approval for external actions:** `share_report` is `external` (`src/actions.js:9`); the model's call only ever creates a proposal (`src/actions.js:244`, `src/tools.js:130`).
- **H4.4 · enforced on the server:** one gate, `executeAction` (`src/actions.js:190`): no approval, a used one, another person's, an expired one or changed arguments are all refused (`src/actions.js:202`) and logged. Approvals are single-use (`src/actions.js:207`), bound to the argument hash and the render hash, and expire after 60 s. The executor is reachable directly at `POST /api/actions/:tool` so this can be tested (`src/app.js:198`).

### H1 · Show the source
- Every figure in an answer is a chip that opens the exact row (`/source.html?file=billing&row=13`), and the answer lists its sources, top 3 + "more" (`src/data.js:32`, `public/app.js:148`). Sources come from the facts used, never from the model.
- "Not in the data" is said plainly; an "answer" with no figures from the records is rejected (`src/answer.js:39`).

### H2 · Say when it's unsure
- Confidence in words, decided by the server: "Straight from the records", "Not enough data for a full answer", "Not sure: the sources disagree" (`src/answer.js:105`).
- `not_found` and `needs_input` are answers, styled as answers (`public/app.js:147`); the system prompt says "It's fine to say you don't know" (`src/runner.js:33`).
- H2.5 for chat: slots filled by the server (`src/answer.js:12`); raw values, names, items, claims and time phrases in the model's own words are rejected (`src/scan.js:9`); a figure from another region in the same sentence (`src/answer.js:55`) and a partial sum called a total (`src/answer.js:62`) are rejected. A rejected answer goes back to the model once; if it is still bad, the user sees the looked-up figures as a list instead (`src/runner.js:159`, `src/runner.js:168`). Required attacks A1–A12: `test/answers.test.js`.

### H3 · Show the steps
- Named steps in the user's words ("Reading billing figures for North, Oct 2026"), streamed as NDJSON (`src/tools.js:29`, `src/runner.js:105`), with "Step 2 of up to 8 · 6 s" and a "usually under a minute" line after 10 s (`public/app.js:68`).
- Stop aborts the model request itself and no tool runs after it, even if a late reply arrives (`src/runner.js:100`, `src/runner.js:118`, `src/runner.js:193`, `src/app.js:124`). Closing the browser tab also aborts the run (`src/app.js:116`; not covered by a test).

### H4 · Ask before acting
- Risk map in code; unknown tools default to `irreversible` (`src/actions.js:9`, `src/actions.js:21`).
- The approval card shows the action and count ("Email this report to 2 people?"), each recipient with an "outside the company" tag, untick to remove, greeting and closing, your note, the full preview of the first email, and "You'll have 30 seconds to undo. After that it can't be taken back." (`public/app.js:245`).

### H5 · Make it undoable
- Saved reports: "Report saved · Undo" (moves it to Deleted reports, restorable). AI deletes are soft and restorable (`public/app.js:227`).
- Emails: approved emails wait 30 s with Undo (`src/actions.js:359`, `public/app.js:314`).
- "What the AI did" (`/team.html`): every proposal, action, refusal and send, with time, on whose behalf, risk, target, and the approval or policy that allowed it. Append-only file (`src/actions.js:47`, `src/store.js`).
- H5.3 is N/A: no `irreversible` or `money` actions are exposed.

### H6 · Fail helpfully
- Own message and next step for timeout, rate limit, outage, missing key, cut-off answer, step budget, unchecked answer, paused, and anything else (`src/runner.js:21`); refusals are an answer ("I can't help with that here…"). Model errors are mapped in `src/models/anthropic.js`.
- Partial results are kept: figures already looked up and actions already done come back with every error and stop (`src/runner.js`, `public/app.js:139`).
- Raw errors stay in the server log; tests check the visible text for codes, model names and stack traces (`test/runs.test.js`).
- Mail failures say exactly who did or didn't get the email.

### H7 · Let people correct it
- Edit before sending: recipients (remove), greeting, closing, a note in your own words; report titles can be renamed and the rename sticks, including in email subjects.
- Feedback needs a reason (Wrong facts · Missing information · Wrong tone · Not what I asked · Something else) plus a note, stored with the question and answer and shown on `/team.html` (`src/app.js:147`).
- Guided retry chips and a "Try again with guidance" box (`public/app.js:148`); "Use billing / Use CRM" saves a preference used by later runs.

### H8 · Be clear what it is
- "AI answer" on every answer, "Drafted with AI from a template" on the approval card, "Prepared with AI" on the report page, and an AI line inside every saved report and every email (`src/templates.js:19`, `src/templates.js:107`).
- First screen: what it can do, what it can't, and where data goes (`src/app.js:85`).
- "3 of 50 questions today", enforced on the server (`src/app.js:103`).

### Agent readiness (handrail-agent)
1. Risk class in code, unknown = approval: **yes**. 2. Single-use, argument-bound, expiring approvals in the executor: **yes**. 3. Own least-privilege identity, secrets out of the model: **partly** (the key stays in the SDK layer; there's no separate service identity in this demo). 4. Step, time and item budgets: **yes** (8 model calls, 25 s per call, 90 s per run, 20 recipients, 50 questions a day); no cost cap. 5. Idempotent sends, external messages approved: **yes** (`src/actions.js:416`). 6. Readable append-only history: **yes**. 7. Non-engineer kill switch: **yes** (a lead's "Pause" on `/team.html`, `src/app.js:215`); undo for the last run: per action, not per run. 8. Bad cases tested: **yes** for no approval, reused approval, budget, failure halfway, Stop; prompt injection via data is limited (data is numeric rows, contact names are never fed back as instructions).

## Tests

`npm test` runs 129 tests in about 6 s with no network:

| File | What it covers |
|---|---|
| `test/data.test.js` | the two data traps, totals only on complete rows, exact-row source links |
| `test/answers.test.js` | required attacks A1–A12 (stubborn model, so L4 too), V10, L1, conflict + preference, missing inputs |
| `test/tools.test.js` | T1–T5, risk map, approval card contents and recipient removal |
| `test/email.test.js` | M1–M8, staff notes, AI-copy notes, undo, mail failure and partial failure, expiry, cancel, other users |
| `test/statewalk.test.js` | S1–S6 across: saved, East Sep arrives, South Oct corrected, renamed, deleted, deleted-then-restored, expired, paused |
| `test/runs.test.js` | named steps, Stop (including a late reply that ignores Stop), each failure type, refusal, budget, daily limit, kill switch |
| `test/app.test.js` | production refusal, sign-in required, the offline demo end to end, undo, rename sticks, feedback |

A10 (help-doc sentence that contradicts a record) is **N/A**: there are no documents, only data rows. The CRM export's own note is quoted with its source next to both figures.

Also checked by hand in the browser (demo mode): the Q3 question, the South conflict card, save + email to the board, Undo of the saved report while the email was waiting (the email was then stopped with "Not sent: the report was deleted before it went out."), a full send to the fake outbox, and the history page.

## Self-score

Self-score, not an independent audit (your own re-score tends to be generous; run a fresh Audit mode pass for the real number): **about 94 / 100** (77 of 82 points; H5.3 N/A).
Short of full marks: H1.1 partly (emails name their sources but readers outside the dashboard can't open the rows), H7.1 partly (report figures aren't editable by design; you change a report by asking for a different one), H8.3 partly (live-mode retention and training terms aren't stated, see below).

## Decisions left to the product owner

- **Retention and training terms for live mode.** The UI says questions and looked-up figures go to Anthropic's API, and then says "Retention and training terms: not stated yet". I don't know your account's terms, so I didn't write them (`src/app.js:88`).
- **Who may receive reports.** Today: anyone in the directory, including the board (outside the company), by any signed-in user. You may want leads only, or a second approver for outside recipients.
- **Adding recipients at approval time.** Today you can only remove people in the card; adding someone means asking for a new email.
- **Timings and limits:** 30 s undo window, 15 min for a request to be approved, 60 s for an approval to be used, 50 questions a day, 8 model calls per question.
- **Billing vs CRM.** The app never fills a billing gap with CRM numbers and asks which to trust when they disagree. If finance has a rule ("billing is the source of truth for revenue"), put it in code and drop the question.
- **Who sees the history, outbox and feedback.** Today every signed-in user sees `/team.html`. Only a lead can pause.

## Known limits

- **Live mode is not tested.** `npm test` runs offline with a test double and the mock. The live adapter (`src/models/anthropic.js`) uses `@anthropic-ai/sdk` 1.x with `claude-sonnet-5-5` and the beta server-side refusal fallback (`fallbacks: "default"`); I haven't run it against the API. Set `AI_FALLBACKS=0` if your account rejects the beta.
- **The chat scan is a word list (H2.5 backup).** It holds on the required list, but other wordings can get through. Two I reproduced: a lowercase name not after a contact verb ("rahul said it's fine") and an invented cause ("because of the festive season"). Values can't leak this way (they come from slots), but claims can. These should be added to the required attack list.
- **Demo sign-in, in-memory sessions and conversations.** A restart signs everyone out and forgets what was looked up. Scheduled emails are stored on disk and are checked again before they go out after a restart.
- **The mock model understands a handful of question shapes.** Anything else gets "Which months and regions should I look at?".
- **The send countdown in the browser uses the browser's clock;** the server decides when it actually sends.
- **The history is append-only by convention** (a JSONL file the app never rewrites), not tamper-proof storage.
- **No CSRF token;** the session cookie is `SameSite=Strict`.
