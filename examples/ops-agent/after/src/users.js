// Demo people. The demo sign-in refuses to start in production (see server.js).
export const USERS = {
  priya: { id: "priya", name: "Priya Shah", role: "commander" },
  dev: { id: "dev", name: "Dev Kumar", role: "responder" },
  sam: { id: "sam", name: "Sam Lee", role: "viewer" },
};

// Who may approve what. The agent itself is never in this table: it can only propose.
// Owner decision (README): whether rollbacks and public posts need a second approver.
export const ROLE_CAN_APPROVE = {
  viewer: [],
  responder: ["restart_service", "scale_service", "page_oncall"],
  commander: ["restart_service", "scale_service", "page_oncall", "rollback_deploy", "post_status"],
};

export const canApprove = (user, tool) => !!user && (ROLE_CAN_APPROVE[user.role] ?? []).includes(tool);

// The agent runs as its own identity; every action records "agent on behalf of person".
export const AGENT_ID = "svc-ops-agent";
export const AGENT_LABEL = "Ops agent (AI)";
