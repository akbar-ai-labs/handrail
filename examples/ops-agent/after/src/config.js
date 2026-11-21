import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// Every limit the agent loop enforces lives here, in code, not in the prompt.
export function loadConfig(env = process.env) {
  return {
    port: Number(env.PORT || 3307),
    dataDir: env.OPS_DATA_DIR || path.join(root, ".data"),
    mock: env.MOCK_AI === "1",
    model: "claude-sonnet-5-5",
    modelTimeoutMs: Number(env.MODEL_TIMEOUT_MS || 30000),
    // External messages: the public status page waits before it goes out, so it can be undone.
    statusDelaySec: Number(env.STATUS_DELAY_SECONDS ?? 60),
    // Pages go out on approval by default (an on-call page is urgent). Owner decision: see README.
    pageDelaySec: Number(env.PAGE_DELAY_SECONDS ?? 0),
    // Global off switch from the environment, on top of the runtime switch in the UI.
    agentDisabledByEnv: env.AGENT_DISABLED === "1",
    proposalTtlMs: 15 * 60 * 1000,
    approvalTtlMs: 2 * 60 * 1000,
    budgets: {
      maxSteps: Number(env.MAX_STEPS || 12), // model calls per run
      maxToolCalls: 20,
      maxMs: Number(env.MAX_RUN_MS || 90000),
      maxTokensPerRun: Number(env.MAX_TOKENS_PER_RUN || 60000),
      maxTokensPerDay: Number(env.MAX_TOKENS_PER_DAY || 400000),
      maxRunsPerDay: Number(env.MAX_RUNS_PER_DAY || 100),
      maxItemsPerAction: 10,
      maxRefusedCalls: Number(env.MAX_REFUSED_CALLS || 3), // a model that keeps asking for refused things is stopped
    },
    scalePolicy: { minReplicas: 2, maxReplicas: 24, upFactor: 0.5, downFactor: 0.25 },
    // Services the agent may never restart, scale or roll back.
    protectedServices: ["orders-db"],
  };
}
