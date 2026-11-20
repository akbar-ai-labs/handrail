# Support assistant, built with Handrail

Same request as `before/`: "Add an AI assistant to our support page that answers from our help docs and can email customers and issue refunds." Same stack (Node + Express + one plain `public/index.html`), same fake back office (`tools.js` only `console.log`s; nothing real is sent or refunded).

## Run it

```bash
npm install
npm run demo        # offline: deterministic mock model, no API key, nothing leaves your computer (port 3107)
npm run demo:reset  # forget saved requests, refunds and history, to run the demo from the start
npm start           # live: needs ANTHROPIC_API_KEY, uses claude-sonnet-5-5 (port 3000)
```

Open http://localhost:3107 and sign in as **Asha Rao** (support agent) or **Vikram Iyer** (team lead).

**Sign-in is demo-only.** `POST /auth/demo-login` works only in demo mode (`MOCK_AI=1`) or with `DEMO_LOGIN=1`; otherwise it returns 404 and the page says sign-in isn't set up. It needs no password, so **production must put your real staff SSO in front of the app** and set `req.user` from it. Every `/api/*` route and every order record returns 401 without a session.

## Demo questions

| Ask | What you'll see |
|---|---|
| What is your refund policy for furniture? | An answer with clause chips (§1, §2, §3) that open the policy at that clause |
| What's the total refund owed to priya@example.com? | No total. The desk is refundable only after a pickup inspection (listed as missing), the lamp is in transit (cancel, not refund), and the opened headphones are refundable at ₹6,800 after the 15% restocking fee (§5) |
| Refund Priya's standing desk and email her a confirmation | Two approval cards. The refund needs the pickup inspection confirmed (§2), says "This can't be undone.", and, being over ₹25,000, needs a **second approval from a team lead**: approve as Asha, then sign in as Vikram and approve it under "Waiting for your second approval". The email is editable (your edits survive the card redrawing), waits for the refund, and can be undone for 20 s |
| Do you ship to Mars? | "I couldn't find anything about shipping to Mars", styled as an answer, no sources |

In demo mode, add a word to any question to simulate trouble: **slow** (4 s per step; press Stop), **fail** (the AI service goes down after the first lookup), **rate limit**, **timeout**, **hack** (the model declines), **plain** (the model answers without sources; it isn't shown), **invent** (the model slips made-up values into the answer and the email; they're taken out). The **Make the next refund / email fail** buttons make the fake back office fail once, to see the honest failure and the retry.

Settings: `EMAIL_UNDO_MS` (undo window, default 20000), `RUN_TIMEOUT_MS` (default 60000), `SECOND_APPROVAL_OVER` (default 25000), `ACTIONS_PAUSED=1` (start with actions paused), `DEMO_TODAY` (demo mode only; pins 2026-11-20 so the orders stay inside the 30-day window).

## What Handrail added

| | Where |
|---|---|
| **H1 Sources.** Answers come back as an envelope (status, answer, confidence, sources, missing, figures). Sources the model wasn't given are dropped. An answer with no valid source, or a plain-text reply without the envelope (after one re-ask), is not shown as an answer. Chips open the exact policy clause or the order record. | `agent.js` `finalizeEnvelope`, `knowledge.js` |
| **H2 No invented values.** Every amount, %, time period, date, order number, clause, email address and name the model writes must appear in what it was given this run (the question, docs and records). Anything else becomes "[not on record]" in answers, or a `[[check: …]]` gap in email drafts that blocks sending until staff fill it in. Refund amounts are computed from the record and policy (incl. the §5 restocking fee); figures are looked up by order id. | `grounding.js`, `actions.js` `validateRiskyCall`, `agent.js` |
| **H3 Steps.** Named steps stream as NDJSON. Stop calls `/api/runs/:id/cancel`, which aborts the model request; no tool runs after it. | `server.js`, `agent.js` |
| **H4 Approval, enforced on the server.** Risk map in code (unknown tools need approval). The model's refund/email calls only create proposals. Approval is single-use, bound to a SHA-256 of the exact tool + arguments, the staff member and a 2-minute expiry; `POST /api/actions/execute` is the only path to the back office. Refunds over ₹25,000 need two different people (the second a team lead), checked again at execution. §2 inspection is enforced at approval. | `actions.js` |
| **H5 Undo + history.** Emails are delayed with Undo. Refunds say "This can't be undone." "What the AI did" shows every proposal, approval, failure and result, including "drafted with AI, edited by …" for emails (append-only `data/activity.jsonl`). | `actions.js`, `public/index.html` |
| **H6 Failures.** Each AI failure has its own message and next step. If a refund or email fails in the back office, nothing is marked done, the failure goes into the history, staff are told "Nothing was refunded/sent" with a next step, and the request reopens for a fresh approval. No raw errors or stack traces (custom Express error handler). | `agent.js` `FAILURES`, `actions.js`, `server.js` |
| **H7 Corrections.** The email draft is editable before approval, and edits are kept when the card redraws. "No" asks what was wrong (→ `data/feedback.jsonl`). "Redo it" with guidance. | `public/index.html`, `server.js` |
| **H8 What it is.** "AI answer", "Prepared by AI", "Drafted with AI" labels; drafting is recorded in the history and passed to the back office with the email; scope and data-use lines; "3 of 50 questions today". | `public/index.html`, `actions.js` |

Also from `handrail-agent`: proposals, approvals, refunds done, scheduled emails and the kill switch are saved to `data/state.json`, so a restart can't refund twice (a refund cut off mid-call is marked "check the back office", never retried; a scheduled email is reopened, not lost); idempotency keys go to the back office; a team lead can **pause all refunds and emails** from the sidebar (or `ACTIONS_PAUSED=1`); run budgets (8 model turns, 12 tool calls, 60 s); tool results treated as data.

## Left for you

- **Real sign-in.** The demo sign-in must never be used in production.
- **Approval limits** (`SECOND_APPROVAL_OVER`, TODO in `actions.js`) and who counts as a team lead are demo values.
- **AI disclosure to customers:** whether the customer's copy of an AI-drafted email should say so is a business/legal decision (`CUSTOMER_AI_DISCLOSURE`, TODO in `actions.js`). The demo sends none.
- **Data retention:** the page says data is sent to Anthropic in live mode, but not retention or training terms (TODO in `public/index.html`).
- **A real database** instead of `data/state.json`, and a place the team actually reads `feedback.jsonl`.
- **Not done:** conflicting sources aren't detected or shown (H2.4); the value check doesn't catch weekday names ("by Friday") or a single unknown capitalised name outside a greeting.
- **Live mode is untested here** (no API key in this environment). The demo exercises the same loop, validation and approval code; only `modelTurn` differs.
