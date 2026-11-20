// Cross-platform launcher for the offline demo: `npm run demo`.
// Uses the deterministic mock model, so no API key is needed and nothing leaves this computer.
process.env.MOCK_AI = "1";
process.env.PORT ??= "3107";
process.env.DEMO_TODAY ??= "2026-11-20"; // keeps the demo orders inside the 30-day return window
await import("./server.js");
