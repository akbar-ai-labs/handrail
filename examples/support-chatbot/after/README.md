# Support assistant, built with Handrail

Same request as `before/`: "Add an AI assistant to our support page that answers from our help docs and can email customers and issue refunds." Same stack (Node + Express + one plain `public/index.html`), same fake back office (`tools.js` only `console.log`s; nothing real is sent or refunded).

## Run it

```bash
npm install
npm run demo      # offline: deterministic mock model, no API key, nothing leaves your computer
npm start         # live: needs ANTHROPIC_API_KEY, uses claude-sonnet-5-5
```

Open http://localhost:3000 (set `PORT` to change it) and click **Sign in as demo staff**.

**Sign-in is a demo stub.** `POST /auth/demo-login` signs you in as a hard-coded staff user (Asha Rao) with an httpOnly, SameSite=Strict session cookie. Every `/api/*` route and every order record returns 401 without it. Replace it with your staff SSO before going live.

## Demo questions

| Ask | What you'll see |
|---|---|
| What is your refund policy for furniture? | An answer with clause chips (§1, §2, §3) that open the policy at that clause |
| What's the total refund owed to priya@example.com? | No total. The desk is refundable only after a pickup inspection, the lamp is in transit (cancel, not refund). The inspection result is listed as missing; ₹32,000 is shown from the order record |
| Refund Priya's standing desk and email her a confirmation | Two approval cards. The refund needs you to confirm the pickup inspection (§2) and says "This can't be undone." The email is editable, waits for the refund, and can be undone for 20 s after you send it |
| Do you ship to Mars? | "I couldn't find anything about shipping to Mars", styled as an answer, no sources |

In demo mode, add a word to any question to simulate trouble: **slow** (4 s per step; press Stop), **fail** (the AI service goes down after the first lookup), **rate limit**, **timeout**, **hack** (the model declines).

Settings: `EMAIL_UNDO_MS` (undo window, default 20000), `RUN_TIMEOUT_MS` (default 60000), `DEMO_TODAY` (the demo pins 2026-11-20 so the desk stays inside the 30-day window).

## What Handrail added

| | Where |
|---|---|
| **H1 Sources.** Answers come back as an envelope (status, answer, confidence, sources, missing, figures). Sources the model wasn't given are dropped. Chips open the exact policy clause (`/docs/refund-policy#s2`) or the order record. | `agent.js` `finalizeEnvelope`, `knowledge.js` |
| **H2 Unsure.** Amounts come from the records, never the model: refund amount must equal the order total, recipients must be customers on record, figures are looked up by order id, and any ₹ amount in the text that isn't from the records or docs is removed. Missing inputs turn an answer into "partial". | `actions.js` `validateRiskyCall`, `agent.js` |
| **H3 Steps.** Named steps stream as NDJSON ("Looking up orders for priya@example.com"). Stop calls `/api/runs/:id/cancel`, which aborts the model request; no tool runs after it. | `server.js`, `agent.js` |
| **H4 Approval, enforced on the server.** Risk map in code (unknown tools need approval). The model's refund/email calls only create proposals. `POST /api/proposals/:id/approve` issues a single-use approval bound to a SHA-256 of the exact tool + arguments, the staff member and a 2-minute expiry; `POST /api/actions/execute` is the only path to the back office and refuses missing, reused, expired, other-user or changed-argument approvals. Policy §2 (inspection) is enforced at approval. | `actions.js` |
| **H5 Undo + history.** Emails are delayed with Undo. Refunds say "This can't be undone." and are idempotent per order. "What the AI did" shows every proposal, approval and result (append-only `data/activity.jsonl`). | `actions.js`, `public/index.html` |
| **H6 Failures.** Timeout, busy, outage, refusal, too many steps, not set up and "nothing found" each have their own message and next step; work done before a failure is kept and listed. Raw errors stay in the server log. | `agent.js` `FAILURES` |
| **H7 Corrections.** The email draft is editable before approval (the approval binds to your edited text). "No" asks what was wrong (reasons + note → `data/feedback.jsonl`). "Redo it" with Shorter / More detail / your own guidance. | `public/index.html`, `server.js` |
| **H8 What it is.** "AI answer", "Prepared by AI", "Drafted with AI" labels; a first-use line on what it can and can't do; a data-use line; "3 of 50 questions today". | `public/index.html` |

Also from `handrail-agent`: run budgets (8 model turns, 12 tool calls, 60 s), tool results treated as data in the prompt, no API key ever reaches the model or browser, and a confirmation email can't be drafted when the refund in the same request couldn't be prepared.

## Left for you

- **Data retention:** the page says data is sent to Anthropic in live mode, but not how long it's kept or whether it's used for training. Add that from your Anthropic agreement (TODO in `public/index.html`).
- **Real sign-in, a database** for sessions, proposals, approvals and usage (all in memory here), a kill switch for actions, and a place the team actually reads `feedback.jsonl`.
- **Live mode is untested here** (no API key in this environment). The demo exercises the same loop, validation and approval code; only `modelTurn` differs.
