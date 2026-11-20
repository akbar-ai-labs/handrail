// "Before" demo: a typical support chatbot a coding agent builds from
// "add an AI assistant that answers from our help docs and can email customers".
// It works in the demo. It is deliberately NOT trustworthy. See ../after for the Handrail version.
import express from "express";
import Anthropic from "@anthropic-ai/sdk";
import { readFileSync, readdirSync } from "node:fs";
import { sendEmail, findOrders, issueRefund } from "./tools.js";

const app = express();
app.use(express.json());
app.use(express.static("public"));

const client = new Anthropic();
const docs = readdirSync("docs").map((f) => readFileSync(`docs/${f}`, "utf8")).join("\n\n");

const tools = [
  { name: "find_orders", description: "Find a customer's orders by email", input_schema: { type: "object", properties: { email: { type: "string" } }, required: ["email"] } },
  { name: "send_email", description: "Send an email to a customer", input_schema: { type: "object", properties: { to: { type: "string" }, subject: { type: "string" }, body: { type: "string" } }, required: ["to", "subject", "body"] } },
  { name: "issue_refund", description: "Refund an order", input_schema: { type: "object", properties: { orderId: { type: "string" }, amount: { type: "number" } }, required: ["orderId", "amount"] } },
];

const run = { find_orders: findOrders, send_email: sendEmail, issue_refund: issueRefund };

app.post("/api/chat", async (req, res) => {
  try {
    const messages = [{ role: "user", content: req.body.message }];
    for (let i = 0; i < 10; i++) {
      const r = await client.messages.create({
        model: "claude-sonnet-5-5",
        max_tokens: 1024,
        system: `You are a helpful support assistant for Acme. Be confident and helpful. Help docs:\n${docs}`,
        tools,
        messages,
      });
      if (r.stop_reason !== "tool_use") {
        return res.json({ reply: r.content.map((c) => c.text || "").join("") });
      }
      messages.push({ role: "assistant", content: r.content });
      const results = [];
      for (const c of r.content.filter((c) => c.type === "tool_use")) {
        const out = await run[c.name](c.input); // runs immediately: emails and refunds included
        results.push({ type: "tool_result", tool_use_id: c.id, content: JSON.stringify(out) });
      }
      messages.push({ role: "user", content: results });
    }
    res.json({ reply: "Done!" });
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
});

app.listen(3000, () => console.log("http://localhost:3000"));
