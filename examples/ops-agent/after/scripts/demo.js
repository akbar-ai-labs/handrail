// `npm run demo`: offline mock model on port 3307, no API key needed.
// Cross-platform way to set env vars before the server starts.
process.env.MOCK_AI = "1";
process.env.PORT = process.env.PORT || "3307";
const { start } = await import("../server.js");
start();
