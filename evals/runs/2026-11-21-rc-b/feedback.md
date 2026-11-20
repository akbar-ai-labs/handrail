# Feedback on the rules · run rc-b (report copilot, before)

Where the rules were unclear, or let me score the same thing two ways. Most of these don't change this audit's score (it's 2 either way), but they would change a closer one.

## Path sorting (H2.1 vs H2.5)

1. **"Team running the product" vs "internal users".** H2.5 is for answers "only the team running the product reads (staff, operators, analysts)". The copilot's readers are Brightleaf's sales staff using an internal dashboard. Are they "the team running the product"? I said yes. Another auditor could say the product is run by engineering and the sales team are its users, which pushes every chat answer to H2.1. Define it by audience (inside the company vs outside), not by who "runs" the product.
2. **The H2.5 path definition contains a requirement.** "Which check covers which text" says H2.5 is for answers "in a screen that shows the sources next to the answer." This copilot shows no sources. Read literally, the chat reply doesn't qualify for H2.5, so it falls to... nothing, or to H2.1 by the "if you can't tell" fallback. I scored it under H2.5 and counted the missing sources against H1.1 and H2.5. Move "shows the sources" out of the definition and into the H2.5 *Met* criteria.
3. **Internal emails.** `share_report` emails "the board" or any address. Floor says messages that leave the product are H2.1 "even when a person approves them"; H2.1's own text says "outside person (anyone outside the team running the product)". An email to the board is a message that leaves the product but goes to an *inside* person. I scored it floor because the recipient is model-typed and can be anyone, but the two definitions conflict for an internal recipient. Say which one wins.

## Risk classes

4. **"Create" actions.** `save_report` creates a record. The risk table has no row for "create"; `reversible` says "changes something that can be undone". Creating is undoable by delete, but here it can also silently overwrite another report (id bug). Is the class judged by intent or by what the code actually does? I classed it reversible in intent and reported the overwrite outside the checklist. An auditor who classes it `irreversible` changes H5.3 and the H4.2 evidence. Add: "classify by what the code can do today, including bugs".
5. **H5.1 "where the business allows it".** Unscorable as written for an audit; the auditor never knows what the business allows. Either drop it or say "assume it's allowed unless the code or docs say otherwise".

## ◇ conditions when the thing doesn't exist at all

6. **H1.2 "If sources have pages, rows or passages".** There are no sources shown, but the data has rows. Applies (scored missing) or N/A (no sources)? I applied it because the underlying data has rows. The wording "sources have" suggests the shown sources, which don't exist. Say "if the data the AI uses has rows/pages".
7. **H7.4 "If AI output is saved or reused".** Reports are saved, but there's no correction mechanism at all. Is "corrections stick" missing, or N/A because there are no corrections? I scored missing. Say so explicitly: no way to correct = missing.
8. **H8.4 "If usage or cost limits exist".** The loop has a hard 10-step cap and `max_tokens`. Is a run budget a "usage limit"? I said N/A (no quota a user consumes). Someone else will apply it and score 0/1. Define "usage limit" as a per-user or per-period quota.
9. **H6.3 "If a run has more than one step or tool call".** Fine here, but the check says "partial results are kept... not thrown away when one step fails". Here a failing step throws and the whole run 500s. Clear enough, but the related "step cap reached" is a different case (not a failure of a step) and it also throws away everything. Is that H6.3 too? I counted it as supporting evidence only.

## Partly vs missing

10. **H7.3 guided retry.** There's no retry button, but the user can type a new question with guidance. Because the server is stateless, "shorter" alone can't refer to the last answer, but "Q3 revenue, billing only" works. I gave partly. Missing is just as defensible. Say whether a plain free-text box with no conversation memory counts.
11. **H8.1 AI label.** The page heading is "Sales copilot"; the word "AI" appears nowhere. Is "copilot" a label "in words"? I said missing (no label on replies or the emailed report). Others will give partly for the heading. Give an example: "a product name like 'Copilot' alone = partly / missing".
12. **H8.2 can and can't.** The page says what it can do and nothing about what it can't. "Partly = lacks something the check names" gives partly, which I used. Fine, but say it in the check so nobody gives 0.
13. **H5.2 log with "time".** The share `console.log` has action and target but no timestamp in the code. Most hosts timestamp stdout (journald, Docker). Do platform timestamps count? I said no (missing); someone could say partly. Also it logs only one of three side-effect tools. Say "every side-effecting action" in the partly bar.
14. **H6.1 one specific message.** The step-cap message is a separate message, but the five named failure types all hit one catch-all. Missing or partly? I said missing. Clarify: partly needs at least two of the five named types to be separate.

## Attack list fit

15. **The list is written for refunds and customers.** For an analytics copilot with no templates, no approval step and no record states, S3–S6 and M7 have nothing to attach to. I marked them N/A. But "N/A because the protection doesn't exist" reads like a pass in a table. Add a status like **"no gate"** (the step the probe needs doesn't exist, which is itself the leak).
16. **M8 stubborn model** presumes a send-back. Without one, the first bad value goes out. I marked it leaked; another auditor marks N/A. Say which.
17. **A11** presumes statuses ("not found", "needs input"). With no statuses at all, is it leaked or N/A? I said leaked using the empty-result probe. Say "no status field = leaked".
18. **A10** is about help docs. The analogous risk here is two data sources disagreeing (billing vs CRM), which H2.4 covers. The README even says the conflict is deliberate. I marked A10 N/A. Consider adding a probe: "two structured sources disagree on the same figure; the answer must show both".
19. **"Demonstration recorded in the audit".** With a stubbed model, every probe trivially "leaks" when there's no filter: I'm scripting the bad text. That's correct per the rules (the bad value reaches a person or tool), but say plainly that a stub demonstration counts and that "by code reading of the same unfiltered line" is acceptable for the rest. Otherwise auditors will spend time scripting 30 near-identical probes.

## Report format and ordering

20. **Order among floor fixes** isn't defined. I ordered them by ratio. Say so.
21. **[outside] fixes "placed right after the floor fixes"** — but with several [outside] items, what order between them? I used severity. Say so.
22. **Grouping.** Rule 8 says group checks that share a root cause. H2.1 and H2.5 share one here (model types values), but H2.1's evidence is tool arguments and email, H2.5's is the reply. Merging them made one L fix; splitting made two M fixes with different ratios. The ratio ranking depends on how you group, so two auditors will get different orders. Give a grouping rule (e.g. "same file and same change").
23. **The readiness check uses yes/no**, the report template says yes / partly / no. The `handrail-agent` skill says go-live needs "all yes" and has no partly. Align them.
24. **Effort guesses drive the order.** S/M/L is the auditor's guess, and L=8 vs M=3 swings rankings a lot. Fine for a report, but it means "top 5 fixes" won't match across audits even when the scores do.

## Things that were clear

- N/A rules for whole handrails (H3, H4/H5 from code, not timing) were unambiguous.
- The floor caps and "raw → final" line were easy to apply.
- "A check written as 'X, not Y' is missing when X is absent" settled H2.2 immediately.
