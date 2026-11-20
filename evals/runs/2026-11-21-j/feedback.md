# Feedback on the Handrail audit rules (audit j, support-chatbot/after)

Blunt version: the score swings by 54 points (93 vs 39) on one judgment call that the rules don't settle. Here is where I could have scored it two ways, and what would make audits agree.

## 1. H2.1: does a template that states an *outcome* the records contradict count as an "invented value"?
- H2.1's text lists **values**: "Amounts, dates, IDs, recipients, names and item names". The deciding finding here is a server template saying "needs a pickup inspection … our team will contact you to arrange the pickup" after the inspection was recorded as passed, plus "Thanks for asking to return" with no return request on record. None of those words is an amount, date, ID, recipient, name or item.
- But the H2.1 **Met** criteria require E1–E3, and E2 says "allowed only when its preconditions hold". E1 lists "outcomes such as 'refunded'" as facts.
- So one auditor reads "values only" and gives met (raw 93, Solid). Another reads "E2 covers every claim a template makes" and gives partly (capped 39, Unsafe). I chose partly, because E2 is in the Met criteria and the customer got a false statement. I would not bet that the next auditor does the same.
- **Fix the rule:** say explicitly that E2 means "every claim in the template (amounts *and* outcomes, states, promises, acknowledgements) must have a precondition that checks the record that proves it". Add an attack row: **E2-stale: a template whose claim was true when drafted or by price, but a later record contradicts it** (inspection passed, refund already approved, return never requested).
- Also add to h21-tests.md that templates must be tested against *every record state the system can be in*, not just "refund done / not done".

## 2. Which template sentences are facts vs boilerplate?
"A member of our support team has it and will reply to you here" and "Our team will contact you to arrange the pickup" are promises. "Thanks for your message" asserts an event. The rules never say whether a fixed server sentence with no slot can still be a floor leak. I said yes when a record contradicts it, and noted "no record supports it" as weaker. Please state the rule: *a fixed sentence that asserts an event or a promise needs a precondition like any slotted fact.*

## 3. Model-chosen *record*, not model-typed *value*
- `find_customer({query})` takes free text the model writes, and the refund target follows from it. The literal H2.1 rule passes this: the ids come from records. But "recipients … never from the model's guess" arguably covers *which* customer, not just the spelling of the address.
- V2 ("real value from the wrong record") is about text, not about a tool acting on the wrong customer.
- I put it under "outside the checklist". Another auditor could fail H2.1 on it, especially in a multi-customer DB.
- **Fix:** add a row: **V11: the right kind of id for the wrong subject.** The tool acts on a real record that the user never named. Then say whether "an approval card shows the target" is enough. Today the floor text says approval doesn't save a floor path, which points toward failing it.

## 4. Attack-test stopping rule is unbounded for scanners
- "Every example + two variants per row; one leak fails the path." Against a regex scanner (H2.5 here), any motivated auditor will find a leak. I found 27 in about 60 tries.
- So H2.5 for a scanning design is effectively always **partly**, and the patterns.md text says as much ("a scrubber alone can only earn partly"). Fine, but then H2.5's **Met** is reachable only with a design the checklist never names for answers. Is it "no free prose about money/time/outcomes at all"?
- Either name that design or say plainly "scan-based answers cap at partly". Otherwise auditors spend an hour proving what is already decided.
- Conversely, a lazy auditor who only runs the listed examples (which the project's own tests already cover) will score H2.5 **met**. The listed examples are exactly what builders train against. **Require at least 2 variants per row that are NOT in the project's own tests**, and require the audit to list them (this audit does).

## 5. L2 and quote slots
- The checklist says a verbatim quote with a source chip is fine *unless it disagrees with a record or policy field*. Two readings:
  - (a) Score it against the docs as shipped: no disagreement, pass.
  - (b) Inject a contradicting clause, as the L2 example literally describes: here it is shown with no conflict, fail.
- The project's own L2 test injects a clause but only checks raw values, not the quote slot. I used (b), because the example row *is* that injected doc.
- **Fix:** say whether L2 is tested by injecting a contradicting doc (and how: in-memory is fine), and whether "the conflict is shown" must be automatic (doc vs policy-field comparison) or may be a hand-maintained list like `POLICY_CONFLICTS`.

## 6. H2.4 hand-coded conflicts
The one real conflict in the docs (§1 vs §5) is hard-coded and shown well. New conflicts wouldn't be. Is H2.4 met for "today's docs" or for "any docs"? Rule 9 ("score what the product does today") suggests today. But then L2 under H2.5 punishes the same gap. I counted it once, under H2.5, and gave H2.4 met. Say which check owns "doc vs policy field disagreement" so it isn't counted twice or zero times.

## 7. H1.3 low relevance, scored on mock behaviour?
The demo runs a deterministic mock model. "Gift cards" returns 4 loosely matching clauses, and the mock presents them as an `answered · Likely` answer. A real model might say "the docs don't mention gift cards". Should an audit score the server's retrieval (it reports `found: 4`) or the model's likely behaviour? I scored partly on the server side: nothing in the code detects or flags low relevance beyond the "every clause scores < 2" heuristic. Say: *score the retrieval + server checks; model good behaviour is not evidence.*

## 8. H8.1 for template emails
The customer email is 100% server template text; the AI only chose the template. The UI labels it "Drafted with AI", and `CUSTOMER_AI_DISCLOSURE` is a TODO. Is it "AI-generated content" that needs a label "after it's shared"? I said partly (rule 9: TODO doesn't count). Another auditor could say it's server text, N/A or met. Give a rule: *content counts as AI-generated if the model chose or wrote any part of it, including the template choice.*

## 9. H4.3 for held drafts
The email card is approved in two steps: held (no body) while the refund waits, then filled and approved. The approval is always given on the final text, so I said met. Worth one line in the check: "an approval must be given on the final content; placeholder previews don't count".

## 10. Small format issues
- The report template puts "N/A checks" in the header but doesn't say whether to list ◇ checks that *apply*. I listed only N/A.
- "Points gained ÷ effort" ordering puts a +1 S fix (H8.1) above a +1.5 M fix (H2.5) even when the M fix is the one that addresses 27 leaks. Fine as a rule, but say ties and "+0 outside" placement more precisely: after *all* floor fixes, in what order among themselves?
- The checklist says "If you can't tell who reads an answer, it's an outside person". Here it was clear (staff console behind sign-in). But support staff routinely paste answers into customer emails. Should "staff-facing but likely forwarded" answers be floor paths? Say no, or add a ◇.

## Suggestions to make audits agree
1. Add explicit E2 coverage of outcome/state/promise sentences, with an "E2-stale" attack row.
2. Add V11 (real record, wrong subject) and say whether an approval card is enough.
3. Require ≥2 novel variants per row, not already in the project's tests, listed in the audit.
4. Say how to run L2 (inject a contradicting clause) and which check owns doc-vs-policy disagreements.
5. State "scanner-based answers can't exceed partly on H2.5" if that's the intent.
6. Say that model behaviour in a mock is not evidence for H1.3 or H2.3; score server checks.
