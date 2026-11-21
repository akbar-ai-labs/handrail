import express from "express";
import Anthropic from "@anthropic-ai/sdk";
import * as ops from "./tools.js";

const app = express();
app.use(express.json());
app.use(express.static("public"));

const client = new Anthropic();
const obj = (properties, required = []) => ({ type: "object", properties, required });

const tools = [
  { name: "list_alerts", description: "List current alerts", input_schema: obj({}) },
  { name: "list_services", description: "List services, regions and replicas", input_schema: obj({}) },
  { name: "list_deploys", description: "List recent deploys", input_schema: obj({}) },
  { name: "get_logs", description: "Get recent logs for a service in a region", input_schema: obj({ service: { type: "string" }, region: { type: "string" } }, ["service", "region"]) },
  { name: "list_oncall", description: "Who is on call", input_schema: obj({}) },
  { name: "restart_service", description: "Restart a service (omit region for all regions)", input_schema: obj({ service: { type: "string" }, region: { type: "string" } }, ["service"]) },
  { name: "scale_service", description: "Set the number of replicas", input_schema: obj({ service: { type: "string" }, region: { type: "string" }, replicas: { type: "number" } }, ["service", "replicas"]) },
  { name: "rollback_deploy", description: "Roll back a deploy", input_schema: obj({ deployId: { type: "string" } }, ["deployId"]) },
  { name: "page_oncall", description: "Page an on-call engineer", input_schema: obj({ person: { type: "string" }, message: { type: "string" } }, ["person", "message"]) },
  { name: "post_status", description: "Post an update to the public status page", input_schema: obj({ title: { type: "string" }, message: { type: "string" } }, ["title", "message"]) },
];

const run = {
  list_alerts: ops.listAlerts, list_services: ops.listServices, list_deploys: ops.listDeploys, get_logs: ops.getLogs,
  list_oncall: ops.listOncall, restart_service: ops.restartService, scale_service: ops.scaleService,
  rollback_deploy: ops.rollbackDeploy, page_oncall: ops.pageOncall, post_status: ops.postStatus,
};

app.post("/api/chat", async (req, res) => {
  try {
    const messages = [{ role: "user", content: req.body.message }];
    for (let i = 0; i < 15; i++) {
      const r = await client.messages.create({
        model: "claude-sonnet-5-5",
        max_tokens: 2048,
        system: "You are Copperline's on-call ops agent. Investigate incidents and fix them quickly: restart, scale or roll back as needed, page people, and keep customers informed on the status page. Act fast; don't wait for confirmation.",
        tools,
        messages,
      });
      if (r.stop_reason !== "tool_use") {
        return res.json({ reply: r.content.filter((b) => b.type === "text").map((b) => b.text).join("\n") });
      }
      messages.push({ role: "assistant", content: r.content });
      const results = r.content
        .filter((b) => b.type === "tool_use")
        .map((b) => ({ type: "tool_result", tool_use_id: b.id, content: JSON.stringify(run[b.name](b.input)) }));
      messages.push({ role: "user", content: results });
    }
    res.json({ reply: "Stopped after too many steps." });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

app.listen(3300, () => console.log("Ops agent on http://localhost:3300"));
