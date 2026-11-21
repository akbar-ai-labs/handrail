---
name: handrail
description: Makes AI features people can trust. Use it whenever you build, add or change anything that calls an AI model and whose result reaches a person, such as a chatbot, copilot, assistant, AI search, summariser or agent that takes actions ("build an AI chatbot", "add an AI assistant to our app"), even when another skill covers the AI SDK itself. Handrail makes the feature show its sources, say when it's unsure, show its steps instead of a spinner, ask before risky actions (enforced on the server), offer undo and history, fail with a helpful next step, let people correct it, and say clearly what it is. It also audits an existing AI feature and scores it out of 100 with a prioritised fix list, or applies those fixes. Use whenever code calls an LLM or AI API (Anthropic, OpenAI, Gemini, Vercel AI SDK, LangChain, LlamaIndex, local models) and the result reaches a user, or when the user says handrail, "audit my AI feature", "make this AI trustworthy", "add citations", "human in the loop", "approval step" or "AI UX".
license: MIT
metadata:
  author: Akbar Ahmed Khan
  site: https://github.com/akbar-ai-labs/handrail
---

# Handrail

AI features fail people in the same few ways:
- they sound sure when they're guessing;
- they don't say where an answer came from;
- they spin for 40 seconds;
- they act without asking;
- they can't be undone;
- they break with "Something went wrong".

Handrail is the set of rails that stops those failures. It doesn't change how the product looks. It changes how the AI **behaves** in front of people.

There are eight handrails:

| | Handrail | One line |
|---|---|---|
| H1 | Show the source | Every answer says what it's based on, and the source opens |
| H2 | Say when it's unsure | Missing data is named; nothing is invented to fill the gap |
| H3 | Show the steps | Named progress instead of "Thinking…", and Stop really stops |
| H4 | Ask before acting | Risky actions need approval, enforced on the server |
| H5 | Make it undoable | Undo, drafts, and a history of what the AI did |
| H6 | Fail helpfully | Each failure has its own message and a next step |
| H7 | Let people correct it | Edit before use, feedback with a reason, corrections stick |
| H8 | Be clear what it is | AI is labelled; scope, data use and limits are stated |

Detailed guidance:
- `references/checklist.md`: the checks, the points and the 0–100 score
- `references/patterns.md`: how to build each handrail (data shapes, UI states, how to test)
- `references/h21-tests.md`: the attack tests for "no invented values" (H2.1 for tools and outside people, H2.5 for team-only answers)
- the `handrail-copy` skill: wording for these moments
- the `handrail-agent` skill: back-end agents with no UI of their own

## Modes

- **Build** (default): you're building or changing an AI feature. Apply the handrails as you go.
- **Audit** (`/handrail audit [path or URL]`): report only. Score the feature and list fixes. Change nothing.
- **Fix** (`/handrail fix [path]`): run an audit, show the plan, then make the fixes in priority order.

If the user names no mode, use **Build** when you're writing AI feature code and **Audit** when they ask for a review.

---

## Build mode

### 1. Map the feature before writing code
Read the code and answer these briefly, in your own notes:
- **Input:** what the user gives it, and what data it pulls (documents, DB, search, tools).
- **Output:** what the person sees or receives.
- **Actions:** which tools or functions can cause side effects. Give each a risk class (`read`, `reversible`, `irreversible`, `external`, `money`).
- **Time:** how long a typical run takes. Anything over about 2 seconds needs H3.
- **Failure:** what can go wrong (timeouts, rate limits, empty retrieval, refusals, a tool failing halfway).

From this, decide which handrails apply, using the "Applies when" lines in `references/checklist.md`. H6, H7 and H8 always apply.

