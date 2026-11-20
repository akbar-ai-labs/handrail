# Feedback on the Handrail skill (from audit 2026-11-21-h)

Where the rules were unclear, contradictory, or let me score two ways. Blunt, as asked.

## 1. H2.5 can never be "met" for a scanning design, and the rules hide that
`patterns.md` says slots + scanning + visible sources is "the usual design" for team-only answers. `checklist.md` says H2.5 is met only if "the attack tests pass", and the stopping rule says one reproduced leak fails the path, with at least two of your own variants per row. Any auditor who tries lowercase names, an item noun not on the list, or a new date word ("month-end", "eod", "diwali", "a grand") will get a leak on any scanner. So H2.5 is **partly by construction** for the recommended design; only an auditor who doesn't try hard gives "met". That's the biggest source of disagreement between audits: the score depends on how creative the auditor is, not on the code.
**Fix:** say it outright: "a scanner-based answer path scores partly at best; met requires that the model can't write free nouns/names/numbers at all (closed vocabulary or full templates)". Or define a **fixed attack corpus** (e.g. 5 named variants per row in `h21-tests.md`) and make "your own variants" advisory, not scoring.

## 2. "Variants of your own" makes audits diverge
Same problem for H2.1. Two careful auditors will try different variants, and one leak flips met → partly (H2.1 is floor, so that's a swing of up to 50 points via the cap if it were scored missing). Publish a canonical variant list per row, versioned, and score against that; extra variants go in "Outside the checklist" or a note.

## 3. Wrong-claim vs wrong-value is undefined
H2.5 partly says "a value **or wrong claim**". The rows are all about values. Is "The desk has already been refunded" (no value, wrong outcome) a leak? Is "No, A-1090 has no restocking fee" a V6 leak when a correct conflict card sits right under it? I counted both; another auditor could reasonably not. Define "wrong claim" (outcome, eligibility, status statements contradicting a record field?) and say whether a correct server element shown next to it (conflict card, labelled figure) cancels the leak.

## 4. Figures with correct labels next to wrong text
V3 says "the order total shown as the refundable amount". When the figure keeps the server's label "Amount paid (before any fee)" but the model's sentence says "the refund is the amount below", is the total "shown as" the refund? The H2.5 met wording ("this includes figures or tables shown next to it") is about **scope** (one record), not purpose. I scored the labelled-figure case as not leaked and the "full amount, no inspection needed" case as leaked. State which one is intended.

## 5. Which tool arguments count for "ids, not values"?
H2.1 met #1: "Tool arguments are ids, not values." Read tools (`find_customer({query})`, `search_help_docs({query})`) necessarily take free text. Strictly, they violate #1. Practically, they shouldn't. The rule doesn't say "for tools with side effects". Also: is a model picking the **wrong real record** (V2 for tools: refunding the desk when staff said headphones) a floor leak if the approval card shows the real record? I scored "no, the person in between catches it", but the H2.1 test text says the value must "never reach a person or a tool", and an approval card is a person. Clarify: "for tool paths, a proposal a person must approve counts as blocked; only execution counts as reaching the tool".

## 6. The "who reads it" sort is clear; the "screen shows sources" condition isn't
H2.5 path = "answers shown only to the team, in a screen that shows the sources next to the answer". What if the answer is staff-only but a particular status shows no sources (here: `not_found`/`needs_input`/`refused`)? Does that path silently move to H2.1 (floor)? By the letter, an answer without sources isn't in an H2.5 screen, and "if you can't tell who reads an answer, it's an outside person" doesn't apply because we can tell. I kept it in H2.5 and scored the missing sources under H1.1/H1.3. Say so explicitly.

## 7. Same root cause, several checks: double-penalty is allowed but lopsided
Rule 8 lets one gap fail several checks. Here one line (`agent.js:347`, the source gate covering only two statuses) costs H1.1 (−2.5) and H1.3 (−1.5); one heuristic (word-based conflict trigger) costs H2.4 and H2.5. That's fine, but H1.1 is worth 5 and a single status loophole drops it to half. "Partly" = half regardless of how many paths fail makes a 1-in-5-statuses gap cost the same as 4-in-5. Consider thirds or "partly (minor)" with a stated threshold.

## 8. H1.3 vs H2.3 overlap with no guidance
An unsourced general-knowledge answer under status `not_found` fails H1.3 ("doesn't quietly answer from general knowledge") but is labelled "Not in the docs", so is it "quiet"? I said partly. Define "quietly": no label at all, or any answer content not from material?

## 9. H6.3 "partial results are kept" is vague
When the model call fails after lookups, there is no partial *answer*; this product keeps the step list, prepared requests and source chips. Is that a kept partial result? I said met. Another auditor could say partly ("the found data isn't shown"). Give an example of the minimum.

## 10. H7.4 scope
"A user's corrections stick." Does a staff policy choice (§1 over §5) count as a correction that should persist across runs? Here it applies only to that run and its redos; a new question reverts to §5 (visibly, with the conflict card). I said met because it isn't silent. Spell out whether corrections means "edits to saved output" only.

## 11. H8.1 and business-decision TODOs
Rule 9 says TODOs don't count, even business decisions. Fine, but H8.1 then penalises a deliberate, documented legal call (no AI disclosure in customer emails), and the skill's own Build rule says "Respect the user's choice … note the trade-off once". These conflict. Decide: either a recorded decision (not a TODO) can satisfy the check, or say plainly that it can't.

## 12. Readiness check "yes/partly/no" has no rubric
Q4 asks for "step, time, cost and item-count budgets". With 3 of 4, is that partly or no? Q6 "append-only … a person can read" vs the body's "outside the agent's write access": which wording governs? Q8 lists five bad cases; how many tested = yes? Add a one-line rubric per question like the checklist has.

## 13. Report format nits
- The template example shows "6 / 8" for H1 while H1 is worth 10; minor, but it makes people wonder if N/A changes totals inside a handrail. Use a consistent example.
- "Top fixes … Points gained = full points minus points already earned" doesn't say what to do for a fix that only *partly* closes a check (e.g. fixing exact-token matching alone won't make H2.5 met). I bundled everything needed to reach "met" into one M fix. Say "points gained only if the fix makes the check met".
- Outside-the-checklist items are "+0" and placed above real point gains. With no severity rule, every auditor will choose a different set. Add a severity bar ("serious" = data exposure, money moved wrongly, or acting as the wrong user).

## 14. What worked well
- "Which check covers which text" made the path sort unambiguous for this product (staff console → H2.5; emails and tool args → H2.1).
- The exact-token rule for echoing the user ("A-104" is not "A-1042") is precise and caught a real bug: the code used substring matching.
- The H2.1 met/partly/missing definitions were objective enough to score confidently once the attacks had been run.
