// Cross-platform launcher for the offline demo: `npm run demo`.
// Uses the deterministic mock model, so no API key is needed and nothing leaves this computer.
// `npm run demo:reset` forgets saved requests, refunds and history so the demo can be run from the start.
import { rmSync } from "node:fs";

if (process.argv.includes("--reset")) {
  for (const f of ["state.json", "activity.jsonl", "feedback.jsonl"]) rmSync(new URL(`./data/${f}`, import.meta.url), { force: true });
  console.log("Demo data cleared (data/state.json, activity.jsonl, feedback.jsonl).");
  process.exit(0);
}
process.env.MOCK_AI = "1";
process.env.PORT ??= "3107";
process.env.DEMO_TODAY ??= "2026-11-20"; // keeps the demo orders inside the 30-day return window
await import("./server.js");
