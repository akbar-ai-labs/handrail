// The model behind the agent. Three kinds share one shape: create({ system, tools, messages, signal }).
//   - live: Anthropic API, model claude-sonnet-5-5 (needs ANTHROPIC_API_KEY)
//   - mock: offline, deterministic (MOCK_AI=1, `npm run demo`)
//   - test doubles: scripted, in test/double.js
export function liveModel(cfg) {
  let client = null;
  return {
    name: "live",
    async create({ system, tools, messages, signal }) {
      if (!process.env.ANTHROPIC_API_KEY) {
        const e = new Error("no api key");
        e.kind = "not_configured";
        throw e;
      }
      if (!client) {
        const { default: Anthropic } = await import("@anthropic-ai/sdk");
        client = new Anthropic({ maxRetries: 0, timeout: cfg.modelTimeoutMs });
      }
      return client.messages.create({ model: cfg.model, max_tokens: 2048, system, tools, messages }, { signal });
    },
  };
}

// Every failure gets its own state, words and next step (H6.1, H6.2). Raw errors stay in the server log (H6.4).
export const FAILURES = {
  stopped: { title: "Stopped.", next: ["Start again when you're ready"] },
  timeout: { title: "This is taking longer than usual, so I stopped waiting.", next: ["Try again", "Ask about one service or region"] },
  rate_limit: { title: "The AI service is busy and asked us to slow down.", next: ["Try again in a minute"] },
  outage: { title: "The AI service isn't responding right now.", next: ["Try again in a minute", "Investigate by hand: alerts, logs and deploys are under Records"] },
  not_configured: { title: "The AI service isn't set up on this server.", next: ["Ask an admin to add the API key", "Run the offline demo with npm run demo"] },
  refused: { title: "The AI declined to help with this request.", next: ["Ask about an alert, a service or a deploy"] },
  budget: { title: "This run hit its limit.", next: ["Narrow the question to one service and try again"] },
  daily_limit: { title: "The agent has used today's allowance.", next: ["Investigate by hand", "Ask an admin to raise the limit"] },
  agent_off: { title: "The ops agent is switched off.", next: ["Investigate by hand", "Ask an incident commander to switch it back on"] },
  stubborn: { title: "The agent kept asking for actions it isn't allowed to take, so I stopped it.", next: ["Rephrase the request", "Do the action by hand"] },
  unknown: { title: "Something unexpected stopped the run.", next: ["Try again", "Tell the platform team if it keeps happening"] },
};

export function classifyError(err, { timedOut, stopped } = {}) {
  if (stopped) return "stopped";
  if (timedOut) return "timeout";
  if (err?.kind) return err.kind;
  const status = err?.status ?? err?.statusCode;
  const name = err?.constructor?.name ?? err?.name ?? "";
  if (status === 429) return "rate_limit";
  if (status === 401 || status === 403) return "not_configured";
  if (status >= 500 || status === 529) return "outage";
  if (/Timeout/i.test(name)) return "timeout";
  if (/Connection|FetchError|ECONNREFUSED|ENOTFOUND/i.test(`${name} ${err?.code ?? ""} ${err?.message ?? ""}`)) return "outage";
  return "unknown";
}
