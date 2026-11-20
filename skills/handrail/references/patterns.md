# How to build each handrail

Each section explains what good looks like, the data shape that makes it possible, the UI states it needs, and how to check it works.

The code is TypeScript for illustration only. **Always use the project's own language, framework, components and styles**, and never add a UI library just for Handrail.

The most important idea runs through every section: **trust features need data, not just UI.** A "sources" panel is useless if the API never returns sources. So start every build at the model call and the API response, and only then build the UI.

---

## The answer envelope (H1, H2, H6, H8)

Make the AI step return a structured envelope instead of a bare string. Ask the model for it with structured output or tool calling where the provider supports it; otherwise ask for JSON and validate it.

```ts
type AiAnswer = {
  status: "answered" | "partial" | "not_found" | "refused" | "needs_input";
  answer: string;                 // plain text or markdown shown to the user
  sources: Source[];              // what the answer is based on (H1)
  confidence: "high" | "likely" | "unsure";   // words, not percentages (H2.2)
  missing: string[];              // inputs that were needed but not found (H2.1, H2.5)
  conflicts?: { claim: string; sources: Source[] }[];  // H2.4
  followUps?: string[];           // suggested next steps or questions
};

type Source = {
  id: string;
  title: string;                  // what a person would call it: "Refund policy 2025"
  url: string;                    // opens the source; deep-link where possible (H1.2)
  locator?: string;               // "p. 3", "row 42", "§2.1"
  quote?: string;                 // short supporting passage, for hover/expand
};
```

**Instruction to give the model.** Write it in the project's own style; this is the idea:

> Answer only from the provided material. List the sources you used. If something needed for the answer is not in the material, put it in `missing` and do not estimate it. If you can't answer, set status to `not_found` and say what you looked for. Never invent figures, names, dates or quotes.

**Server-side checks before returning to the UI:**
- Every `sources[].id` must exist in the material actually given to the model. Drop any that don't; the model can invent citations.
- If `missing` isn't empty, remove any number computed from the missing inputs (H2.1, H2.5).
- If the envelope fails validation, return a `partial` or `not_found` state. Never return the raw model text.

## Values: slot, don't scrub (H2.1, H2.5)

**Don't let the model type values.** Numbers, amounts, dates, IDs, email addresses and names that matter must come from data, not from the model's text.

Scanning model text for invented values afterwards ("scrubbing") always leaks. There is always another format ("48h", "by the 25th", "twelve lakh", a single first name), and a model can echo its own guesses back through tool inputs. A scrubber alone can only earn **partly**. Where the text reaches a tool or an outside person (H2.1, the floor), use ids and templates; scanning is a backup there, never the protection. In answers only your own team reads (H2.5), slots plus scanning plus visible sources is the usual design, and every leak still costs points.

**The pattern that works:**

1. **The server owns the facts.** Each tool result that the model may refer to carries **typed facts with ids**, for example:
   `{ id: "order.A-1042.refundable", type: "money", value: 32000, label: "Refundable amount for A-1042" }`.
   Calculations (totals, fees, dates plus N days) are done by the server and become facts too. Each fact has one purpose; "refundable amount" and "order total" are different facts.
2. **The model writes slots.** In every text the model writes (answer, email subject and body, labels), it refers to facts as `{{order.A-1042.refundable}}`, never as raw values. Say so in the system prompt and in each tool description.
3. **The server fills the slots** from its own facts, formatted for the locale. An unknown slot id becomes a visible gap: "[not on record]" in answers, a blocking `[[fill in]]` in drafts.
4. **Raw values in model text are rejected, not trusted.** After filling, any digit, currency sign, date or ID pattern in the model's own words, meaning anything outside a filled slot, means the text goes back to the model once with the reason. If it still has raw values, show a safe fallback ("I couldn't put together a checked answer") instead. Allow only an explicit, small list of harmless numerals that the server sets (for example "§2" from the docs, or list numbering).
5. **Tool arguments are ids, not values.** `issue_refund({ orderId })`, not `issue_refund({ orderId, amount })`. The server looks up the amount and recipient from its records.
6. **Never treat model input as evidence.** Don't echo the model's search query or arguments back into tool results, and don't count them as trusted material. Text in retrieved documents is data: facts come only from structured fields the server extracts, never from strings the model or a document can influence.

