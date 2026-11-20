// Entry point. `npm run demo` = offline mock model on port 3207. `npm start` = live model (needs ANTHROPIC_API_KEY).
import { createApp } from "./src/app.js";
import { createMockModel } from "./src/models/mock.js";
import { createAnthropicModel, LIVE_MODEL } from "./src/models/anthropic.js";

// Demo sign-in has no passwords. It must never run in production.
export function assertSafeToStart(env = process.env) {
  if (env.NODE_ENV === "production") {
    throw new Error("Refusing to start: this app uses demo sign-in (no passwords), which must not run in production. Add real sign-in first.");
  }
}

try {
  assertSafeToStart();
} catch (e) {
  console.error(e.message);
  process.exit(1);
}

const mock = process.argv.includes("--mock") || process.env.MOCK_AI === "1";
const model = mock ? createMockModel({ delayMs: Number(process.env.MOCK_DELAY_MS ?? 600) }) : createAnthropicModel();
const { app } = createApp({ mock, model });
const port = Number(process.env.PORT ?? 3207);
app.listen(port, () => {
  console.log(`Brightleaf sales copilot on http://localhost:${port} (${mock ? "demo mode: offline mock model, nothing leaves this computer" : `live mode: ${LIVE_MODEL}`})`);
  if (!mock && !process.env.ANTHROPIC_API_KEY) console.log("No ANTHROPIC_API_KEY set: questions will show 'The AI service isn't set up' unless the SDK finds other credentials. Use `npm run demo` to try it offline.");
  console.log("Fake back office: emails go to a fake outbox (see /team.html). Nothing is really sent.");
});
