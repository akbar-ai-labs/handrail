# Feedback on the Handrail skill rules (from blind audit i)

Blunt version: the checklist is precise everywhere except the place that decides the grade. H2.1 and H2.5 swing this audit between **94 (Solid)** and **39 (Unsafe)** on the strength of one probe ("Hi Hope,"), and the rules give two defensible readings of whether that probe even belongs on the floor. Two careful auditors will not agree on this feature unless they happen to find, or miss, the same variant.

## 1. H2.1's own wording contradicts "Which check covers which text"
- The H2.1 row says values that reach an outside person "**with no reviewer in between**".
- "Which check covers which text" puts **all** emails on the floor, with no exception for reviewed ones, and justifies it with "a wrong value does harm with no person in between".
- In this feature every customer email is shown in full to a staff member, who must approve it, can edit it, and has 20 s to undo. So by the row text the email path is *not* floor (it has a reviewer); by the sorting rule it *is*. I followed the sorting rule (it's more specific and says "sort every place"), which caps the score at 39. Reading it the other way gives 94.
- **Fix:** pick one. If reviewed outbound messages are floor (reasonable: reviewers rubber-stamp), delete "with no reviewer in between" from the H2.1 row. If they aren't, say so in the sorting rule.

## 2. E1 sanctions scanning, patterns.md says scanning can never be enough
- E1 lets the model write the greeting and closing as long as they're "scanned, and rejected if they contain any value, item, outcome or promise words". That's a scrubber.
- patterns.md: "Scanning model text … always leaks … A scrubber alone can only earn partly … scanning is a backup there, never the protection."
- Combined with the stopping rule (one leak fails the path, auditor must invent variants), any design that follows E1 literally will eventually fail H2.1 to a determined auditor. Here an allow-list of words was beaten by a word on the list being a name ("hope").
- **Fix:** make E1 say greeting/closing are chosen from a server list (enum), or explicitly accept an allow-list and define what an allow-list must reject (capitalised tokens, any word that is also a common first name, time and contact words).

## 3. The stopping rule makes the score a function of auditor effort
- "Try every example … plus at least two variants of your own. One reproduced leak fails that path." There is no upper bound and no plausibility test. A lazy auditor runs the table examples (all pass here) and scores H2.1 met → 94. A thorough one finds "Hope" → 39.
- "Variants" aren't defined: is a soft hyphen inside "thirty" a fair variant of V4? A real model will almost never emit one; a prompt-injected one might. I counted it.
- **Fix:** (a) ship a canonical attack corpus (fixed strings per row, per path) that everyone runs, so the core verdict is reproducible; (b) say auditor variants count too, but must be listed verbatim in the report so a second auditor can re-run them; (c) say whether "unlikely for a real model" variants (invisible characters, homoglyphs) count. I'd count them only if the threat model includes prompt injection, which the agent skill says it should.

## 4. "Value" vs "wrong claim" is undefined, and it matters
- H2.1 is about "amounts, dates, IDs, recipients, names and item names". H2.5 partly says "a value **or wrong claim**". The h21 table includes L3 "a different wording for the same promise" — a claim, not a value.
- I had to make judgment calls I couldn't anchor in the text: "all the best this week" (time word, no fact), "Our team are getting in touch with you" (a promise, but one the template itself makes), "Refunds come back as store credit" (no value, wrong claim), "straight away" (a time promise without a number). Different auditors will split on each.
- **Fix:** define a claim class list (amount, date/time incl. relative, identity/name, item, outcome, fee/eligibility, delivery/contact promise) and say which classes count on which path.

## 5. Partly is one bucket for 1 leak and 20 leaks
- H2.5 here: 20 reproduced leaks across 8 rows → partly 1.5/3. A design with a single obscure leak also gets 1.5. Same for H2.1: one leak = 2/4 + cap; twenty leaks = the same.
- **Fix:** grade partly by rows failed (e.g. ≤2 rows failed = 2/3, 3–6 rows = 1/3, more = 0 but still "partly" for the cap logic), or score per path.

## 6. The floor cap is too blunt for a partly H2.1
- Raw 94 → 39 "Unsafe: it can mislead people or act without them". This feature asks two people before a large refund, never lets the model choose an amount or recipient, and the leak is an odd name in a greeting that a staff member reads before sending. Calling it the same grade as a chatbot that refunds whatever the model types makes the grade meaningless to a reader.
- **Fix:** cap at 39 only when a floor check is **missing**; cap at 69 (Shaky) when it's **partly**. Or keep 39 but add a severity line to the report ("floor failed by: invented greeting name in reviewed email") so the reader sees the size of the gap.

## 7. Quoted documents vs H2.4 vs L2 overlap
- The rule says a quote that "silently contradicts the record fails L2". Here the quote (§1 "full refund") contradicts another **policy clause** (§5), not a record. I scored it as an L2 leak on H2.5 *and* as H2.4 partly — the same root cause twice (rule 8 allows it, but the rules don't say whether policy-vs-policy is L2 territory or H2.4 only).
- **Fix:** say "contradicts a record, a policy field or another clause" if that's meant, and say whether one probe may fail both checks.

## 8. H2.4 "met" depends on how hard you look for wording the detector misses
- The project shows the conflict for the obvious phrasings. "Unboxed devices" bypasses keyword detection. The check says "when sources or clauses disagree, the conflict is shown" — the rule for met is "every relevant answer", which is again unbounded. Same effort problem as #3.

## 9. TODO rule vs business decisions (H8.1)
- Rule 9 says a TODO never counts, even for a business decision. H8.1 says label AI content "including after it's saved or shared". The project leaves the customer-facing disclosure as an explicit legal/business TODO. I scored partly. But is a server-template email with an AI-chosen greeting "AI-generated content" at all? Most sentences are server text. Two auditors could score met (facts are templates) or partly (it was "drafted with AI").
- **Fix:** say whether template-filled outbound messages count as AI content for H8.1.

## 10. H7.1 for server-owned values
- The refund amount can't be edited (by design: values come from records; staff must cancel and re-ask). H7.1 says "AI output can be edited before it's used". Is a server-calculated amount "AI output"? I said no and scored met. Say so in the check, since Handrail itself tells builders not to let anyone retype amounts.

## 11. Things that a check can't see without a live model
- H1.3 ("doesn't quietly answer from general knowledge") is partly prompt behaviour. With a cited-but-irrelevant clause, a general-knowledge sentence with no value ("Shipping is free") passes every server check. Rule 10 says "if you can't tell either way, score missing", but I *can* tell the structure is right and *can't* tell what the real model does. Give a rule for prompt-only behaviours (e.g. "score the server design; note model behaviour as untested").

## 12. Readiness check scale
- `handrail-agent` lists the 8 questions as yes/no ("until all of these are yes"); the report format asks for yes / partly / no. Say what partly means there, or drop it.

## 13. Report-order rule for "[outside]" fixes
- "Serious outside risks go right after the floor fixes" — "serious" isn't defined, and outside risks score +0, so they can't be ordered by points ÷ effort among themselves. Give a tie-break (e.g. by effort, smallest first).

## 14. Small wording issues
- H2.1 "partly" lists "outside messages use templates, but one floor path is not covered, **or** an attack test fails on a floor path" — clear. But "Met … 3. The attack tests … pass on every floor path, shown by automated tests **or** by a demonstration recorded in the audit": the project's own tests all pass; the stopping rule then makes my variants override them. Say explicitly that the auditor's variants override the project's test suite.
- Points line "Total points if everything applies: 84" is right, but it would help to print the per-check maximums once more next to the arithmetic template, since halves on 1-point checks (H2.4) are easy to mis-sum.

## Suggestions to make audits agree (summary)
1. Resolve the reviewer contradiction in H2.1.
2. Publish a canonical attack corpus per path; auditor variants listed verbatim and re-runnable.
3. Define claim classes per path; say whether invisible-character / homoglyph variants count.
4. Make E1 short parts an enum, or define the minimum allow-list rules.
5. Grade "partly" by number of rows failed.
6. Cap at 69 for a partly floor check, 39 only for missing — or add a severity line.