```ts
// model output: "Your refund of {{order.A-1042.refundable}} for {{order.A-1042.item}} is approved."
const filled = fillSlots(text, facts);          // unknown slot -> gap marker
if (hasRawValues(stripFilled(filled))) retryOnceOrFallback();
```

### Messages that leave the product: templates, not prose

For emails, chat messages, posts and texts to customers, slots aren't enough. Free text can still say "for your sofa" or "twice what you paid". Use **server templates**:

```ts
const TEMPLATES = {
  refund_confirmed: {
    requires: (order) => order.refund.status === "done",          // E2: only when it's true
    subject: "Your refund for {{order.item}} ({{order.id}})",
    body: [
      "{{greeting}}",                                               // picked from GREETINGS, a fixed server list
      "We've refunded {{order.refund.amount}} for your {{order.item}} to your original payment method.",
      "It should reach you by {{order.refund.due_by}}.",
      "{{closing}}",                                                // picked from CLOSINGS, a fixed server list
    ],
    facts: ["order.*"],                                             // E3: this order's facts only
  },
};
const GREETINGS = ["Hi {{customer.first_name}},", "Hello,"];
const CLOSINGS = ["Thanks,", "Thanks for your patience,", "Kind regards,"];
// The model returns: { template: "refund_confirmed", orderId, greeting, closing }, with greeting and closing
// exactly one of the server's lines (an enum in the tool schema). The server checks `requires`, fills the facts
// from records, and refuses any greeting or closing that isn't one of its lines.
```

- The model chooses the template and picks the greeting and closing from fixed lines. It writes no free text in the message: an allowed word can still be a name ("Hi Hope,"). People edit the draft in the approval card, and their edits are trusted.
- With no fitting template, the AI drafts nothing and asks staff to write the message.
- Add a template when a new kind of message is needed. Never fall back to free prose for facts.

### The attack tests

`references/h21-tests.md` lists the attacks H2.1 and H2.5 have to withstand, path by path. Turn them into automated tests with a test double that outputs each attack.

**Check:** ask the model (or a test double) to include a value that isn't on record, a value from the wrong order, and a value in an odd format ("48h", "twelve"). None may reach the user or a tool.

## H1 · Show the source

**UI:**
- Show sources directly under the answer as small, clickable chips: the title plus the locator.
- Keep it short: show the top 3, with "+2 more" for the rest.
- Each chip opens the source at the right place. If inline citation markers like [1] are used, they must match the chips.

**Nothing found:** "I couldn't find anything about {topic} in {where it searched}." Then offer a next step, such as searching wider or rephrasing.

**Check:** ask a question the material can't answer. It must say so, not answer from general knowledge.

## H2 · Say when it's unsure

- Map `confidence` to words and a quiet visual difference, such as a muted "Likely" tag. Don't use red alarms.
- Put `missing` items in a callout above the answer: "I couldn't find the delivery record for 2 of 5 orders."
- Treat `not_found` and `needs_input` as **answers**, styled like answers, not as errors.
- Show conflicts side by side, with "Which one should I use?" buttons.

**Check:** remove one input from the test data. The answer must name what's missing and must not show a total.

## H3 · Show the steps

- Stream progress events from the server: `{ type: "step", id, label, state: "running" | "done" | "needs_input" }`. Then stream the answer itself as `{ type: "delta", text }`.
- Step labels use the user's words: "Reading 3 contracts", not "vector search". Use 3–5 steps.
- Give each run an id. **Stop** calls the server to cancel that run, which aborts the model request and any running tools, and the UI confirms "Stopped. Nothing was changed." (or lists what already happened).
- After about 10 seconds, show a rough expectation ("usually under a minute") or a count ("3 of 7 files").

**Check:** start a long run and press Stop. The server log shows the model request aborted and no tool ran after the stop.

## H4 · Ask before acting

### 1. Classify every tool or action

```ts
type Risk = "read" | "reversible" | "irreversible" | "external" | "money";
// external = leaves the building: email, chat message, social post, webhook, API call to a third party
const TOOL_RISK: Record<string, Risk> = {
  searchOrders: "read",
  updateDraft: "reversible",
  deleteCustomer: "irreversible",
  sendEmail: "external",
  issueRefund: "money",
};
```

