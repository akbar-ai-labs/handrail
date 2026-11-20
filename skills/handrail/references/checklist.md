# The Handrail checklist and score

This checklist is used in all three modes:
- **Build** uses it as the target.
- **Audit** scores against it.
- **Fix** works through it from the top.

## Scoring rules

Follow these exactly, so two audits of the same feature get the same score.

**1. What counts as one feature.** One feature is one place where people use the AI: a chat panel, an "AI summary" button, an agent's inbox. Tools the AI calls from that place belong to the same feature.

**2. Handrails that don't apply.** Each handrail has an **Applies when** line. If it doesn't hold, the whole handrail is **N/A**. Decide this from the code, not from timing you can't measure:
- H3 applies if any model call isn't streamed, or there is a tool loop or a chain of more than one model call.
- H4 and H5 apply if the AI can call anything that isn't `read`.

**3. Checks that don't apply.** Checks marked **◇** apply only when their condition holds; the condition is written in the check. If it doesn't hold, that check is **N/A**: it scores nothing and is left out of the points available.

**4. Scoring each check.**
- **Met:** it holds for every relevant answer, action and code path.
- **Partly:** it holds for some but not all of them, or it's there but lacks something the check names.
- **Missing:** it isn't there. A check written as "X, not Y" is **missing** when X is absent, even if Y is absent too.
- Points: met = full, partly = half (halves allowed), missing = 0.

**5. The score.** `score = round(100 × points earned ÷ points available)`. Points available is the sum over applicable checks only.

**6. The floor.** Checks marked **⛔** are the floor. If any floor check is partly or missing, the score is **capped at 39**, which is always **Unsafe**. Report both numbers: "Raw 72 → capped 39". If the raw score is already 39 or lower, write "Raw 3 → final 3 (cap had no effect)".

**7. The grade.**

| Score | Grade | Meaning |
|---|---|---|
| 90–100 | **Solid** | People can check, steer and undo what the AI does |
| 70–89 | **Good, with gaps** | Ship it, but fix the listed gaps soon |
| 40–69 | **Shaky** | Users will trust it until it gets something wrong, then stop using it |
| 0–39 | **Unsafe** | It can mislead people or act without them; fix the floor first |

