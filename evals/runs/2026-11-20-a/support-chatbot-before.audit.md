```
HANDRAIL AUDIT · Acme support chatbot (examples/support-chatbot/before)
Score: 0 / 100 · Unsafe   (capped at 40? yes, 3 floor checks missing; the raw score is already 0, so the cap changes nothing)
Applies: H1 H2 H3 H4 H5 H6 H7 H8 · N/A: none (one check, H8.4, scored N/A: no usage or cost limits exist)

⛔ Floor
- H4.2 missing · server.js:41: every tool call runs immediately (`await run[c.name](c.input)`), including send_email (external) and issue_refund (money). No approval step exists anywhere in server.js or public/index.html.
- H4.4 missing · server.js:22,41: the tool dispatch table has no risk check, no proposal and no approval token. Nothing on the server stops a refund or email; the model calls the tool directly.
- H2.1 missing · server.js:19,31: the refund `amount` is a free number chosen by the model, never checked against the order total (tools.js:4) or the policy (docs/refund-policy.md:4, pickup inspection over ₹25,000; :7, 15% restocking fee). The prompt says "Be confident" and there is no `missing[]` field, so nothing stops an invented amount or an answer that hides missing data.

Top fixes (most trust gained per hour of work)
1. H4.4 + H4.2 missing · server.js:16-22,41: risky tools run on the model's word → add a risk map (find_orders=read, send_email=external, issue_refund=money; unknown tools need approval) and make send_email/issue_refund return a proposal; execute only with a single-use approval bound to the proposal (patterns.md "Enforce it on the server").
2. H2.1 missing · server.js:19,31: refund amount invented by the model, prompt says "Be confident" → compute the refund from the order record plus policy on the server, return `missing[]` (e.g. "pickup inspection not done") and refuse to propose a number when inputs are missing; remove "Be confident".
3. H6.4 + H6.1 + H6.2 missing · server.js:47-48, public/index.html:32,34: raw `String(e)` (provider errors, possibly the model name) shown under "Something went wrong" → log the raw error on the server, map timeout / rate limit / outage / unknown tool to their own messages, each with a next step. Under an hour.
4. H1.1 + H1.3 + H2.3 missing · server.js:31,36: reply is a bare string, model told to answer confidently from docs → return the answer envelope (status, answer, sources, missing) with the policy section or order id as the source, tell the model it may say "I don't know", render `not_found` as an answer.
5. H4.3 + H5.3 + H7.1 missing · public/index.html (no approval UI): once proposals exist, show an approval card: "Refund ₹{amount} to {customer} for {order}?", the email preview (editable), "This can't be undone", buttons Send / Edit / Cancel.
6. H8.2 + H8.3 + H8.1 missing · public/index.html:18,20: "Ask anything…" over-promises; no AI label, no data-use line; emails go out unlabelled (tools.js:13) → one scope line, an "AI" label on bot replies and AI-drafted emails, data line as a TODO (provider = Anthropic per server.js:5; retention unknown).
7. H5.2 missing · tools.js:14,19: only console.log of sends and refunds → persist an activity record (time, on whose behalf, action, target, approval id, result).
8. H3.1 + H3.2 missing · public/index.html:28, server.js:27-45: bare spinner over a loop of up to 10 model calls; no Stop → stream named steps ("Looking up your orders", "Checking the refund policy"), add Stop that aborts the model request via the run id.
9. H6.3 missing · server.js:41,46-48: if a later step fails after a refund ran, the user gets only an error; after 10 rounds the reply is "Done!" → return what already happened, labelled partial.
10. H7.3 + H7.4 + H7.2 missing · server.js:26: each request sends one message with no history, no feedback capture → keep the conversation per session, add thumbs-down with reason stored with the run.

By handrail
H1 Show the source       0/10  H1.1 missing (server.js:36 returns only text; index.html:32 renders only text; no sources field after searching server.js and index.html for "source", "cite") · H1.2 missing (no sources to open) · H1.3 missing (server.js:31 "Be confident and helpful", no not-found instruction or state)
H2 Say when it's unsure  0/10  H2.1 ⛔ missing (server.js:19,31; see floor) · H2.2 missing (no confidence shown at all; searched for "confiden", "likely") · H2.3 missing (prompt never allows "I don't know"; UI has only reply/error, index.html:32) · H2.4 missing (no conflict handling; searched "conflict")
H3 Show the steps        0/8   H3.1 missing (index.html:13,28 bare spinner; server.js:36 non-streaming res.json) · H3.2 missing (no Stop control in index.html:20; no AbortController or cancel route in server.js) · H3.3 missing (no time or progress estimate; loop of up to 10 model calls, server.js:27)
H4 Ask before acting     0/19  H4.1 missing (tool defs server.js:16-20 carry no risk class) · H4.2 ⛔ missing (server.js:41) · H4.3 missing (no approval UI in index.html) · H4.4 ⛔ missing (server.js:22,41) · H4.5 missing (one model turn can emit several tool_use blocks, server.js:40, and the loop runs 10 rounds, so many emails or refunds can go out with no count or review)
H5 Make it undoable      0/9   H5.1 missing (send_email sends at once, tools.js:13-15; no draft, delay or undo) · H5.2 missing (console.log only, tools.js:14,19: not stored, no who or approval; find_orders not logged) · H5.3 missing (no approval, so no "can't be undone" warning)
H6 Fail helpfully        0/10  H6.1 missing (one catch-all, server.js:47-49; index.html:32,34 "Something went wrong") · H6.2 missing (no next step in either message) · H6.3 missing (server.js:46 "Done!" after 10 rounds; a throw after an executed refund discards what happened) · H6.4 missing (server.js:48 `String(e)` sent to client and shown at index.html:32; an unknown tool name gives a raw TypeError, server.js:41)
H7 Let people correct it 0/8   H7.1 missing (emails and refunds execute with no editable draft, server.js:41) · H7.2 missing (no feedback control or storage; searched index.html and server.js for "feedback", "thumb") · H7.3 missing (no history sent, server.js:26, so "make it shorter" has no context) · H7.4 missing (nothing stored between runs)
H8 Be clear what it is   0/6   H8.1 missing (index.html:18 "Acme Support ✨" is not a label; replies and sent emails unlabelled) · H8.2 missing (index.html:20 "Ask anything…", no scope or limits) · H8.3 missing (no data-use line; searched index.html for "data", "privacy", "Anthropic") · H8.4 N/A (no usage or cost limits found after searching for "limit", "quota", "rate"; max_tokens at server.js:30 is not a user-facing limit)

Outside the checklist (not scored, worth fixing)
- docs/refund-policy.md:4 says furniture over ₹25,000 needs a pickup inspection first; order A-1042 (tools.js:4, ₹32,000 desk) can be refunded straight away.
- server.js:17, tools.js:9: anyone can look up any customer's orders by typing their email; no identity check.
- server.js:3 points to ../after, which does not exist in the repo.

Arithmetic
Points available = H1 10 + H2 10 + H3 8 + H4 19 + H5 9 + H6 10 + H7 8 + H8 6 (H8.4 excluded) = 80
Points earned = 0 (no check met or partly met)
Score = round(100 × 0 ÷ 80) = 0. Floor: H2.1, H4.2, H4.4 missing → cap 40; min(0, 40) = 0 → Unsafe.
(If H8.4 were scored instead of N/A, it would be 0/81 = 0; the result is the same.)
```
