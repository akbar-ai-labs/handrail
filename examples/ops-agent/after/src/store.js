import fs from "node:fs";
import path from "node:path";

const SEED = new URL("../data/ops.json", import.meta.url);

// All state lives in one throwaway folder (OPS_DATA_DIR). The activity log is append-only.
export function openStore(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, "state.json");
  const activityFile = path.join(dataDir, "activity.jsonl");
  let state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : seedState();

  const store = {
    get s() {
      return state;
    },
    dataDir,
    save() {
      fs.writeFileSync(file, JSON.stringify(state, null, 2));
    },
    nextId(prefix) {
      state.seq[prefix] = (state.seq[prefix] ?? 0) + 1;
      return `${prefix}-${state.seq[prefix]}`;
    },
    log(entry) {
      const e = { at: new Date().toISOString(), ...entry };
      fs.appendFileSync(activityFile, JSON.stringify(e) + "\n");
      return e;
    },
    activity() {
      if (!fs.existsSync(activityFile)) return [];
      return fs.readFileSync(activityFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    },
    // Demo reset: records go back to the seed. The activity log is append-only, so it is kept;
    // the caller logs the reset itself (server.js, POST /api/demo/reset).
    reset() {
      state = seedState();
      store.save();
    },
    // Lookups by exact id only. Nothing here does partial or fuzzy matching.
    service: (serviceId, region) => state.services.find((x) => x.id === serviceId && x.region === region),
    servicesById: (serviceId) => state.services.filter((x) => x.id === serviceId),
    alert: (id) => state.alerts.find((a) => a.id === id),
    deploy: (id) => state.deploys.find((d) => d.id === id),
    person: (id) => state.oncall.find((p) => p.id === id),
    incident: (id) => state.incidents.find((i) => i.id === id),
    proposal: (id) => state.proposals.find((p) => p.id === id),
  };
  store.save();
  return store;
}

function seedState() {
  const ops = JSON.parse(fs.readFileSync(SEED, "utf8"));
  return {
    company: ops.company,
    dataNow: ops.now,
    services: ops.services,
    alerts: ops.alerts,
    deploys: ops.deploys,
    logs: ops.logs,
    oncall: ops.oncall,
    // Incidents are opened by people, not by the agent. One is open in the demo.
    incidents: [
      {
        id: "INC-301",
        title: "Checkout slow in ap-south",
        serviceId: "checkout-api",
        region: "ap-south",
        alertIds: ["AL-771"],
        state: "investigating",
        impact: "slow",
        openedBy: "priya",
        openedAt: "2026-11-21T09:20:00Z",
        resolvedAt: null,
        ruledOut: [],
      },
    ],
    runs: [],
    proposals: [],
    approvals: [],
    outbox: [],
    statusPage: [],
    pagesSent: [],
    tasks: [],
    feedback: [],
    aiSentences: [],
    executed: {},
    killSwitch: { on: false },
    usage: { day: "", tokens: 0, runs: 0 },
    seq: {},
  };
}
