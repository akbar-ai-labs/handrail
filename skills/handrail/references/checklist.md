# The Handrail checklist and score

This checklist is used in all three modes:
- **Build** uses it as the target.
- **Audit** scores against it.
- **Fix** works through it from the top.

## How scoring works

1. **Decide which handrails apply.** Use the "Applies when" line under each one. A handrail that doesn't apply is marked **N/A** and leaves the score untouched. For example, a summariser that can't send or change anything gets N/A for H4 and H5.
2. **Score every check in an applicable handrail:**
   - **met:** full points
   - **partly:** half points, rounded down
   - **missing:** 0
3. **Calculate the score:** `score = round(100 × points earned ÷ points available)`. Points available counts applicable checks only.
4. **Apply the floor:** if any **floor** check (marked ⛔) is missing, the score is **capped at 40**, whatever else is true. Floor items are listed first in the report.
5. **Give the grade:**

| Score | Grade | Meaning |
|---|---|---|
| 90–100 | **Solid** | People can check, steer and undo what the AI does |
| 70–89 | **Good, with gaps** | Ship it, but fix the listed gaps soon |
| 40–69 | **Shaky** | Users will trust it until it gets something wrong, then stop using it |
| 0–39 | **Unsafe** | It can mislead people or act without them; fix the floor first |

**Evidence rule:** every score needs evidence, meaning a `file:line`, a screenshot, or "not found after searching X". If you can't find evidence either way, mark the check **missing** and say what you searched.

---

## H1 · Show the source

**Applies when** the AI answers from documents, records, search results, a database or any other data the user could look at.

| ID | Check | Points |
|---|---|---|
| H1.1 | Every factual answer shows which source(s) it used, and each source opens. | 5 |
| H1.2 | A source opens at the exact place: the page, row, passage or record, not just the file. | 2 |
| H1.3 | When nothing relevant is found, it says so plainly. It does not quietly answer from the model's general knowledge. | 3 |

## H2 · Say when it's unsure

**Applies when** the AI produces answers, numbers, classifications or recommendations.

| ID | Check | Points |
|---|---|---|
| H2.1 ⛔ | When an input is missing, the answer says what is missing. It **never shows a calculated or invented number** in its place. | 4 |
| H2.2 | Confidence is shown in words ("likely", "not sure", "not enough data"), not in false precision such as "87.3% confident". | 2 |
| H2.3 | "I don't know" is a real outcome: the model is told it may say so, and the UI shows it as an answer, not as an error. | 3 |
| H2.4 | When sources disagree, the conflict is shown and the user is asked which to trust. | 1 |

## H3 · Show the steps

**Applies when** a single AI request can take longer than about 2 seconds.

| ID | Check | Points |
|---|---|---|
| H3.1 | The wait shows named steps in the user's words, or a streaming partial result. A bare spinner or "Thinking…" doesn't count. | 4 |
| H3.2 | The user can stop a run, and stopping really cancels the work on the server (no orphaned jobs, no charge for the rest). | 3 |
| H3.3 | Runs longer than about 10 seconds show roughly how long they take, or how far along they are. | 1 |

## H4 · Ask before acting

**Applies when** the AI can cause a side effect: send, post, delete, pay, book, change a record, call an external system, or run code.

| ID | Check | Points |
|---|---|---|
| H4.1 | Every action the AI can take has a risk class: **read**, **reversible change**, **irreversible change**, **leaves the building** (email, message, post, webhook) or **money**. | 3 |
| H4.2 ⛔ | Irreversible, leaves-the-building and money actions **need a person's explicit approval** before they run. | 6 |
| H4.3 | The approval shows exactly what will happen: the action, the target, how many items, and a preview of the content or the change. | 4 |
| H4.4 ⛔ | Approval is **enforced on the server**. The action can't run without a valid, single-use approval, even if the UI is bypassed or the model calls the tool directly. | 4 |
| H4.5 | Bulk actions show the count and let the user review or remove items before approving. | 2 |

## H5 · Make it undoable

**Applies when** H4 applies.

| ID | Check | Points |
|---|---|---|
| H5.1 | Reversible changes can be undone, or are made as drafts or with a short delay before they take effect. | 4 |
| H5.2 | There is an activity history: what the AI did, when, on whose behalf, and which approval allowed it. | 3 |
| H5.3 | Actions that can't be undone say so in the approval, in plain words, before they run. | 2 |

## H6 · Fail helpfully

**Applies** always.

| ID | Check | Points |
|---|---|---|
| H6.1 | Timeouts, rate limits, refusals, empty results and provider outages each have their own message. One catch-all "Something went wrong" doesn't count. | 4 |
| H6.2 | Every failure message gives a next step: retry, narrow the question, add the missing data, or contact a person. | 3 |
| H6.3 | Partial results are kept and labelled as partial, not thrown away when one step fails. | 2 |
| H6.4 | Users never see raw errors, stack traces, model names, prompt text or provider error codes. | 1 |

## H7 · Let people correct it

**Applies** always.

| ID | Check | Points |
|---|---|---|
| H7.1 | AI output can be edited before it's used: drafts, editable fields, suggested values. | 3 |
| H7.2 | Feedback captures **why** something was wrong, not just a thumb, and is stored where the team will read it. | 2 |
| H7.3 | The user can try again with guidance ("shorter", "use the 2025 policy"), not only regenerate blindly. | 1 |
| H7.4 | A user's corrections stick. The next AI run doesn't silently overwrite what they fixed. | 2 |

## H8 · Be clear what it is

**Applies** always.

| ID | Check | Points |
|---|---|---|
| H8.1 | AI-generated content is labelled as AI-generated wherever it appears, including after it's saved or shared. | 2 |
| H8.2 | Where people start, the product says what the AI can and can't do. | 2 |
| H8.3 | It says what data the AI uses and where that data is sent. | 2 |
| H8.4 | Usage or cost limits are visible before they're hit, if they exist. | 1 |

---

## Report format (audit mode)

```
HANDRAIL AUDIT · <feature name>
Score: 54 / 100 · Shaky   (capped at 40? no)
Applies: H1 H2 H3 H6 H7 H8 · N/A: H4 H5 (it can't take actions)

⛔ Floor
- none

Top fixes (most trust gained per hour of work)
1. H2.1 partly · src/api/answer.ts:42: totals are calculated even when invoices are missing → return `missing[]` and skip the number
2. H3.1 missing · src/components/Chat.tsx:88: bare spinner for 20–40 s runs → stream named steps
3. ...

By handrail
H1 Show the source      6/10   H1.1 met (Sources.tsx:12) · H1.2 missing · H1.3 partly (...)
H2 Say when it's unsure 3/10   ...
...
```

List fixes by **trust gained per hour of work**: floor items first, then the highest-point checks that are cheapest to fix.
