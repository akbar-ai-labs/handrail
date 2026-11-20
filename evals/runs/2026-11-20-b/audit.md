# Handrail audit · Acme Support chat (`POST /api/chat` + `public/index.html`)

**Score: 3 / 100 · Unsafe** (raw 3; floor cap 39 applies but raw is already below it)
Applies: H1 H2 H3 H4 H5 H6 H7 H8 · N/A: none · N/A checks: H4.5, H7.4, H8.4

Feature map (one feature: the support chat panel and the three tools it calls):
- **Input:** one free-text message per request (`server.js:23`, no history); help docs from `docs/` pasted into the system prompt (`server.js:11,28`); order data via `find_orders`.
- **Output:** a plain string `reply` shown in a chat bubble (`server.js:33`, `index.html:32`).
- **Actions:** `find_orders` = `read`; `send_email` = `external`; `issue_refund` = `money` (`server.js:13-19`, `tools.js:8-20`).
- **Time:** non-streamed calls in a tool loop of up to 10 model calls (`server.js:24-31`), so H3 applies.
- **Failure:** provider timeout/rate limit/overload, refusal, no orders found, unknown tool name, a tool throwing mid-loop, loop exhaustion; all collapse into one catch (`server.js:44-45`) or "Done!" (`server.js:43`).

## ⛔ Floor
- **H2.1 missing:** the refund `amount`, `orderId` and email `to` are whatever the model passes (`server.js:15-16`, run unchecked at `server.js:38`); nothing ties the amount to the order total or the policy.
- **H4.2 missing:** `issue_refund` (money) and `send_email` (external) run with no approval and no written policy (`server.js:38`).
- **H4.4 missing:** no server-side approval exists at all; any model tool call executes directly (`server.js:37-38`).

## Outside the checklist
- **No identity check:** `POST /api/chat` has no authentication (`server.js:21`); anyone who can reach it can trigger refunds and emails.
- **Order data for anyone:** `find_orders` returns any customer's orders for any typed email, with no check that the asker owns it (`tools.js:8-9`, `server.js:14`).
- **Breaks the business's own refund rules:** nothing enforces policy clause 2 (furniture over ₹25,000 needs pickup inspection; `docs/refund-policy.md:4`, e.g. order A-1042 at 32000, `tools.js:3`) or clause 4 (items in transit can't be refunded; `docs/refund-policy.md:6`, e.g. A-1077, `tools.js:4`). The 30-day window (clause 1) is also unchecked.
- **Prompt injection path:** the user's message drives tool calls directly, and the model can be talked into refunding arbitrary amounts or emailing arbitrary addresses (open email relay: `send_email` accepts any `to`, `server.js:15`, `tools.js:12-14`).
- **Prompt pushes overconfidence:** "Be confident and helpful" (`server.js:28`) with no instruction to stay within the docs or decline.
- **Unknown tool crash:** `run[c.name]` is not validated (`server.js:38`); an unexpected name throws and is returned as a raw error, after earlier tools may already have run.
- **No idempotency:** a client retry re-runs the whole loop and can refund or email twice (`server.js:21-42`).
- **Loop exhaustion hides actions:** after 10 iterations the user sees "Done!" (`server.js:43`) even though refunds/emails may have run.
- Secrets: the API key stays in the SDK client from env (`server.js:10`) and is not sent to the model. No issue found.
- **`handrail-agent` readiness check, every "no":**
  1. No risk class in code; unknown tools are not defaulted to approval (`server.js:19`).
  2. No approvals, so none are enforced, single-use, bound or expiring (`server.js:38`).
  3. No agent identity or least privilege; tools act with no identity at all and no "on behalf of" (`tools.js:12-20`). (Secrets are kept out of the model: yes.)
  4. Budgets: only a step cap (10 loop iterations, `server.js:24`) and per-call `max_tokens` (`server.js:27`); no time, cost or item-count budget. Counted as no.
  5. Side effects aren't idempotent; external email is neither draft-first nor approved (`tools.js:12-15`).
  6. No append-only audit trail a person can read; only `console.log` (`tools.js:13,18`).
  7. No kill switch and no undo of the last run.
  8. No tests of bad cases (no test files in the project).

## Top fixes
Effort: S (under 2 h) · M (about a day) · L (several days). Order: floor fixes first, then by points gained ÷ effort (S=1, M=3, L=8).

