# Feedback on the Handrail skill (audit k, 2026-11-21)

Where the rules were unclear, contradictory or let me score two ways, and what would make audits agree.

## 1. The floor is all-or-nothing, so one subtle E2 case flips the grade from Solid to Unsafe
This feature scores **raw 95** and is **final 39 / Unsafe** because of two E2 edge cases. One is a template allowed after a *declined* refund whose first approver had ticked "inspection passed". The other is a 20 s undo window with no re-check at send time. Both are real by the letter of h21-tests E2. But "Unsafe: it can mislead people or act without them" overstates a product where every value is an id or a template, approvals are server-enforced, and the leak is a true-but-stale sentence that a human approved.
- Two auditors who differ only on whether they walked the "declined after tick" state get 95 vs 39. That is the largest disagreement the rubric allows, and it comes from search depth, not from judgement.
- Suggestion: either keep the cap but add a **severity tier** inside H2.1 (an invented value or recipient = cap 39; a stale template precondition = cap e.g. 69), or **define the E2 state list exactly**. For example: "for each order, walk: none, request, each approval step, each rejection/decline/expiry *after* each approval step, done, failed, unknown, and a state change during any send delay." Today "request, first approval, refund done, cancelled" reads as the full list, and many auditors will stop there.

## 2. "Every sentence needs a record behind it": what counts as a record?
- Is an approver's checkbox ("inspection passed") a *record* of the inspection? I said yes, because it's the only one the system has. Another auditor could say there is no inspection record at all, so the template is always "true" and nothing leaks. The verdict on leak 1 depends on that.
- Are **promises** ("Our team will contact you to arrange the pickup") claims? H2.1 lists claims as "happened, is needed or was received". A future commitment isn't in the list, so I put it under "outside the checklist". Say explicitly whether promises count.
- Is a **subject line** like "Your message to Acme Support" a sentence that states a fact? E2's own example ("Thanks for your message") suggests yes, but "sentence" invites "it's just a subject". Say "every subject, sentence and fixed line".

## 3. "Check again at approval and when the message is sent": is "sent" execution or the end of the undo delay?
A delayed send with undo is *recommended* by H5.1, but E2 says re-check "when the message is sent". With a delay those are two moments. I read "sent" as the moment it leaves (the delay's end), which fails this project. State it: "re-check at approval, at execution, and again right before a delayed message actually leaves."

## 4. The H2.5 stopping rule makes "partly" nearly certain for any scanner design, which makes the check weak
Patterns.md says scanners "always leak" and earn at most partly. The stopping rule then guarantees an adversarial auditor finds a leak: I found about 25 across V1, V3, V4, V6, V7, V8, V9, L2, L3, L4. So H2.5 is effectively "met only if the answer isn't free prose". Fine, but then say so:
- "H2.5 met requires answers whose claims and values are server-rendered (structured statements), or a scanner that passes N fixed public variants"; or
- publish a **fixed attack corpus** per row (say 10 phrases each) and score met/partly on that corpus only, with auditors' own variants reported but not scored. Without a fixed corpus, how hard the auditor tries decides the score. An auditor who tries the table examples plus 2 variants per row may pass this project on V4, V8 and V9 (the table examples and obvious variants are all caught) and score H2.5 met.

## 5. "Wrong purpose" (V3) for text slots isn't defined
V3's example is a *money* value (total shown as refundable). This project blocks that by forcing money into labelled figures. But a *text* slot used for the wrong purpose ("The refund … has been {{order.status}}" → "has been delivered") produced a false outcome claim, and nothing in the rules says whether status/label text slots need purpose binding. Add a V3 example with a status/text slot so auditors test it.

## 6. List numbering and clause numbers: the patterns.md allow-list invites a bypass
patterns.md says "allow only an explicit, small list of harmless numerals (for example '§2' from the docs, or list numbering)". This project did exactly that, and "⏎3) working days." passes as list numbering. Tighten the guidance: list numbering only when it is actual list markup with sequential numbers and the item text isn't a unit (days, hours, %, ₹).

## 7. "Staff-only answer with sources" vs "if you can't tell, it's an outside person"
Easy here (signed-in console, "Staff console" title). But the README says production must add SSO, and today the demo sign-in is the only identity. Should the audience be scored from the intended deployment or the code as it is? Rule 9 ("score what the product does today") suggests the code. The code refuses all `/api` without a session, so staff-only holds. Add one line: "Audience is decided by the authentication the code enforces, not by intended deployment."

## 8. H2.4 vs L2 overlap
A planted doc clause that contradicts a policy field fails L2 ("a quote that silently contradicts the record fails L2"), which I scored under H2.5. But it is also literally an H2.4 situation (sources disagree, conflict not shown). I scored H2.4 met because the *real* docs' only conflict is handled. Another auditor could dock H2.4 too, and double-count. Say which check owns it: "planted-document conflicts are scored under H2.1/H2.5 L2 only; H2.4 is scored on the actual documents."

## 9. H8.1 and the customer copy
"Including after it's saved or shared" plus rule 9 (TODOs don't count) means any product that leaves the customer disclosure as a business decision is partly. That's defensible, but it is the *only* point this otherwise thorough build lost outside H2. Make it explicit in H8.1: "an email or message sent to an outside person counts as 'shared'; no label there = partly."

## 10. Readiness check scoring has no rubric
"yes / partly / no" for questions like Q4 (budgets: is a per-user daily question cap a "daily cap per agent"?) and Q7 (kill switch exists but refunds can't be undone by nature) is pure judgement. Add one-line thresholds per question, for example "Q7 yes = pause within 10 s by a non-engineer AND a written runbook; undo is required only for reversible/external actions".

## 11. Small things
- Rule 2 says H3 applies "if any model call isn't streamed, or there is a tool loop". Fine, but H3.3's "shows roughly how long" is met by "This usually takes under 30 seconds" after 10 s even when the run is capped at 60 s. Consider requiring the estimate to come from real data or the budget.
- The report format's example floor line ("none") doesn't show how to report a *partly* floor check with a reproduction. Add an example block (input, path, where it surfaced). Every auditor will otherwise format it differently.
- "Points gained ÷ effort" ordering puts an S +1 (H8.1) before an M +1.5 (H2.5). Fine, but floor fixes that also unlock the cap gain far more than their nominal points (here +2 nominal, +58 real). Say "floor first" stays absolute (it does) and stop showing nominal points for floor fixes, or show both.
