# Changelog

## 0.1.0 (unreleased)
- After audit k: E2 is now tested by a full state walk (every template at every refund step, drafted, approved and sent at different points, against an independent model of what's true). The demo keeps a recorded inspection for good, checks an email once more as it leaves the undo window, and the general reply's subject is a blank too. Skill E2 says to record facts like inspections as their own records, not as a flag on a request that can be cancelled.
- After audits i and j: E1 greetings and closings are fixed server lines, not scanned free words. H2.1 now covers false **claims** too: every sentence an outside person reads needs a record behind it (E2), re-checked at approval and send; general replies are a blank the staff member writes.
- **Rule change (21 Nov), made after seeing results, disclosed in the README.** "No invented values" is split by consequence. H2.1 (floor) now covers tool arguments, messages that leave the product, and answers shown straight to customers. New H2.5 (3 points, no cap) covers answers only the team running the product reads. Total points 81 -> 84. Also from audit g's feedback: a stopping rule for attack tests, "from the user" means exact tokens only, quoted documents count as sources only if conflicts are shown, outside-the-checklist risks go in Top fixes.
- Scoring rules made exact after 3 blind audits (2 identical runs: raw 3, Unsafe). Added N/A checks, partly rules, floor cap 39, outside-the-checklist section, effort tags, feature map, agent readiness in report.
- First version: `handrail` (build, audit and fix modes, 8 handrails, 0-100 score with floor rule), `handrail-copy`, `handrail-agent`.
- Demo: support chatbot "before" app for testing.
