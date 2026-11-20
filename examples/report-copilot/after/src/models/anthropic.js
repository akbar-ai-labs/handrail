// Live model: Claude via the official Anthropic SDK. Not exercised by `npm test` (no network there).
// Every SDK error is mapped to one failure kind; the raw error stays in the server log (H6.4).
import { AiError } from "../runner.js";

export const LIVE_MODEL = "claude-sonnet-5-5";

export function createAnthropicModel({ model = LIVE_MODEL, fallbacks = process.env.AI_FALLBACKS !== "0" } = {}) {
  let client = null;
  let Anthropic = null;
  return {
    name: "live",
    async create({ system, messages, tools, signal, timeoutMs }) {
      try {
        if (!client) {
          Anthropic = (await import("@anthropic-ai/sdk")).default;
          client = new Anthropic({ maxRetries: 1 });
        }
        const params = { model, max_tokens: 8000, system, tools, messages, tool_choice: { type: "auto" } };
        // Server-side refusal fallback (beta). Set AI_FALLBACKS=0 to turn it off.
        const response = fallbacks
          ? await client.beta.messages.create({ ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" }, { signal, timeout: timeoutMs })
          : await client.messages.create(params, { signal, timeout: timeoutMs });
        return { stop_reason: response.stop_reason, content: response.content };
      } catch (e) {
        throw mapError(e, Anthropic);
      }
    },
  };
}

function mapError(e, Anthropic) {
  if (e instanceof AiError) return e;
  if (!Anthropic) return new AiError("not_configured", e?.message);
  if (e instanceof Anthropic.APIUserAbortError) return new AiError("aborted");
  if (e instanceof Anthropic.APIConnectionTimeoutError) return new AiError("timeout");
  if (e instanceof Anthropic.RateLimitError) return new AiError("rate_limit");
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) return new AiError("not_configured", e.message);
  if (e instanceof Anthropic.InternalServerError) return new AiError("outage", e.message);
  if (e instanceof Anthropic.APIConnectionError) return new AiError("outage", e.message);
  if (e instanceof Anthropic.APIError) return new AiError(e.status === 529 ? "outage" : "error", e.message);
  // The SDK throws at construction or first call when no credentials are found.
  if (/api[_ ]?key|auth/i.test(String(e?.message))) return new AiError("not_configured", e.message);
  return new AiError("error", e?.message);
}
