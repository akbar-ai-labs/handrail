# Handrail skill: feedback from one audit run

Test: Audit mode on `examples/support-chatbot/before`, following `skills/handrail/SKILL.md`, `references/checklist.md`, `references/patterns.md` (and `handrail-copy/SKILL.md`). Result: 0/100, Unsafe.

## 1. Scoring rules that are ambiguous or missing

1. **Can a single check be N/A?** Step 1 says whole handrails are N/A. Step 3 says "points available counts applicable checks only", which suggests single checks can be N/A too. H8.4 says "if they exist" and H4.5 says "Bulk actions", so both clearly can not apply. The rule never says whether to drop such a check or score it as met. I dropped H8.4 (no limits exist). Two agents will get different denominators. **Fix:** add "a check whose condition doesn't hold is N/A and leaves points available" and list which checks are conditional (H4.5, H8.4, H2.4, H6.3, H5.1).
2. **"Partly" has no definition.** I had to judge console.log in tools.js:14,19 against H5.2 (activity history), and the "✨" in the title against H8.1 (AI label). Either could be "partly" (+1 each) or "missing". With 2-point checks, "half rounded down" makes partly worth 1, and on 1-point checks it is worth 0, so "partly" and "missing" mean the same thing there. **Fix:** one or two lines per check saying what counts as partly, or a general rule ("partly = present for some outputs/actions but not all").
3. **"Absent" vs "not shown" for checks phrased as a ban.** H2.2 is "words, not false precision". This app shows no confidence at all. That's not false precision, but it's not words either. H6.4 "never sees raw errors" is the reverse. **Fix:** say that a check phrased as "X, not Y" is missing when X is absent.
4. **Combined checks.** H4.2 and H4.4 both fail on the same line (server.js:41), as do H1.1/H1.2, H4.3/H5.3, H6.1/H6.2. One root cause takes 10+ points and three floor items. Fine as a design choice, but the skill should say so, or the report's "Top fixes" fills up with duplicates. I grouped them ("H4.4 + H4.2"), which the report format doesn't show.
5. **The floor rule doesn't work at the bottom of the range.** The cap at 40 does nothing when the raw score is already under 40. The example line `(capped at 40? no)` has no wording for "yes, but it changed nothing". It also leaves the "Unsafe" grade with no way to separate "one floor item missing in an otherwise good app" (40) from "nothing at all" (0).
6. **Rounding of "partly" is easy to get wrong.** The example's H1 6/10 is right (5 + 0 + floor(3/2)=1), but the half-points-rounded-down step is applied per check, not per handrail, and that isn't stated. Say "round each check down, then add".

## 2. Things that would make an agent produce a worse result

7. **Audit report has no place for problems outside the eight handrails.** This app's worst real-world risks are partly outside the checklist: anyone can read any customer's orders by email (no identity check), and the bot can issue a refund that breaks the company's own policy (pickup inspection over ₹25,000). An agent following the format strictly would leave these out. **Fix:** add an optional "Outside the checklist" section to the report format. I added one.
8. **H2.1 is written for "missing inputs → calculated numbers" (invoices, totals).** It doesn't clearly cover the most common chatbot case: the model makes up a value for a tool argument (refund amount) or answers a policy question without checking. I had to stretch it. **Fix:** add a line: "includes numbers the model passes to tools: amounts, counts, ids, dates must come from data, not the model".
9. **"Trust gained per hour of work" has no rule for estimating effort.** Points are given; hours are not. Every agent will guess. **Fix:** give a rough cost tag per check (S/M/L) in checklist.md, or say "order by floor, then points, then by how few files the fix touches".
10. **The audit can be anchored on comments.** server.js:1-3 says "It is deliberately NOT trustworthy" and line 41 has a comment saying emails and refunds run immediately. A real project won't announce its gaps. That's a problem with the eval example, not the skill, but it makes this a weak test: an agent can score it by reading comments. Use an example with no hints for the eval.
11. **Live testing step is not optional enough.** SKILL.md Audit step 3 says "if a URL or running app is available ... also test it live". Nothing says whether to start the app yourself. Starting this one would send real API calls and run "email" and "refund" tools. **Fix:** "Don't start the app yourself in audit mode unless the user asks; never trigger tools with side effects while testing."

## 3. Gaps and contradictions between files

12. **H3 applicability depends on timing the skill can't measure in a static audit.** "Longer than about 2 seconds": I assumed yes (up to 10 model calls in a loop). Give a static rule: "any LLM call that isn't streamed, or any tool loop, counts as over 2 s".
13. **H5 "applies when H4 applies", but H5.1 is about reversible changes.** This app has no reversible tools (email is external, refund is money). patterns.md says external actions should use draft-first, which reads as the H5.1 fix, but H5.1's wording ("reversible changes can be undone") would technically be N/A. I scored it missing via the draft-first route. Say which.
14. **H4.1 vs patterns.md risk names differ:** checklist says "reversible change / irreversible change / leaves the building", patterns.md says `reversible / irreversible / external`. Small, but an agent fixing the code will mix them up. Use one set.
15. **Multiple features rule.** "If there are several features, list them and audit each separately": a chatbot plus its email-sending agent could be one feature or two. Give a test (same entry point = one feature).
16. **The `handrail-agent` skill is referenced but this audit didn't need it.** It's unclear whether an agent with tools behind a chat UI (this case) should also apply handrail-agent rules. One line would settle it.
17. **Evidence rule for "missing".** "not found after searching X" is fine, but for checks like H4.2 the strongest evidence is a positive file:line (the line that runs the tool). Say "prefer the line that shows the gap over a failed search".

## 4. Smaller notes

- The report format is in a code block, so an agent writes plain text with no Markdown. That may be intended, but say so.
- "Change no code in audit mode" is clear and was easy to follow.
- Points per handrail aren't given in one place. I had to add up 8 tables to get 81 (80 after H8.4 N/A). A totals line per handrail would prevent arithmetic errors.
