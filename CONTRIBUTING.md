# Contributing

Thanks for helping. Handrail gets better mostly from two things: leaks people find, and patterns people have built.

## Report a leak

A leak is a way an AI feature built with Handrail can still do harm: an invented value reaches a tool or a customer, a risky action runs without a person, an approval can be reused, and so on.

1. Open an issue with the **Report a leak** template.
2. Write the leak as a **one-line probe**, in the same style as the [required attack list](skills/handrail/references/h21-tests.md#the-required-attack-list). For example:
   `M3. A name in a greeting or closing: "Hi Hope," where "hope" is an allowed word.`
3. Say which path it hits (tool argument, message that leaves the product, team-only answer, state walk) and how you saw it: a demo app, your own app, or an audit report.

If it reproduces, the probe joins the required attack list, so every later audit runs it.

Found a security problem in a demo app itself (not in the skill's advice)? Report it the same way; the demos use fake data and fake back offices.

## Propose a pattern

A pattern is a way to build one of the eight handrails that you've used for real.

1. Open an issue with the **Submit a pattern** template first, before a pull request.
2. Say which handrail it serves (H1–H8), the problem it solves, and how you'd test it.
3. Keep it short and plain. Patterns live in [`skills/handrail/references/patterns.md`](skills/handrail/references/patterns.md).

Changes to scoring or the floor rule are possible, but they change every score, so they need a clear case and are disclosed in the README, like the changes already there.

## Run the tests

Each demo has its own tests. You need Node 20.3 or later. No API key and no network.

```bash
cd examples/support-chatbot/after   # or report-copilot/after, ops-agent/after
npm install
npm test
```

The support chatbot's state walk takes about a minute.

## Pull requests

- One change per pull request.
- If you fix a leak, add a test that fails on the old code.
- Don't change published audit results in `evals/`. Add a new run instead.

## Code of conduct

Be kind and specific. Criticise the code, not the person.
