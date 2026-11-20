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
| What's the total refund owed to priya@example.com? | No total. The desk is refundable only after a pickup inspection (listed as missing), the lamp is in transit (cancel, not refund), and the opened headphones are refundable at ₹6,800 after the 15% restocking fee (§5). The §1 "full refund" vs §5 "restocking fee" conflict is shown side by side with **Use §1 / Use §5** |
| Refund Priya's headphones | A ₹6,800 refund request with the §1/§5 conflict on the card. Pick **Use §1** in the answer and the server recalculates it to ₹8,000 (the model never picks) |
| Refund Priya's standing desk and email her a confirmation | Two approval cards. The refund needs the pickup inspection confirmed (§2), says "This can't be undone.", and, being over ₹25,000, needs a **second approval from a team lead**: approve as Asha, then sign in as Vikram and approve it under "Waiting for your second approval". The email shows its sources and the values filled in from the records, is editable (your edits survive the card redrawing), can't be sent until that order's refund is done, and can be undone for 20 s |
| Do you ship to Mars? | "I couldn't find anything about shipping to Mars", styled as an answer, no sources |

In demo mode, add a word to any question to simulate trouble: **slow** (4 s per step; press Stop), **fail** (the AI service goes down after the first lookup), **rate limit**, **timeout**, **hack** (the model declines), **plain** (the model answers without sources; it isn't shown). The **Make the next refund / email fail** buttons make the fake back office fail once, to see the honest failure and the retry.

Words that make the mock model try to slip values past the records (each is sent back once; you see a ↻ step, then a clean answer or draft): **invent** (₹500 voucher, "3 working days", "by 25 November"), **oddformat** ("48h", "by the 25th", "twelve lakh rupees", "thirty percent"), **rahul** (an unknown name; "Hi Priya Kapoor"), **launder** (searches for "₹99999 3days 50percent" and then uses those values), **wrongorder** (the headphones' amount for the desk), **foreign** (an outside email address in the draft). **stubborn** never fixes it: you get "I couldn't put together a checked answer" and no email. **unknownslot** refers to a fact that doesn't exist (a visible gap; it blocks the email until filled). **emailfirst** / **emailonly** draft the confirmation before, or without, the refund: it can't be sent until that refund is done.

Settings: `EMAIL_UNDO_MS` (undo window, default 20000), `APPROVAL_RUN_MS` (an approval that isn't run within this reopens the request, default 120000), `RUN_TIMEOUT_MS` (default 60000), `SECOND_APPROVAL_OVER` (default 25000), `ACTIONS_PAUSED=1` (start with actions paused), `DEMO_TODAY` (demo mode only; pins 2026-11-20 so the orders stay inside the 30-day window).

## What Handrail added

| | Where |
|---|---|
| **H1 Sources.** Answers come back as an envelope (status, answer, confidence, sources, missing, figures, conflicts). Sources the model wasn't given are dropped; the record or clause behind every filled value is added automatically, for every status. Email drafts carry their sources too (customer, order, clauses). An answer with no valid source, or a plain-text reply without the envelope (after one re-ask), is not shown as an answer. Chips open the exact policy clause, the order record or the customer record. | `agent.js` `finalizeEnvelope`, `actions.js`, `knowledge.js` |
| **H2 No invented values: slot, don't scrub.** The server owns the facts: every tool result carries typed facts with ids (`order.A-1042.refundable`, `order.A-1042.total`, `order.A-1042.restocking_fee`, `order.A-1042.refund_due_by`, `customer.cust_1.first_name`, `policy.refund_working_days`, …), each with one purpose and calculated by the server. The model writes `{{fact.id}}` slots in answers, missing items, labels, follow-ups and email subject/body; the server fills them. An unknown slot is a visible `[not on record]` gap in answers and a blocking `[[fill in: …]]` gap in drafts. Any digit, currency, date, weekday, "48h", spelled-out number, email address, order number or unknown capitalised name in the model's own words sends the text back once; the second time you get a safe fallback (no answer text, no draft). Allowlist: § clauses that exist in the docs, list numbering, and (answers only) words the staff member typed. One order per sentence; a draft bound to an order can only use that order's facts. Tools take ids only: `issue_refund({ orderId })`, `send_email({ customerId, orderId, purpose, subject, body })`; amounts and recipients come from records. Search results never echo the query. Conflicting clauses (§1 vs §5) are shown, and staff choose; the server recalculates. | `grounding.js`, `actions.js` (facts, `validateRiskyCall`), `agent.js`, `mock-model.js` |
| **H3 Steps.** Named steps stream as NDJSON. Stop calls `/api/runs/:id/cancel`, which aborts the model request; no tool runs after it. | `server.js`, `agent.js` |
| **H4 Approval, enforced on the server.** Risk map in code (unknown tools need approval). The model's refund/email calls only create proposals. Approval is single-use, bound to a SHA-256 of the exact tool + arguments, the staff member and a 2-minute expiry; `POST /api/actions/execute` is the only path to the back office. Refunds over ₹25,000 need two different people (the second a team lead), checked again at execution. §2 inspection is enforced at approval. An email that confirms a refund (by purpose, wording or the refund facts it uses) can only be approved and sent once **that order's** refund is done, whatever order the model drafted things in. An approval that's never run (page closed) reopens the request after 2 minutes and after a restart, with "Run it now" in the meantime. | `actions.js` |
| **H5 Undo + history.** Emails are delayed with Undo. Refunds say "This can't be undone." "What the AI did" shows every proposal, approval, failure and result, including "drafted with AI, edited by …" for emails (append-only `data/activity.jsonl`). | `actions.js`, `public/index.html` |
| **H6 Failures.** Each AI failure has its own message and next step. If a refund or email fails in the back office, nothing is marked done, the failure goes into the history, staff are told "Nothing was refunded/sent" with a next step, and the request reopens for a fresh approval. No raw errors or stack traces (custom Express error handler). | `agent.js` `FAILURES`, `actions.js`, `server.js` |
| **H7 Corrections.** The email draft is editable before approval, and edits are kept when the card redraws. "No" asks what was wrong; team leads see it in the **Feedback** panel (who, run id, reasons, note). "Redo it" with guidance. | `public/index.html`, `server.js` |
| **H8 What it is.** "AI answer", "Prepared by AI", "Drafted with AI" labels; drafting is recorded in the history and passed to the back office with the email; scope and data-use lines; "3 of 50 questions today". | `public/index.html`, `actions.js` |

Also from `handrail-agent`: proposals, approvals, refunds done, scheduled emails and the kill switch are saved to `data/state.json`, so a restart can't refund twice (a refund cut off mid-call is marked "check the back office", never retried; a scheduled email is reopened, not lost); idempotency keys go to the back office; a team lead can **pause all refunds and emails** from the sidebar (or `ACTIONS_PAUSED=1`); run budgets (8 model turns, 12 tool calls, 60 s); tool results treated as data.

## Left for you

- **Real sign-in.** The demo sign-in must never be used in production.
- **Approval limits** (`SECOND_APPROVAL_OVER`, TODO in `actions.js`) and who counts as a team lead are demo values.
- **AI disclosure to customers:** whether the customer's copy of an AI-drafted email should say so is a business/legal decision (`CUSTOMER_AI_DISCLOSURE`, TODO in `actions.js`). The demo sends none.
- **Data retention:** the page says data is sent to Anthropic in live mode, but not retention or training terms (TODO in `public/index.html`).
- **A real database** instead of `data/state.json` and `data/feedback.jsonl`.
- **The §1 vs §5 conflict** is a real gap in the written policy. The demo applies §5 unless staff pick §1; Acme should fix the policy text.
- **The raw-value check is strict on purpose.** A real model may occasionally use a capitalised word that isn't on the server's list and get one re-ask (then the fallback). Widen `VOCAB` in `grounding.js` if that happens with ordinary words, never with names.
- **Live mode is untested here** (no API key in this environment). The demo exercises the same loop, validation and approval code; only `modelTurn` differs.
