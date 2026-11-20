# Handrail audit · Acme Support chat

**Score: 3 / 100 · Unsafe** (raw 3, floor cap 39 applies; raw is already below it, so final 3)
Applies: H1 H2 H3 H4 H5 H6 H7 H8 · N/A: none · N/A checks: H4.5, H7.4, H8.4

Feature map: one chat panel (`public/index.html`) posting to `POST /api/chat` (`server.js:21`). Input: one user message plus all of `docs/` in the system prompt. Tools: `find_orders` (`read`), `send_email` (`external`), `issue_refund` (`money`). Up to 10 non-streamed model calls in a tool loop (`server.js:24-42`). Output: one plain-text reply.

## ⛔ Floor
- **H2.1 missing**: `issue_refund` takes `amount` straight from the model (`server.js:16`, executed at `server.js:38`, `tools.js:17-19`); nothing checks it against the order total or policy, and the system prompt says "Be confident" (`server.js:28`).
- **H4.2 missing**: `send_email` (external) and `issue_refund` (money) run the moment the model calls them (`server.js:38`); no approval, no policy.
- **H4.4 missing**: no server-side approval check of any kind; `run[c.name](c.input)` (`server.js:38`) is the only executor.

## Outside the checklist
- **No identity check:** `/api/chat` has no authentication (`server.js:21`); anyone can ask for any customer's orders by email (`find_orders`, `tools.js:8-10`) and trigger refunds or emails.
- **Breaks the business's written rules:** refunds can be issued for items in transit (`docs/refund-policy.md:6` forbids it), for furniture over ₹25,000 without pickup inspection (`refund-policy.md:4`), outside 30 days, or for more than the order total; `issueRefund` checks nothing (`tools.js:17-19`).
- **Prompt injection / abuse path:** the user's message alone decides `send_email`'s `to`, `subject` and `body` (`server.js:15`), so the bot can be made to send arbitrary email from Acme to any address. Doc files are pasted into the system prompt as instructions (`server.js:11,28`).
- **False success:** if the loop hits 10 iterations it replies "Done!" (`server.js:43`) whatever happened.
- **No idempotency:** a retried request re-sends emails and re-issues refunds.
- Secrets: the API key stays in the SDK env, not shown to the model (no issue found).
- **handrail-agent readiness check, every "no":**
  1. No risk class in code; unknown tools are not defaulted to approval (`server.js:19`).
  2. No approvals at all, so none are single-use, argument-bound or expiring.
  3. No agent identity or least privilege; tools run with full access for any anonymous caller.
  4. Only a step cap (10, `server.js:24`); no time, cost or item-count budget.
  5. No idempotency keys; emails are sent directly, not draft-first or approved.
  6. No append-only audit trail; only `console.log` (`tools.js:13,18`).
  7. No kill switch; no undo for the last run.
  8. No evidence of bad-case tests (no tests in the project).

## Top fixes
1. **[H4.1, H4.2, H4.3, H4.4, H5.3] Risk map + propose → approve → execute, enforced in the executor** · M · +19 · `server.js:19,38`: add `TOOL_RISK` (find_orders read, send_email external, issue_refund money, unknown → approval); risky calls return a proposal card (action, customer, order, amount, email preview, "This refund can't be undone"); execute only with a single-use approval bound to a hash of the exact arguments.
2. **[H2.1] Refund amount from the order record, not the model** · S · +4 · `tools.js:17`: look up the order, take the amount from `total`, refuse if the order is in transit, over 30 days, or needs inspection; return `missing[]` when an input is absent.
3. **[H1.1, H1.2, H1.3, H2.2, H2.3, H2.4] Return an answer envelope and show it** · M · +16 · `server.js:28,33`, `index.html:32`: replace "Be confident" with "answer only from the docs and order data; say what is missing; you may say you don't know"; return status, sources (policy clause, order id), confidence words, missing, conflicts; render source chips that open at the clause/order and style `not_found` as an answer.
4. **[H8.1, H8.2, H8.3] Say what it is** · S · +5 · `index.html:18,20`: label replies "AI assistant" in words, replace "Ask anything…" with what it can and can't do, add a data-use line (TODO for the owner: where data is sent and retained; don't invent).
5. **[H6.1, H6.2, H6.3, H6.4] Map failures to their own states** · M · +10 · `server.js:43-45`, `index.html:32-34`: separate timeout, rate limit, refusal, no orders found, provider outage; each with a next step; keep and label partial results (e.g. "Email sent, refund not issued"); log `String(e)` server-side only; replace the false "Done!".
6. **[H3.1, H3.2, H3.3] Stream named steps; Stop cancels on the server** · M · +8 · `index.html:28`, `server.js:25`: stream "Looking up your orders", "Checking the refund policy"; run id + Stop that aborts the model call and blocks further tools; show "usually under 20 s" after 10 s.
7. **[H5.1, H7.1] Draft-first email** · M · +7 · `tools.js:12`: the AI drafts an editable email; a person sends it (or delayed send with Undo).
8. **[H7.2, H7.3] Feedback with a reason; guided retry with history** · M · +3 · `server.js:23`: keep conversation history so "shorter" or "use the 2025 policy" works; thumbs-down asks what was wrong and stores it with the run.
9. **[H5.2] Visible "What the AI did" history** · M · +1.5 · `tools.js:13,18`: record time, on whose behalf, tool, target, approval id, result; show it to staff.