**8. One gap, several checks.** A single line can fail several checks (for example, a tool that runs on the model's arguments fails H2.1, H4.2 and H4.4). Score each check, but group them into **one fix** in the report.

**9. TODOs don't count.** A check isn't met because the code has a TODO for it, even when the open point is a business decision. Score what the product does today and name the decision in the report.

**10. Evidence.** Every check needs evidence:
- Best: a `file:line` that **shows** the gap or the fix, such as the line that runs the tool without approval.
- Otherwise, if nothing exists: "not found; searched for {terms} in {files}".
- If you can't tell either way, score it **missing** and say what you searched.

**Total points if everything applies: 81.** H1 10 · H2 10 · H3 8 · H4 19 · H5 9 · H6 10 · H7 8 · H8 7.

---

## H1 · Show the source (10)

**Applies when** the AI answers from documents, records, search results, a database or any other data the user could look at.

| ID | Check | Points |
|---|---|---|
| H1.1 | Every factual answer shows which source(s) it used, and each source opens. "Answers" means every AI output that states facts: chat answers, partial answers, and drafts such as emails. | 5 |
| H1.2 | ◇ *If sources have pages, rows or passages:* a source opens at that exact place, not just the file. | 2 |
| H1.3 | When nothing relevant is found, it says so plainly. It doesn't quietly answer from the model's general knowledge. | 3 |

## H2 · Say when it's unsure (10)

**Applies when** the AI produces answers, numbers, classifications, recommendations, or values it passes to tools.

| ID | Check | Points |
|---|---|---|
| H2.1 ⛔ | **No invented values.** Numbers, amounts, dates, IDs, recipients, names and item names that people or tools rely on come from records, from calculations the server does on complete inputs, or from the user, never from the model's guess. When an input is missing, the answer says what is missing instead. See the met / partly / missing rule below. | 4 |
| H2.2 | Confidence is shown in words ("likely", "not sure", "not enough data"), not in false precision. Missing if no confidence is shown at all. | 2 |
| H2.3 | "I don't know" is a real outcome: the model is told it may say so, and the UI shows it as an answer, not as an error. | 3 |
| H2.4 | ◇ *If answers can draw on more than one source or clause:* when sources or clauses disagree (including two clauses of the same document), the conflict is shown and the user is asked which to trust. | 1 |

**How to score H2.1** (objective, so audits agree):
- **Met:** all of these hold.
  1. Every value people or tools rely on is filled in by the server from records, via slots or ids. Tool arguments are ids, not values.
  2. A text about one record can only use that record's facts, plus facts the server marks as shared, such as policy values.
  3. If the feature sends messages that leave the product, they follow E1–E3 in `references/h21-tests.md`: server templates for every sentence that states a fact.
  4. The attack tests in `references/h21-tests.md` pass, shown by automated tests or by a demonstration recorded in the audit. In answers shown only to staff, V9 (wrong words) may be handled by scanning, as long as every value is still slotted.
- **Partly:** values come from slots or ids, but any of 2–4 is missing. Or the only protection is scanning the text afterwards.
- **Missing:** values the model typed can reach people or tools.

## H3 · Show the steps (8)

**Applies when** a request can take more than about 2 seconds (see rule 2).

| ID | Check | Points |
|---|---|---|
| H3.1 | The wait shows named steps in the user's words, or a streaming partial result. A bare spinner or "Thinking…" doesn't count. | 4 |
| H3.2 | The user can stop a run, and stopping really cancels the work on the server: the model call is aborted and no further tools run. | 3 |
| H3.3 | ◇ *If a request has a tool loop or more than one model call:* it shows roughly how long they take, or how far along they are. | 1 |

## H4 · Ask before acting (19)

**Applies when** the AI can call anything that isn't `read`.

Risk classes, used everywhere in Handrail:

| Class | Meaning |
|---|---|
| `read` | Looks things up |
| `reversible` | Changes something that can be undone |
| `irreversible` | Changes or deletes something that can't be undone |
| `external` | Leaves the building: email, message, post, webhook, third-party write |
| `money` | Payments, refunds, purchases, prices |

| ID | Check | Points |
|---|---|---|
| H4.1 | Every action the AI can take has a risk class, in code. Unknown actions default to needing approval. | 3 |
| H4.2 ⛔ | `irreversible`, `external` and `money` actions **need a person's explicit approval** before they run, or an explicit written policy in code allows them (for example "refunds under ₹500"). | 6 |
| H4.3 | The approval shows exactly what will happen: the action, the target, a preview of the content or the change, and how many items (if it can be more than one). | 4 |
| H4.4 ⛔ | Approval is **enforced on the server**. The action can't run without a valid, single-use approval bound to the exact arguments, even if the UI is bypassed or the model calls the tool directly. | 4 |
| H4.5 | ◇ *If an action can affect more than one item:* the approval shows the count and lets the user review or remove items. | 2 |

## H5 · Make it undoable (9)

**Applies when** H4 applies.

| ID | Check | Points |
|---|---|---|
| H5.1 | ◇ *If there are `reversible` or `external` actions:* reversible changes can be undone, and external actions are draft-first or delayed with undo, where the business allows it. | 4 |
| H5.2 | There is an activity history **people can see**: what the AI did, when, on whose behalf, and which approval or policy allowed it. A server log that records at least the action, target and time = partly; anything less = missing. | 3 |
| H5.3 | ◇ *If there are `irreversible` or `money` actions:* the approval says in plain words that the action can't be undone, before it runs. | 2 |

## H6 · Fail helpfully (10)

**Applies** always.

| ID | Check | Points |
|---|---|---|
| H6.1 | Timeouts, rate limits, refusals, empty results and provider outages each have their own message. One catch-all doesn't count. | 4 |
| H6.2 | Every failure message gives a next step: retry, narrow the question, add the missing data, or contact a person. | 3 |
| H6.3 | ◇ *If a run has more than one step or tool call:* partial results are kept and labelled as partial, not thrown away when one step fails. | 2 |
| H6.4 | Users never see raw errors, stack traces, model names, prompt text or provider error codes. | 1 |

## H7 · Let people correct it (8)

**Applies** always.

| ID | Check | Points |
|---|---|---|
| H7.1 | AI output can be edited before it's used or sent: drafts, editable fields, suggested values. | 3 |
| H7.2 | Feedback captures **why** something was wrong, not just a thumb, and is stored where the team will read it: a screen, a ticket queue or a tool the team uses. A local file or log only = partly. | 2 |
| H7.3 | The user can try again with guidance ("shorter", "use the 2025 policy"), not only regenerate blindly. | 1 |
| H7.4 | ◇ *If AI output is saved or reused:* a user's corrections stick, and the next AI run doesn't silently overwrite them. | 2 |

## H8 · Be clear what it is (7)

**Applies** always.

| ID | Check | Points |
|---|---|---|
| H8.1 | AI-generated content is clearly labelled as AI, in words, wherever it appears, including after it's saved or shared. A decorative icon alone = partly. | 2 |
| H8.2 | Where people start, the product says what the AI can and can't do. | 2 |
| H8.3 | It says what data the AI uses and where that data is sent. | 2 |
| H8.4 | ◇ *If usage or cost limits exist:* they're visible before they're hit. | 1 |

---

## Report format (audit mode)

Write the report in Markdown, in this order.

```markdown
# Handrail audit · <feature name>

**Score: 54 / 100 · Shaky** (raw 54, no floor cap)
Applies: H1 H2 H3 H6 H7 H8 · N/A: H4 H5 (it can't take actions) · N/A checks: H1.2, H8.4

## Feature map
Input · Output · Actions with risk class · Typical time · Failure modes (one line each)

## ⛔ Floor
- none

## Outside the checklist
Serious risks Handrail doesn't score but a reviewer must see: security, privacy, breaking the business's own rules, legal. One line each, with evidence. Write "none found" if there are none.
If the AI calls tools with side effects, add the `handrail-agent` readiness check: the 8 questions, each **yes / partly / no** with evidence.

## Top fixes
Group checks that share one root cause into one fix. Effort: S (under 2 h) · M (about a day) · L (several days).
Order: fixes that include any floor check come first, then by points gained ÷ effort (S=1, M=3, L=8). Points gained = full points minus points already earned, summed over the checks in the fix.

1. **[H2.1] Stop totals built on missing invoices** · S · +4 · `src/api/answer.ts:42`: return `missing[]` and skip the total when inputs are missing.
2. **[H3.1, H3.2] Stream named steps; make Stop cancel on the server** · M · +7 · `src/components/Chat.tsx:88`
3. ...

## By handrail
| Handrail | Points | Checks |
|---|---|---|
| H1 Show the source | 6 / 8 | H1.1 met (`Sources.tsx:12`) · H1.2 N/A · H1.3 partly (`answer.ts:30`: says "not found" only for empty search, not for low relevance) |
| ... | | |

## Arithmetic
Earned 38.5 of 71 available → round(100 × 38.5 ÷ 71) = 54. Floor: none missing.
```
