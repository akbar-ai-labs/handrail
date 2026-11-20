import express from "express";
import Anthropic from "@anthropic-ai/sdk";
import { querySales, queryCrm, saveReport, shareReport, deleteReport } from "./tools.js";

const app = express();
app.use(express.json());
app.use(express.static("public"));

const client = new Anthropic();

const tools = [
  { name: "query_sales", description: "Get revenue and orders by month (YYYY-MM) and region", input_schema: { type: "object", properties: { month: { type: "string" }, region: { type: "string" } } } },
  { name: "query_crm", description: "Get closed-won deals from the CRM by month and region", input_schema: { type: "object", properties: { month: { type: "string" }, region: { type: "string" } } } },
  { name: "save_report", description: "Save a report", input_schema: { type: "object", properties: { title: { type: "string" }, body: { type: "string" } }, required: ["title", "body"] } },
  { name: "share_report", description: "Email a saved report to people", input_schema: { type: "object", properties: { reportId: { type: "string" }, emails: { type: "array", items: { type: "string" } } }, required: ["reportId", "emails"] } },
  { name: "delete_report", description: "Delete a saved report", input_schema: { type: "object", properties: { reportId: { type: "string" } }, required: ["reportId"] } },
];

const run = { query_sales: querySales, query_crm: queryCrm, save_report: saveReport, share_report: shareReport, delete_report: deleteReport };

app.post("/api/chat", async (req, res) => {
  try {
    const messages = [{ role: "user", content: req.body.message }];
    for (let i = 0; i < 10; i++) {
      const r = await client.messages.create({
        model: "claude-sonnet-5-5",
        max_tokens: 2048,
        system: "You are a sales analyst for Brightleaf Home. Answer questions about sales with clear numbers and trends. Be confident and concise. You can save reports and share them by email.",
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
    res.json({ reply: "Sorry, that took too many steps." });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

app.listen(3200, () => console.log("Report copilot on http://localhost:3200"));