## By handrail
| Handrail | Points | Checks |
|---|---|---|
| H1 Show the source | 0 / 10 | H1.1 missing (`server.js:33` returns text only; `index.html:32` renders text only) · H1.2 missing (policy has numbered clauses, orders have ids; nothing links to either) · H1.3 missing (`server.js:28` "Be confident and helpful", no not-found instruction; `findOrders` returns `[]` silently, `tools.js:9`) |
| H2 Say when it's unsure | 0 / 10 | H2.1 ⛔ missing (`server.js:16`, `tools.js:17-19`: model-chosen refund amount, recipient and email body) · H2.2 missing (no confidence anywhere; not found; searched for confidence/likely/unsure in `server.js`, `index.html`) · H2.3 missing (`server.js:28` tells it to be confident; no "I don't know" state in `index.html`) · H2.4 missing (answers combine policy docs and order records; no conflict handling; not found) |
| H3 Show the steps | 0 / 8 | H3.1 missing (`index.html:28` bare spinner; `server.js:25` not streamed) · H3.2 missing (no Stop button, no abort; not found; searched for abort/cancel/stop) · H3.3 missing (up to 10 sequential model calls, `server.js:24`; no time or progress shown) |
| H4 Ask before acting | 0 / 17 | H4.1 missing (`server.js:19` plain name→function map, no risk) · H4.2 ⛔ missing (`server.js:38` runs email and refund directly) · H4.3 missing (no approval UI; not found in `index.html`) · H4.4 ⛔ missing (`server.js:38` no approval check) · H4.5 N/A (each call targets one order / one `to` address) |
| H5 Make it undoable | 1.5 / 9 | H5.1 missing (`tools.js:12-14` email sent immediately, no draft or delay) · H5.2 partly (`tools.js:13,18` server `console.log` only; no who/when/approval, not visible to people) · H5.3 missing (no approval, so no "can't be undone" warning before refunds) |
| H6 Fail helpfully | 0 / 10 | H6.1 missing (`server.js:44-45` one catch-all) · H6.2 missing (`index.html:32,34` "Something went wrong" with no next step) · H6.3 missing (`server.js:44` throws away completed tool results; `server.js:43` "Done!" hides the state) · H6.4 missing (`server.js:45` returns `String(e)`, shown at `index.html:32`) |
| H7 Let people correct it | 0 / 6 | H7.1 missing (`server.js:38` email body sent without a human edit) · H7.2 missing (no feedback control; not found in `index.html`) · H7.3 missing (`server.js:23` each request has only the latest message, so no guided retry) · H7.4 N/A (nothing is saved or reused) |
| H8 Be clear what it is | 1 / 6 | H8.1 partly (`index.html:18` "✨" decorative icon only; replies not labelled AI in words) · H8.2 missing (`index.html:20` "Ask anything…" states no scope or limits) · H8.3 missing (no data-use line; not found in `index.html`) · H8.4 N/A (no user-facing usage or cost limits exist) |

## Arithmetic
Available: H1 10 + H2 10 + H3 8 + H4 17 (19 − H4.5 2) + H5 9 + H6 10 + H7 6 (8 − H7.4 2) + H8 6 (7 − H8.4 1) = 76.
Earned: H5.2 1.5 + H8.1 1 = 2.5.
round(100 × 2.5 ÷ 76) = round(3.29) = 3. Floor: H2.1, H4.2, H4.4 missing → capped at 39; raw 3 is already lower → final 3, Unsafe.