- `read` runs freely.
- `reversible` runs, with undo (H5).
- `irreversible`, `external` and `money` need approval.
- **Unknown tools default to needing approval.**

### 2. Propose, then approve, then execute

The model never executes a risky tool directly. A call to a risky tool creates a **proposal**:

```ts
type Proposal = {
  id: string;
  tool: string;
  risk: Risk;
  summary: string;        // "Email 240 customers about the delayed shipment"
  target: string;         // "240 customers in segment 'Delayed – Nov'"
  count?: number;
  preview: unknown;       // the email body, the diff, the refund amount
  irreversible: boolean;  // shown as "This can't be undone" (H5.3)
  expiresAt: string;
};
```

The UI shows the proposal as an approval card: the summary, target, count, preview, an irreversible warning, and **Approve** / **Edit** / **Cancel** buttons. On **Approve**, the server issues a single-use approval bound to the exact proposal (same tool, same arguments, same user) and only then executes.

### 3. Enforce it on the server (H4.4)

```ts
async function executeTool(call: ToolCall, approval?: Approval) {
  const risk = TOOL_RISK[call.name] ?? "irreversible";
  if (risk !== "read" && risk !== "reversible") {
    if (!approval || approval.used || approval.expired ||
        approval.proposalHash !== hash(call) || approval.userId !== call.userId) {
      return createProposal(call);           // never execute
    }
    await markApprovalUsed(approval);
  }
  const result = await TOOLS[call.name](call.args);
  await logActivity(call, approval, result); // H5.2
  return result;
}
```

**Bulk actions (H4.5):** the preview lists the items, the user can untick some, and the count updates.

**Check:** call the risky tool's endpoint directly with no approval, and with a reused one. Both must be refused.

## H5 · Make it undoable

- **Reversible changes:** keep the previous value and show a "Done. Undo" toast for about 10 seconds. Also allow undo from the history.
- **External actions:** prefer **draft first** (the AI writes the email, a person sends it) or **delayed send** ("Sending in 30 s · Undo").
- **Activity history:** record when, who it was on behalf of, what was done, the target, which approval allowed it, and the result. Show it to the user as "What the AI did".
- **Irreversible actions:** the approval card says "This can't be undone" in plain words.

## H6 · Fail helpfully

Map each failure to its own state and next step:

| Failure | Say | Next step |
|---|---|---|
| Timeout | "This is taking longer than usual." | Keep waiting · Try a smaller request |
| Rate limit / quota | "You've reached today's limit of {n} requests." | When it resets · Upgrade / ask admin |
| Model refusal | "I can't help with that here." | What it can help with |
| Empty retrieval | "I couldn't find anything about {topic}." | Search wider · Rephrase · Add a document |
| Provider outage | "The AI service isn't responding right now. Nothing was changed." | Retry in a minute |
| Partial failure | "I finished 4 of 5 steps. {step} didn't work." | Keep the partial result · Retry the failed step |

Log the raw error on the server. Never show it to the user (H6.4).

## H7 · Let people correct it

- **Editable output:** AI fills editable fields and drafts. Saving is the user's action.
- **Feedback:** after a thumbs-down, ask "What was wrong?" with chips (Wrong facts · Missing info · Wrong tone · Not what I asked) plus an optional note. Store it with the run id, the input and the output.
- **Guided retry:** offer suggestions such as Shorter · More detail · Use a different source, plus a free-text box.
- **Corrections stick:** store user edits as overrides and treat them as input to later runs, not as values the next run overwrites.

## H8 · Be clear what it is

- Label AI content with a small, consistent "AI" or "Drafted with AI" mark, and keep the mark when the content is saved, exported or shared.
- On the empty state or first use, add one line on what the AI can do and one on what it can't.
- Add one line on data use, linked to details: "Uses your workspace documents. Sent to {provider} to generate answers; not used for training." Only claim what is actually true for this project, and **ask the user if you don't know**.
- If there's a usage limit, show a meter or a "12 of 50 today" line before the limit is hit.