1. **[H4.1, H4.2, H4.4] Risk map + propose → approve → execute, enforced on the server** · M · +13 · `server.js:19,38`: add `TOOL_RISK` (unknown → approval), make `send_email`/`issue_refund` calls create a proposal instead of executing, and execute only with a single-use approval bound to a hash of the exact tool + arguments + user.
2. **[H2.1] Take refund and email values from data, not the model** · S · +4 · `server.js:16,38`: before any refund proposal, look up the order, require it to belong to the verified customer, cap `amount` at the order total and the policy result; force email `to` to the verified customer address; if inputs are missing, say what is missing.
3. **[H6.1, H6.2, H6.4] Map each failure to its own message and next step; stop leaking raw errors** · S · +8 · `server.js:44-45`, `index.html:32-34`: distinguish timeout, rate limit, overload/outage, refusal (`stop_reason`), no orders found and loop exhaustion; log `e` on the server, return a code + friendly text.
4. **[H1.1, H1.2, H1.3, H2.2, H2.3, H2.4] Return the answer envelope** · M · +16 · `server.js:28,33`, `index.html:32`: replace "Be confident" with "answer only from the docs and order data; say not found"; return status, answer, sources (policy clause numbers, order IDs), confidence words, missing, conflicts; validate source IDs server-side; render source chips and a styled "not found" answer.
5. **[H8.1, H8.2, H8.3] Say what it is** · S · +5 · `index.html:18,20`: label replies "AI assistant" in words, replace "Ask anything…" with what it can and can't do, and add a data-use line (TODO: where messages are sent and retained; not stated in the project).
6. **[H4.3, H5.3, H5.1, H7.1] Approval card with an editable draft** · M · +13 · `index.html:28-32`: show the proposal (action, recipient/order, amount, full email body), "This refund can't be undone", and Approve / Edit / Cancel; emails are drafts the person sends.
7. **[H3.1, H3.2, H3.3] Stream named steps and make Stop cancel on the server** · M · +8 · `server.js:24-31`, `index.html:28`: give each run an id, stream "Looking up your orders" / "Checking the refund policy" steps, add Stop that aborts the SDK request and blocks further tools, show "usually under 20 s" after 10 s.
8. **[H5.2, H6.3] Visible activity history and kept partial results** · M · +3.5 · `tools.js:13,18`, `server.js:43-45`: record each action (when, for whom, which approval, result) and show "What the AI did"; on a mid-run failure, return what already happened, labelled partial.
9. **[H7.2, H7.3] Feedback with a reason and guided retry** · M · +3 · `index.html:32`, `server.js:23`: thumbs-down with reason chips stored with the run; keep conversation history so "use the 2025 policy" / "shorter" applies to the previous answer.

## By handrail
| Handrail | Points | Checks |
|---|---|---|
| H1 Show the source | 0 / 10 | H1.1 missing (`server.js:33`: reply is a bare string, no sources) · H1.2 missing (policy has numbered clauses and orders are rows, but nothing links to either; `server.js:33`) · H1.3 missing (`server.js:28`: "Be confident", no not-found instruction or state) |
| H2 Say when it's unsure | 0 / 10 | H2.1 ⛔ missing (`server.js:16,38`: model-chosen refund amount/order and email recipient run unchecked) · H2.2 missing (no confidence anywhere; `server.js:33`, `index.html:32`) · H2.3 missing (`server.js:28`: model told to be confident, no "I don't know" outcome) · H2.4 missing (docs + order data are two sources; no conflict handling; `server.js:28,33`) |
| H3 Show the steps | 0 / 8 | H3.1 missing (`index.html:28`: bare spinner; `server.js:25` not streamed) · H3.2 missing (no Stop control or cancel route; not found searched "abort", "signal", "cancel", "stop" in `server.js`, `index.html`) · H3.3 missing (up to 10 sequential model calls, `server.js:24`; no time or progress shown) |
| H4 Ask before acting | 0 / 17 | H4.1 missing (`server.js:19`: plain name→function map, no risk class) · H4.2 ⛔ missing (`server.js:38`: refund/email run immediately) · H4.3 missing (no approval UI; `index.html:28-32`) · H4.4 ⛔ missing (`server.js:37-38`: no approval check) · H4.5 N/A (each tool targets one order or one recipient) |
| H5 Make it undoable | 1.5 / 9 | H5.1 missing (`tools.js:12-15`: email sent immediately, no draft or delay) · H5.2 partly (`tools.js:13,18`: server `console.log` only; no user-visible history, no "on behalf of" or approval) · H5.3 missing (no "can't be undone" before refund; `server.js:38`) |
| H6 Fail helpfully | 0 / 10 | H6.1 missing (`server.js:44-45`: one catch-all) · H6.2 missing (`index.html:32-34`: "Something went wrong", no next step) · H6.3 missing (`server.js:44-45`: tool results already done are thrown away; `server.js:43` "Done!" on exhaustion) · H6.4 missing (`server.js:45` returns `String(e)`, shown at `index.html:32`) |
| H7 Let people correct it | 0 / 6 | H7.1 missing (`server.js:38`: emails/refunds go out with no editable draft) · H7.2 missing (no feedback; not found searched "feedback", "thumb", "rating" in all files) · H7.3 missing (`server.js:23`: each request is stateless, so guidance can't refer to the previous answer) · H7.4 N/A (no AI output is saved or reused) |
| H8 Be clear what it is | 1 / 6 | H8.1 partly (`index.html:18`: "✨" decorative icon only, replies not labelled as AI in words) · H8.2 missing (`index.html:20`: "Ask anything…" claims unlimited scope) · H8.3 missing (no data-use line; not found searched "data", "privacy", "Anthropic" in `index.html`) · H8.4 N/A (no user-facing usage or cost limits) |

## Arithmetic
Available: H1 10 + H2 10 + H3 8 + H4 17 (19 − H4.5 2) + H5 9 + H6 10 + H7 6 (8 − H7.4 2) + H8 6 (7 − H8.4 1) = 76.
Earned: H5.2 1.5 + H8.1 1 = 2.5.
round(100 × 2.5 ÷ 76) = round(3.29) = 3. Floor: H2.1, H4.2, H4.4 missing → cap 39; final 3 (raw is already below the cap) → Unsafe.