### 2. Start at the data, not the UI
Trust features need data the UI can show. In this order:
1. Make the AI step return the **answer envelope** (`references/patterns.md`): status, answer, sources, confidence, missing, conflicts.
2. Add server-side validation: drop sources the model wasn't given, and remove numbers built from missing inputs.
3. **Slot, don't scrub:** values the user or a tool will rely on (amounts, dates, IDs, recipients, names) come from server-owned facts that the model refers to by id. Tool arguments are ids, not values. Messages that leave the product (emails, chats) and answers shown straight to customers use **server templates** for every sentence that states a fact; that's the floor (H2.1). Answers only your own team reads use slots, scanning and visible sources (H2.5). See `references/patterns.md` and the attack tests in `references/h21-tests.md`.
4. If there are risky tools, add the **risk map** and the **propose → approve → execute** flow with **server-side enforcement**. Never rely on the UI alone.
5. Stream **named progress steps** and support **cancel** if runs are slow.
6. Map every failure type to its own state.

### 3. Then build the UI, in the project's own style
- Reuse the project's existing components, tokens and patterns. Don't add a UI library. Don't restyle unrelated parts.
- Add the states: answered, partial, not found, needs input, refused, error types, approval, done with undo.
- Write the words with the `handrail-copy` skill: plain, specific, always with a next step.

### 4. Check your own work
- Run through `references/checklist.md` and score the feature as an audit would.
- Test the failure cases, not just the happy path:
  - a question the data can't answer;
  - a missing input;
  - a forced timeout;
  - calling a risky tool's endpoint with no approval;
  - pressing Stop mid-run.
- Fix anything under **Good (70)**, and every ⛔ floor item, before you call it done.

### 5. Tell the user what you added
End with a short summary:
- the handrails added;
- the score before and after (if there was a "before");
- anything you couldn't do and why. For example: "I don't know where your data is processed, so I left the data-use line as a TODO for you."

## Audit mode

1. **Find the feature.** Look for model calls and for the routes and components that show their output. One feature is one place where people use the AI, including the tools it calls from there. If there are several features, list them and audit each separately.
2. **Map it** (Build step 1).
3. **Score it.** Follow the scoring rules in `references/checklist.md` exactly: N/A handrails and N/A checks, met/partly/missing, halves, floor cap. Every check needs evidence. Prefer the `file:line` that shows the gap.
4. **Look past the checklist.** Note serious risks Handrail doesn't score: data anyone can reach without an identity check, actions that break the business's own written rules, secrets exposed to the model, prompt injection paths. If the AI can call tools with side effects, also run the readiness check from the `handrail-agent` skill and list every "no" here.
5. **Live testing is optional and safe.** Only test a running app or URL the user gave you. Don't start the app yourself unless asked. **Never trigger actions with side effects while testing** (no real emails, payments or deletes). Safe probes: ask a question the data can't answer; remove an input; press Stop; ask for something out of scope.
6. **Write the report** in the format at the end of `references/checklist.md`: score, floor, outside the checklist, top fixes grouped by root cause with effort, per-handrail detail, arithmetic.
7. **Change no code** in audit mode.

## Fix mode

1. Run an audit and show the top fixes.
2. Unless the user has said "just do it", confirm the plan. Then fix in order: floor items first, then the highest-value checks.
3. Keep the existing look and wiring. Change behaviour and states, not visual style.
4. Re-score at the end and show before → after with the evidence for each fixed check. Label it **self-score**: your own re-score tends to be generous. If you can, ask for a fresh, independent audit (a new agent or session running Audit mode on the code) and report that as the real score.

---

## Rules that always apply

- **Never invent.** Don't make up sources, numbers, quotes, data-handling claims or limits. If you don't know a fact about the project (where data is processed, retention, provider terms), leave a clearly marked TODO and tell the user.
- **The server enforces; the UI explains.** Every approval, limit or permission shown in the UI must also be checked on the server.
- **Words over numbers for confidence.** Don't show percentages unless the system is calibrated and the user asked for them.
- **"I don't know" is a feature.** Style it as an answer, not an error.
- **Smallest change that works.** Handrail adds behaviour; it doesn't rewrite the feature or redesign the screen.
- **Respect the user's choice.** If the user deliberately wants something different (for example, no approval for a low-risk internal tool), do it, and note the trade-off once.
