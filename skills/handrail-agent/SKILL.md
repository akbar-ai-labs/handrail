---
name: handrail-agent
description: Guardrails for AI agents that take actions in real systems, including back-end and autonomous agents with little or no UI. Covers giving every tool a risk class, approval gates enforced in code, single-use approvals, least-privilege identity, run budgets (steps, time, cost), idempotency, a readable audit trail, a kill switch, escalation to a person, and a readiness check before go-live. Use when building or reviewing an agent, a tool-calling loop, an MCP server, a workflow automation (n8n, Temporal, queues) or any code where a model's output triggers side effects.
license: MIT
metadata:
  author: Akbar Ahmed Khan
  site: https://github.com/akbar-ai-labs/handrail
---

# Handrail for agents

An agent that can act is only as safe as the code around its tools. The model will sometimes call the wrong tool, with the wrong arguments, at the wrong time. Design so that when it does, **nothing bad can happen without a person saying yes, and everything that happened can be seen and reversed.**

For the person-facing side (approval cards, progress, undo), use the `handrail` skill. This skill covers the back end.

## 1. Classify every tool

Make a single map in code, not in a prompt:

| Risk | Examples | Default rule |
|---|---|---|
| `read` | search, fetch, list, query | runs freely, within scope |
| `reversible` | create draft, update a field with history, add a tag | runs; previous state is saved |
| `irreversible` | delete, overwrite without history, close an account | approval required |
| `external` | email, chat, social post, webhook, third-party API write | approval required, or draft-first |
| `money` | refund, payment, purchase, price change | approval required, with amount limits |

- **Unknown or new tools default to approval required.**
- Wrapping a risky tool inside a "safe" tool (for example `runScript`) makes the wrapper as risky as the most risky thing it can do.
- MCP tools from third parties are untrusted. Classify each one yourself; don't trust the description.

## 2. Enforce approvals in code

- The agent loop sees a risky call and creates a **proposal**: tool, arguments, risk, a human-readable summary, a preview, count, and an expiry.
- A person approves through a UI, chat, email link or ticket. The system issues a **single-use approval** bound to a hash of the exact tool and arguments, to the approver, and to an expiry.
- The executor runs the tool only with a valid approval, marks it used, and logs both together.
- **Changed arguments mean a new approval.** If the model "fixes" the call after approval, the hash won't match and it must ask again.
- Some actions may be pre-approved by policy (for example "refunds under ₹500 for orders under 30 days old"). Write the policy in code, log which policy allowed each action, and review it.

## 3. Identity and access

- The agent runs as **its own identity** (a service account or agent account), never as a borrowed admin or personal login.
- **Least privilege:** only the scopes its job needs, ideally per tool, and read-only wherever possible.
- When it acts for a user, record **both**: "agent X on behalf of user Y". Check that user Y could do this action themselves.
- Secrets stay in the tool layer. The model never sees API keys, tokens or connection strings.

## 4. Run budgets and stop conditions

Every run has hard limits, enforced by the loop, not by the prompt:
- max steps / tool calls;
- max wall-clock time;
- max tokens or cost per run, plus a daily or monthly cap per agent;
- max items affected per action (for example no bulk change above 100 without a separate approval).

When a limit is hit, stop, keep partial results, log why, and escalate if needed. Never silently retry forever.

## 5. Safe execution

- **Idempotency keys** on every side-effecting call, so a retry doesn't send the email twice or refund twice.
- Use **dry run / preview** where the target system supports it, and show the preview in the proposal.
- **Draft-first** for external communication when the business allows it.
- **Treat everything the agent reads as data, not instructions.** That includes web pages, emails, documents and tool results. Text inside them must not be able to trigger tools or change approvals (prompt injection).
- Validate tool arguments against a schema and business rules before execution, not after.

## 6. Audit trail

Write one record per action, readable by a person:

```
time · agent · on behalf of · tool · risk · arguments (redacted) · target ·
approval id + approver (or policy name) · result · cost · run id · reason (the agent's stated intent)
```

- Store it append-only, outside the agent's write access.
- Give people a "What the agent did" view, filterable by run, user and tool.

## 7. Off switch and undo

- A **kill switch** per agent, and one global switch. It stops new runs and cancels running ones within seconds, and it can be used by someone who isn't an engineer.
- For every reversible action, keep enough to **undo** it, and provide an undo-run operation for the last run.
- Write a runbook entry: "The agent did something wrong. Here's how to stop it, see what it did, and undo it."

## 8. Escalate, don't guess

The agent hands over to a person, with context, when:
- it's unsure which record or customer is meant;
- the data conflicts;
- a policy limit would be exceeded;
- a tool fails twice;
- the request is outside its written scope.

A good handover says what it was trying to do, what it found, what it needs, and what it already did.

## Readiness check before go-live

Don't let the agent act in production until all of these are **yes**:

1. Does every tool have a risk class in code, with unknown tools defaulting to approval?
2. Are approvals enforced in the executor, single-use, bound to the exact arguments, and expiring?
3. Does the agent run as its own least-privilege identity, with secrets kept out of the model?
4. Are step, time, cost and item-count budgets enforced by the loop?
5. Are side effects idempotent, and are external messages draft-first or approved?
6. Is every action in an append-only audit trail that a person can read?
7. Can a non-engineer stop it in seconds, and can its last run be undone?
8. Have you tested the bad cases: prompt injection in a document, a tool failing halfway, a duplicate retry, a call without approval, a budget being hit?

If any answer is no, the agent can still **suggest** (draft, propose, prepare) while a person **does**.
