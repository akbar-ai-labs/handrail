---
name: handrail-copy
description: Wording for the trust moments in AI features. It covers what to say when the AI isn't sure, can't find something, is working, needs approval, did something that can be undone, failed, or hit a limit, and how to label AI content and explain what it does with data. Plain, specific, and always with a next step. Use when writing or reviewing the words in an AI feature (empty states, errors, loading and progress, approval dialogs, disclaimers, AI labels), or alongside the handrail skill.
license: MIT
metadata:
  author: Akbar Ahmed Khan
  site: https://github.com/akbar-ai-labs/handrail
---

# Handrail copy

Every trust moment answers the same three questions in order:

1. **What do you know?** "I found 3 of 5 invoices."
2. **What's missing or different?** "The other 2 aren't in the March folder."
3. **What can the person do next?** "Check another folder · Continue with 3"

Write in the product's existing voice. Use the patterns below as structure, not as fixed text. `{braces}` are slots: fill them with real, specific values. Specific beats generic every time.

## Style rules

- **Plain words.** Write "I couldn't find", not "No results were retrieved". Write "This can't be undone", not "This action is irreversible".
- **Name the thing.** "The delivery record for order 1042", not "some data".
- **Confidence in words.** Use "likely", "not sure", "not enough data". Never "73% confident".
- **No blame.** Don't write "You entered an invalid query". Write "I couldn't match that to a customer. Try their email or account number."
- **One next step minimum,** as a button where possible.
- **Short.** Most of these fit in one or two lines. Put detail behind "Details".
- **First person** ("I") for an assistant that speaks in a conversation. Neutral wording ("Couldn't find…") for features embedded in a page. Pick one and keep it.
- **Never** expose model names, prompts, stack traces or provider error codes to users.

## Not sure / missing data (H2)

- Missing input: "I found **{n} of {total}** {items}. **{missing}** is missing, so I can't give a full answer yet." → *Add {missing}* · *Continue with {n}*
- No calculation without inputs: "I can't calculate **{metric}** because **{input}** is missing."
- Low confidence: "This is **likely**, based on **{evidence}**. Check **{source}** before you rely on it."
- Not sure: "I'm **not sure** about this. Here's what I found and where it came from."
- Conflict: "**{source A}** says {value A}, but **{source B}** says {value B}. Which one should I use?" → *Use {A}* · *Use {B}*
- I don't know: "I don't know. **{what it checked}** doesn't cover {topic}." → *Search {wider place}* · *Ask {team}*

## Sources (H1)

- Label: "Based on" or "Sources", then chips with the source title and place: "Refund policy 2025 · p. 3".
- Nothing found: "I couldn't find anything about **{topic}** in **{where}**." → *Search everywhere* · *Rephrase*
- General knowledge: "This isn't from your documents. It's general information. Check it before you rely on it."

## Progress (H3)

- Name steps in the user's words, in the present continuous: "Reading 3 contracts" → "Finding payment terms" → "Comparing with your policy" → "Writing the summary".
- When done: "Read 3 contracts and 1 policy."
- Slow: "This usually takes about a minute." / "3 of 7 files done."
- Stopped: "Stopped. Nothing was changed." Or, if some actions had already run: "Stopped after {step}. {what already happened}."
- Needs input: "I need one thing from you: {question}."

## Approval (H4)

- Title states the action and its size: "**Send this email to 240 customers?**", "**Refund ₹4,500 to Priya Sharma?**", "**Delete 12 duplicate contacts?**"
- Body: show what will happen, then the preview, then the consequence.
- Irreversible: "**This can't be undone.**" (always its own line)
- Leaves the building: "This will be sent from **{sender}** to **{recipients}**."
- Buttons are verbs that say exactly what happens: **Send to 240** / **Edit** / **Cancel**. Avoid OK/Yes.
- Expired: "This request expired. Nothing was sent." → *Review again*

## Done and undo (H5)

- "Updated **{n} records**." → *Undo* (for about 10 seconds; after that, from History)
- Delayed send: "Sending in 30 seconds." → *Undo*
- Draft-first: "Draft ready. Nothing has been sent yet." → *Review and send*
- History heading: "What the AI did"; each row: "{time} · {action} · {target} · approved by {person}".

## Failure (H6)

| Situation | Message | Buttons |
|---|---|---|
| Timeout | "This is taking longer than usual." | Keep waiting · Try something smaller |
| Limit reached | "You've used today's {n} requests. They reset at {time}." | Ask for more |
| Can't help | "I can't help with that here. I can help with {scope}." | (examples) |
| Nothing found | "I couldn't find anything about {topic}." | Search wider · Rephrase |
| Service down | "The AI service isn't responding. Nothing was changed." | Try again |
| Partly done | "I finished {n} of {total}. {step} didn't work." | Keep what's done · Retry {step} |

## Corrections (H7)

- After a thumbs-down: "What was wrong?" → *Wrong facts* · *Missing information* · *Wrong tone* · *Not what I asked* · (optional note)
- After feedback: "Thanks. This helps us fix it." (no promises you can't keep)
- Guided retry chips: *Shorter* · *More detail* · *Simpler words* · *Use a different source*

## What it is (H8)

- AI label: "Drafted with AI" / "AI summary". Keep it on saved and shared copies.
- Scope line on first use: "I can {top 3 things}. I can't {key limit}."
- Data line (fill only with true facts; ask if unsure): "Uses **{data}**. Sent to **{provider}** to generate answers. {retention / training statement}."
- Limits: "{used} of {limit} {unit} this {period}."
