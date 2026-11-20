<!-- DRAFT · private until launch. Hero GIF, gallery and eval results get added in weeks 2–3. -->

# Handrail

**A skill that stops coding agents from shipping AI features people can't trust.**

Your agent builds the chatbot. Handrail makes it show its sources, admit when it's unsure, show its steps, ask before risky actions, and let people undo.

Works with Claude Code, Codex, Cursor and any agent that reads [Agent Skills](https://agentskills.io).

<!-- HERO: same prompt, without vs with Handrail (GIF) -->

## The problem

Ask any coding agent to "add an AI assistant to our app" and you get something that works in the demo and fails people in real use:

- it sounds sure when it's guessing, and invents a number when data is missing;
- there are no sources, so nobody can check it;
- "Thinking…" spins for 40 seconds with no way to stop it;
- the agent emails 240 customers without asking;
- there's no undo and no record of what it did;
- it breaks with "Something went wrong".

## The eight handrails

| | Handrail | What changes |
|---|---|---|
| H1 | **Show the source** | Every answer says what it's based on, and the source opens at the right place |
| H2 | **Say when it's unsure** | Missing data is named. Nothing is invented to fill the gap |
| H3 | **Show the steps** | Named progress instead of a spinner. Stop really stops |
| H4 | **Ask before acting** | Risky actions need approval, enforced on the server, not just in the UI |
| H5 | **Make it undoable** | Undo, drafts, delayed sends, and a history of what the AI did |
| H6 | **Fail helpfully** | Each failure has its own message and a next step |
| H7 | **Let people correct it** | Edit before use, feedback with a reason, corrections that stick |
| H8 | **Be clear what it is** | AI is labelled; scope, data use and limits are stated |

## Three modes

- **Build** (automatic): when your agent writes code that calls an AI model, Handrail applies the rails as it goes, starting at the data (answer envelope, risk classes, server checks), then the UI, in your project's own style.
- **Audit:** `/handrail audit <path or URL>` scores an AI feature **0–100** with evidence for every check, and a fix list ordered by trust gained per hour of work.
- **Fix:** `/handrail fix <path>` applies the audit's fixes and shows the score before → after.

Two companion skills come with it:
- **`handrail-copy`:** wording for the moments that build or break trust.
- **`handrail-agent`:** back-end guardrails for agents that act: risk classes, single-use approvals, budgets, audit trail, kill switch.

## Install

**Claude Code**

```bash
claude plugin marketplace add akbar-ai-labs/handrail
claude plugin install handrail@handrail
```

**Any agent that supports skills:** copy `skills/handrail` (and optionally `skills/handrail-copy`, `skills/handrail-agent`) into your agent's skills folder.

## The score

<!-- Eval table: N prompts, scores without vs with Handrail (real results only) -->

| Score | Grade |
|---|---|
| 90–100 | Solid |
| 70–89 | Good, with gaps |
| 40–69 | Shaky |
| 0–39 | Unsafe |

Floor rule: inventing numbers from missing data, or running risky actions without server-enforced approval, caps the score at 40.

## Research and credit

Handrail builds on years of human-AI interaction research by Google PAIR, Microsoft HAX, Apple and Nielsen Norman Group. See [RESEARCH.md](RESEARCH.md).

## Made by

[Akbar Ahmed Khan](https://www.linkedin.com/in/akbar-ahmed-khan/): engineer and product lead, 12+ years in product and UX. Customer Engineering Head at [NexusAI](https://thenexusai.tech), where AI agents run with people approving the risky steps. Handrail is what I wish every AI feature shipped with.

MIT licence.
