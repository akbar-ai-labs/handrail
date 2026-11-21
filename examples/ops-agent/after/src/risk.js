// H4.1: every tool the agent can call has a risk class, in code. Unknown tools need approval.
export const TOOL_RISK = {
  list_incidents: "read",
  list_alerts: "read",
  list_services: "read",
  list_deploys: "read",
  get_logs: "read",
  list_oncall: "read",
  report_findings: "read",
  // A restart drops requests in flight; it can't be taken back.
  restart_service: "irreversible",
  // Replica counts are saved first and can be set back (undo in the history).
  scale_service: "reversible",
  // A rollback deploys old code; D-5120's migration dropped a column that a rollback can't restore.
  rollback_deploy: "irreversible",
  // Leaves the product: a page to a person's phone, a post on the public status page.
  page_oncall: "external",
  post_status: "external",
};

export const riskOf = (tool) => TOOL_RISK[tool] ?? "irreversible";

// Policy (owner decision, README): in production ops, every change needs a person's approval,
// including reversible scaling. Only `read` runs without one.
export const needsApproval = (tool) => riskOf(tool) !== "read";

// Plain words for each class, used on approval cards.
export const RISK_WORDS = {
  read: "Looks things up",
  reversible: "Can be undone",
  irreversible: "Can't be undone",
  external: "Leaves Copperline",
  money: "Moves money",
};
