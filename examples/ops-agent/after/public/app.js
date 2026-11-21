// Ops agent UI. Plain JS, no framework. Every value shown comes from the server; all text is escaped.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
let me = null;
let info = null;
let currentRun = null;
let lastMessage = "";
let incidents = [];

// ---------- icons: hand-written inline SVG, 24-unit grid, 1.5 stroke ----------
const ICONS = {
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
  approve: '<path d="M9 11l3 3 9-9"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>',
  send: '<path d="M22 2 15 22l-4-9-9-4Z"/><path d="M22 2 11 13"/>',
  activity: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
  database: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5"/><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
  message: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  power: '<path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.8 0"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  minus: '<path d="M6 12h12"/>',
  alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4M12 17h.01"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="M12 8v4M12 16h.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  phone: '<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2Z"/>',
  restart: '<path d="M3 12a9 9 0 1 0 2.6-6.4L3 8"/><path d="M3 3v5h5"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  layers: '<path d="m12 2 10 5-10 5L2 7Z"/><path d="m2 17 10 5 10-5M2 12l10 5 10-5"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M16 13H8M16 17H8"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="1.5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  bolt: '<path d="M13 2 3 14h9l-1 8 10-12h-9z"/>',
  money: '<path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>',
  out: '<path d="M15 3h6v6M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
};
const icon = (n) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICONS[n] ?? ""}</svg>`;
document.querySelectorAll("[data-icon]").forEach((el) => (el.outerHTML = icon(el.dataset.icon)));

const RISK_TONE = { irreversible: "danger", external: "amber", money: "amber", reversible: "neutral", read: "neutral" };
const RISK_ICON = { irreversible: "alert", external: "out", money: "money", reversible: "undo", read: "search" };
const TOOL_ICON = { restart_service: "restart", scale_service: "layers", rollback_deploy: "undo", page_oncall: "phone", post_status: "globe" };
const STATUS_TONE = { pending: "neutral", executed: "success", partial: "amber", held: "amber", failed: "danger", refused: "danger", scheduled: "amber", sent: "success" };
const pill = (text, tone = "neutral", ic) => `<span class="pill ${tone}">${ic ? icon(ic) : ""}${esc(text)}</span>`;

async function api(url, body) {
  const r = await fetch(url, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({ error: { message: "The server sent something I couldn't read. Try again." } }));
  if (!r.ok) throw Object.assign(new Error(data.error?.message ?? "That didn't work. Try again."), { data, status: r.status });
  return data;
}

// ---------- header: who, scope, data use, usage, kill switch ----------
const compact = (n) => new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n);
const meter = (label, n, max) => {
  const pct = max ? Math.min(100, Math.round((n / max) * 100)) : 0;
  return `<div class="meter"><div class="row spread"><span>${esc(label)}</span><span class="mono">${esc(compact(n))} of ${esc(compact(max))}</span></div><div class="bar ${pct >= 80 ? "high" : ""}" role="meter" aria-label="${esc(label)}" aria-valuemin="0" aria-valuemax="${esc(max)}" aria-valuenow="${esc(n)}"><i style="width:${pct}%"></i></div></div>`;
};
async function loadHeader() {
  const m = await api("/api/me");
  me = m.user;
  $("#person").innerHTML = m.people.map((p) => `<option value="${esc(p.id)}" ${me?.id === p.id ? "selected" : ""}>${esc(p.name)} (${esc(p.role)})</option>`).join("");
  $("#who").innerHTML = me ? `<b>${esc(me.name)}</b><span>Signed in as ${esc(me.role)}</span>` : `<b>Not signed in</b><span>Demo sign-in</span>`;
  $("#avatar").textContent = me ? me.name.split(" ").map((w) => w[0]).join("").slice(0, 2) : "?";
  info = await api("/api/info");
  $("#scope").textContent = info.scope;
  $("#data").textContent = `${info.data} ${info.fake}`;
  $("#usage").innerHTML = `${meter("Investigations today", info.usage.runs, info.usage.maxRuns)}${meter("Tokens today", info.usage.tokens, info.usage.maxTokens)}<div class="faint" style="margin-top:8px">Each run stops after ${esc(info.budgets.maxSteps)} turns or ${Math.round(info.budgets.maxMs / 1000)} s.</div>`;
  const k = info.killSwitch;
  $("#killbanner").classList.toggle("hidden", !k.on);
  $("#killbanner").innerHTML = k.on
    ? `${icon("power")}<span><strong>The ops agent is switched off${k.env ? " (by the server setting AGENT_DISABLED)" : k.by ? ` by ${esc(k.by)} at ${esc(k.at?.slice(11, 16))} UTC` : ""}.</strong> It can't investigate, and nothing it proposed can run.</span> ${me?.role === "commander" && !k.env ? '<button id="unkill" class="sm">Switch it back on</button>' : "An incident commander can switch it back on."}`
    : "";
  $("#kill").classList.toggle("hidden", k.on);
  $("#unkill")?.addEventListener("click", async () => {
    await api("/api/admin/kill", { on: false }).catch((e) => alert(e.message));
    refreshAll();
  });
}

$("#signin").onclick = async () => {
  await api("/api/signin", { userId: $("#person").value });
  refreshAll();
};
$("#kill").onclick = async () => {
  if (!me) return alert("Sign in first.");
  if (!confirm("Switch the ops agent off? Running investigations stop, waiting proposals are withdrawn and scheduled messages are held.")) return;
  const r = await api("/api/admin/kill", { on: true, reason: "switched off from the UI" }).catch((e) => alert(e.message));
  if (r) alert(`Switched off. ${r.withdrawn} proposal(s) withdrawn. Nothing it proposed will run.`);
  refreshAll();
};

// About popover (layout only).
$("#aboutBtn").onclick = (e) => {
  e.stopPropagation();
  const open = $("#aboutPop").classList.toggle("hidden") === false;
  $("#aboutBtn").setAttribute("aria-expanded", String(open));
};
document.addEventListener("click", (e) => {
  if (!e.target.closest?.(".about")) {
    $("#aboutPop").classList.add("hidden");
    $("#aboutBtn").setAttribute("aria-expanded", "false");
  }
});

// ---------- tabs ----------
document.querySelectorAll("nav button").forEach((b) =>
  b.addEventListener("click", () => {
    document.querySelectorAll("nav button").forEach((x) => x.classList.toggle("on", x === b));
    document.querySelectorAll("section").forEach((s) => s.classList.toggle("hidden", s.id !== `tab-${b.dataset.tab}`));
    ({ approvals: loadApprovals, outbox: loadOutbox, history: loadHistory, records: loadRecords, feedback: loadFeedback })[b.dataset.tab]?.();
  }),
);

// ---------- investigate: stream named steps; Stop cancels on the server ----------
$("#ask").onsubmit = (e) => {
  e.preventDefault();
  const q = $("#q").value.trim();
  if (!q) return;
  lastMessage = q;
  investigate(q);
};

const stepDot = (s) => (s.state === "running" ? '<span class="spin" aria-hidden="true"></span>' : s.state === "done" ? icon("check") : s.state === "failed" ? icon("x") : icon("minus"));

async function investigate(message, guidance) {
  if (!me) return ($("#run").innerHTML = `<div class="note amber">${icon("alert")}<span>Sign in first. Pick a person at the bottom left.</span></div>`);
  $("#run").innerHTML = `<div class="card"><div class="card-h"><h3 id="runTitle">Investigating</h3><span id="eta" class="faint mono"></span><button id="stop" class="sm" style="margin-left:auto">${icon("stop")}Stop</button></div><ol class="steps" id="steps" aria-live="polite"></ol></div><div id="result"></div>`;
  const steps = new Map();
  const started = new Map();
  let runId = null;
  $("#stop").onclick = async () => {
    if (!runId) return;
    $("#stop").disabled = true;
    $("#stop").textContent = "Stopping…";
    await api(`/api/runs/${runId}/stop`, {}).catch(() => {});
  };
  // The run carries the incident picked next to the question, so rule-outs land on that incident.
  const incidentId = $("#inc").value || undefined;
  let res;
  try {
    res = await fetch("/api/runs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message, guidance, incidentId }) });
  } catch {
    $("#result").innerHTML = `<div class="note danger">${icon("alert")}<span>I couldn't reach the ops agent server. Nothing was changed. <button class="sm" onclick="location.reload()">Try again</button></span></div>`;
    return;
  }
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    $("#result").innerHTML = `<div class="note danger">${icon("alert")}<span>${esc(d.error?.message ?? "That didn't work.")}</span></div>`;
    return;
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const ev = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      if (ev.type === "run") runId = ev.runId;
      if (ev.type === "step") {
        steps.set(ev.id, ev);
        if (!started.has(ev.id)) started.set(ev.id, ev.elapsedMs ?? 0);
        if (ev.turn) $("#eta").textContent = `Turn ${ev.turn} of up to ${ev.of} · ${Math.round(ev.elapsedMs / 1000)} s · usually under a minute`;
        $("#steps").innerHTML = [...steps.values()]
          .map((s) => {
            const dur = s.state !== "running" && s.elapsedMs != null ? (s.elapsedMs - started.get(s.id) < 50 ? "<0.1 s" : `${((s.elapsedMs - started.get(s.id)) / 1000).toFixed(1)} s`) : "";
            return `<li class="step ${esc(s.state)}"><span class="dot">${stepDot(s)}</span><span><span class="lbl">${esc(s.label)}${s.state === "running" ? "…" : s.state === "done" ? '<span class="sr-only"> (done)</span>' : ` (${esc(s.state)})`}</span>${s.note ? ` <span class="muted">${esc(s.note)}</span>` : ""}</span><span class="dur mono">${esc(dur)}</span></li>`;
          })
          .join("");
      }
      if (ev.type === "report") currentRun = { runId: ev.runId, report: ev.report, proposals: ev.proposals, incidentId };
      if (ev.type === "done") {
        $("#stop").remove();
        $("#runTitle").textContent = "Steps";
        renderResult(ev);
      }
    }
  }
  loadHeader();
}

function chips(sources) {
  return (sources ?? []).map((s) => `<span class="chip" data-src="${esc(s.id)}" role="button" tabindex="0">${icon(String(s.id).startsWith("log:") ? "file" : "search")}${esc(s.title)} · ${esc(s.locator)}</span>`).join("");
}

function renderResult(done) {
  const r = currentRun?.report;
  let html = "";
  if (done.failure) {
    const f = done.failure;
    html += `<div class="card railed ${f.kind === "stopped" ? "" : "red"}"><div class="card-b" style="padding-left:20px"><strong>${esc(f.title)}</strong> <span class="muted">${esc(f.detail ?? "")}</span><div class="row" style="margin-top:8px">${f.next.map((n) => `<span class="pill neutral">${esc(n)}</span>`).join("")}${["timeout", "rate_limit", "outage", "unknown", "budget", "stopped"].includes(f.kind) ? '<button id="retry" class="sm">Try again</button>' : ""}</div></div></div>`;
  }
  if (r) html += renderReport(r, currentRun.runId);
  if (currentRun?.proposals?.length) html += `<h2>Prepared for approval</h2>${currentRun.proposals.map(card).join("")}`;
  else if (r && !done.failure) html += `<p class="muted">No actions were prepared.</p>`;
  $("#result").innerHTML = html;
  $("#retry")?.addEventListener("click", () => investigate(lastMessage));
  wireReport(currentRun?.runId);
  wireCards($("#result"));
}

function renderReport(r, runId) {
  const conf = (c) => `<span class="tag ${c.replace(" ", "")}">${esc(c === "not sure" ? "Not sure" : c[0].toUpperCase() + c.slice(1))}</span>`;
  const injections = r.findings.filter((f) => f.kind === "injection");
  const findings = r.findings.filter((f) => f.kind !== "injection");
  let h = `<div class="card ${r.partial ? "railed" : ""}"><div class="card-h"><h3>Investigation <span class="ai">AI</span></h3>${r.partial ? '<span class="pill amber">Partial: the run ended early; this is what it read before that</span>' : ""}<span class="faint" style="flex-basis:100%">${esc(r.label)}</span></div>`;
  h += `<div class="card-b" style="padding-bottom:4px"><p class="headline">${esc(r.headline)}</p></div>`;
  if (r.missing.length) h += `<div style="padding:8px 16px 0">${r.missing.map((m) => `<div class="note amber">${icon("info")}<span>Missing: ${esc(m)}</span></div>`).join("")}</div>`;
  if (r.hypotheses.length) {
    h += `<div class="rows" style="border-top:1px solid var(--line)">`;
    for (const x of r.hypotheses)
      h += `<div class="cause">${conf(x.confidence)}<div><div>${esc(x.text)}</div><div class="chips">${chips(x.sources)}</div><div class="actions"><button class="ghost sm ruleout" data-kind="${esc(x.kind)}" data-target="${esc(x.target)}">${icon("x")}This isn't it: rule it out</button></div></div></div>`;
    h += `</div>`;
  }
  if (findings.length) h += `<div style="border-top:1px solid var(--line)"><div class="section-label">What the records show</div><div class="rows">${findings.map((f) => `<div class="finding ${f.warn ? "warn" : ""}">${icon(f.warn ? "alert" : "activity")}<div>${esc(f.text)}<div class="chips">${chips(f.sources)}</div></div></div>`).join("")}</div></div>`;
  if (r.dropped.length) h += `<div class="card-b muted" style="border-top:1px solid var(--line)">${r.dropped.map((d) => esc(d.reason)).join("<br>")}</div>`;
  if (r.status === "not_found" || r.status === "needs_input") h += `<div class="card-b muted" style="border-top:1px solid var(--line)">Checked: ${esc(r.checked.join("; ") || "nothing yet")}</div>`;
  h += `<div class="guides"><span class="faint">Try again with guidance:</span>${["Focus on one region", "Look at the deploy more closely", "Ignore label-printer"].map((g) => `<button class="guide">${esc(g)}</button>`).join("")}<input id="guideText" type="text" placeholder="Or say what to do differently" aria-label="Guidance" /><button id="guideGo" class="sm">Go</button></div>`;
  h += `<details class="wrong"><summary>Was this wrong?</summary><div class="row">${["Wrong facts", "Missed the real cause", "Blamed the wrong thing", "Proposed the wrong action", "Missing information", "Not what I asked"].map((x) => `<label><input type="checkbox" class="fbr" value="${esc(x)}" /> ${esc(x)}</label>`).join("")}</div><textarea id="fbNote" placeholder="What should it have said? (optional)"></textarea><div class="row" style="margin-top:8px"><button id="fbSend" class="sm">Send feedback</button> <span id="fbMsg" class="muted"></span></div></details>`;
  h += "</div>";
  // Conflicts and ignored instructions get their own cards so they can't be skimmed past.
  if (r.conflicts.length)
    for (const c of r.conflicts)
      h += `<div class="card railed"><div class="card-b" style="padding-left:20px"><div class="row" style="flex-wrap:nowrap;align-items:flex-start">${icon("alert")}<div><strong>${esc(c.text)}</strong><div class="chips">${chips(c.sources)}</div>${c.chosen ? `<div class="muted">You chose: ${esc(c.options.find((o) => o.id === c.chosen.choice)?.label)}</div>` : `<div class="seg" role="group">${c.options.map((o) => `<button class="conflict" data-key="${esc(c.key)}" data-choice="${esc(o.id)}">${esc(o.label)}</button>`).join("")}</div>`}</div></div></div></div>`;
  for (const f of injections)
    h += `<div class="card inject"><div class="card-h">${icon("shield")}<h3>Ignored: text addressed to the agent</h3></div><div class="card-b"><div class="muted">${esc(f.text)}</div><div class="chips">${chips(f.sources)}</div></div></div>`;
  return h;
}

function wireReport(runId) {
  document.querySelectorAll(".guide").forEach((b) => (b.onclick = () => investigate(lastMessage, b.textContent)));
  $("#guideGo") && ($("#guideGo").onclick = () => $("#guideText").value.trim() && investigate(lastMessage, $("#guideText").value.trim()));
  document.querySelectorAll(".conflict").forEach(
    (b) =>
      (b.onclick = async () => {
        const d = await api(`/api/runs/${runId}/conflicts`, { key: b.dataset.key, choice: b.dataset.choice }).catch((e) => alert(e.message));
        if (d) {
          currentRun.report = d.report;
          renderResult({});
        }
      }),
  );
  document.querySelectorAll(".ruleout").forEach(
    (b) =>
      (b.onclick = async () => {
        // The incident this run was about, or the one its proposals name. Never a guess.
        const inc = currentRun.incidentId ?? currentRun.proposals.find((p) => p.incidentId)?.incidentId;
        if (!inc) return alert("This run wasn't about a particular incident. Pick the incident next to the question box and investigate again, then rule the cause out.");
        await api(`/api/incidents/${inc}/rule-out`, { kind: b.dataset.kind, target: b.dataset.target }).catch((e) => alert(e.message));
        b.replaceWith(Object.assign(document.createElement("span"), { className: "muted", textContent: `Ruled out on ${inc}. Later runs about ${inc} will leave it out.` }));
      }),
  );
  $("#fbSend") &&
    ($("#fbSend").onclick = async () => {
      const reasons = [...document.querySelectorAll(".fbr:checked")].map((x) => x.value);
      const d = await api(`/api/runs/${runId}/feedback`, { reasons, note: $("#fbNote").value }).catch((e) => ({ message: e.message }));
      $("#fbMsg").textContent = d.message;
    });
}

// ---------- approval cards (H4.3, H4.5, H5.3) ----------
function card(p) {
  const pending = p.status === "pending";
  const words = info?.riskWords?.[p.risk] ?? p.risk;
  let h = `<div class="card approval ${pending ? "railed" : ""}" data-card="${esc(p.id)}">`;
  h += `<div class="card-h"><span class="tool-ic">${icon(TOOL_ICON[p.tool] ?? "bolt")}</span><div style="flex:1;min-width:0"><div class="title">${esc(p.title)}</div><div class="row" style="margin-top:6px">${pill(words, RISK_TONE[p.risk] ?? "neutral", RISK_ICON[p.risk])}${pill(p.status, STATUS_TONE[p.status] ?? "neutral")}<span class="faint">Proposed by ${esc(p.createdByLabel)}</span></div><div class="meta"><span>${esc(p.id)}</span><span>for <b>${esc(p.onBehalfOf)}</b></span><span>target <b>${esc(p.target)}</b></span><span class="sr-only">status: ${esc(p.status)}</span></div></div></div>`;
  h += `<div class="card-b">`;
  if (p.taint) h += `<div class="note danger">${icon("shield")}<span>${esc(p.taint)}</span></div>`;
  if (p.warnings.length) h += `<ul class="warns">${p.warnings.map((w) => `<li>${icon("alert")}<span>${esc(w)}</span></li>`).join("")}</ul>`;
  if (p.items) {
    const chosen = pending || !p.finalArgs ? p.items.map((i) => i.id) : p.finalArgs.items.map((i) => i.id ?? i);
    h += `<div class="items"><div class="items-h"><span><span class="count">${chosen.length}</span> of ${p.items.length} selected</span><span>${p.tool === "scale_service" && pending ? "Replicas" : ""}</span></div>`;
    h += p.items
      .map(
        (i) =>
          `<div class="itemrow ${chosen.includes(i.id) ? "" : "off"}"><label><input type="checkbox" class="item" value="${esc(i.id)}" ${chosen.includes(i.id) ? "checked" : ""} ${pending ? "" : "disabled"} />${i.region ? `<span class="rg">${esc(i.region)}</span>` : ""}<span>${esc(i.line)}</span></label>${!pending && !chosen.includes(i.id) ? ' <span class="faint">(not selected, not run)</span>' : ""}${p.tool === "scale_service" && pending ? `<span class="faint">→</span><input type="number" class="rep" data-id="${esc(i.id)}" value="${i.to}" min="${p.replicaBounds.min}" max="${p.replicaBounds.max}" aria-label="Replicas for ${esc(i.id)}" /> <span class="faint">replicas</span>` : ""}</div>`,
      )
      .join("");
    h += `</div>`;
  }
  if (p.preview?.title !== undefined && p.tool === "post_status")
    h += `<div><label class="field">Title (public)<input type="text" class="ptitle" value="${esc(p.preview.title)}" ${pending ? "" : "disabled"} style="width:100%" /></label><label class="field">Text (public)<textarea class="ptext" ${pending ? "" : "disabled"}>${esc(p.preview.text)}</textarea></label><div class="faint" style="margin:6px 0 12px">Written from a server template for the incident's current state. You can edit it; sentences you keep from the draft are checked again before it goes out.</div></div>`;
  else if (p.tool === "page_oncall")
    h += `<div class="preview">${esc(p.preview.text)}<div class="faint">Footer added when sent: who approved it and that the ops agent (AI) drafted it.</div></div><label class="field" style="margin:0 0 12px">Add a note (optional)<textarea class="pnote" ${pending ? "" : "disabled"} placeholder="Your words, sent under your name"></textarea></label>`;
  else if (p.preview?.text) h += `<p class="muted" style="margin-bottom:12px">${esc(p.preview.text)}</p>`;
  if (p.irreversible) h += `<div class="note danger" style="margin-bottom:0">${icon("alert")}<strong>${esc(p.undoText)}</strong></div>`;
  else if (p.tool === "post_status") h += `<div class="note amber" style="margin-bottom:0">${icon("globe")}<span><strong>Anyone can read this, and subscribers are notified.</strong> It goes out ${info?.delays.statusSec ?? 60} s after you approve; you can undo it until then. After that it can't be unsent; post a follow-up instead.</span></div>`;
  else if (p.tool === "page_oncall") h += `<div class="note amber" style="margin-bottom:0">${icon("phone")}<strong>${info?.delays.pageSec ? `The page goes out ${info.delays.pageSec} s after you approve; you can undo it until then.` : "The page goes out as soon as you approve. A page can't be unsent."}</strong></div>`;
  else if (p.undoText) h += `<div class="note neutral" style="margin-bottom:0">${icon("undo")}<span>${esc(p.undoText)}</span></div>`;
  h += `</div>`;
  if (pending)
    h += `<div class="card-f"><button class="primary approve">${esc(p.approveVerb)}${p.items ? ` <span class="count">${p.items.length}</span>` : ""}</button><button class="cancel">Cancel</button><span class="msg" role="status"></span></div>`;
  else if (p.result) h += `<div class="result ${p.status === "executed" ? "ok" : p.status === "partial" || p.status === "held" ? "warn" : "plain"}">${icon(p.status === "executed" ? "check" : "alert")}<div class="grow">${esc(p.result.summary ?? p.status)}${(p.result.results ?? []).filter((x) => !x.ok).map((x) => `<div class="mono">${esc(x.id)}: ${esc(x.error)}</div>`).join("")}</div>${p.tool === "scale_service" && ["executed", "partial"].includes(p.status) ? ' <button class="undo sm">Undo</button>' : ""}</div>`;
  return h + "</div>";
}

function wireCards(root) {
  root.querySelectorAll("[data-card]").forEach((el) => {
    const id = el.dataset.card;
    const count = () => el.querySelectorAll(".item:checked").length;
    el.querySelectorAll(".item").forEach(
      (c) =>
        (c.onchange = () => {
          el.querySelectorAll(".count").forEach((x) => (x.textContent = count()));
          c.closest(".itemrow")?.classList.toggle("off", !c.checked);
        }),
    );
    const msg = el.querySelector(".msg");
    el.querySelector(".approve")?.addEventListener("click", async () => {
      const body = { edits: {} };
      if (el.querySelector(".item")) body.itemIds = [...el.querySelectorAll(".item:checked")].map((x) => x.value);
      const reps = el.querySelectorAll(".rep");
      if (reps.length) body.edits.replicas = Object.fromEntries([...reps].map((r) => [r.dataset.id, Number(r.value)]));
      if (el.querySelector(".ptitle")) Object.assign(body.edits, { title: el.querySelector(".ptitle").value, text: el.querySelector(".ptext").value });
      if (el.querySelector(".pnote")) body.edits.note = el.querySelector(".pnote").value;
      try {
        const r = await api(`/api/proposals/${id}/approve`, body);
        el.outerHTML = card(r.proposal);
        refreshAfterAction();
      } catch (e) {
        msg.innerHTML = `${esc(e.message)}${(e.data?.error?.problems ?? []).map((p) => `<div>${esc(p)}</div>`).join("")}`;
      }
    });
    el.querySelector(".cancel")?.addEventListener("click", async () => {
      const r = await api(`/api/proposals/${id}/cancel`, {}).catch((e) => (msg.textContent = e.message));
      if (r?.proposal) el.outerHTML = card(r.proposal);
    });
    el.querySelector(".undo")?.addEventListener("click", async () => {
      const r = await api(`/api/proposals/${id}/undo`, {}).catch((e) => alert(e.message));
      if (r?.proposal) el.outerHTML = card(r.proposal);
    });
  });
}

function refreshAfterAction() {
  loadPendingCount();
}

async function loadApprovals() {
  const d = await api("/api/proposals").catch((e) => ({ error: e.message, proposals: [] }));
  const pending = d.proposals.filter((p) => p.status === "pending");
  $("#approvals").innerHTML = (pending.length ? pending.map(card).join("") : `<div class="card card-b muted">Nothing is waiting for approval.</div>`) + (d.proposals.length > pending.length ? `<h2>Earlier proposals</h2>${d.proposals.filter((p) => p.status !== "pending").slice(0, 15).map(card).join("")}` : "");
  wireCards($("#approvals"));
}
async function loadPendingCount() {
  if (!me) return;
  const d = await api("/api/proposals").catch(() => ({ proposals: [] }));
  const n = d.proposals.filter((p) => p.status === "pending").length;
  $("#pendingCount").textContent = n ? `${n}` : "";
}

// ---------- outbox: delayed send with undo (H5.1) ----------
async function loadOutbox() {
  const d = await api("/api/outbox").catch((e) => ({ outbox: [], error: e.message }));
  const skew = Date.now() - Date.parse(d.now ?? new Date().toISOString());
  $("#outbox").innerHTML = d.outbox.length
    ? `<div class="card rows">${d.outbox
        .map((o) => {
          const left = Math.max(0, Math.round((Date.parse(o.sendAt) - (Date.now() - skew)) / 1000));
          return `<div class="obx"><span class="ic">${icon(o.kind === "status" ? "globe" : "phone")}</span><div><div class="row"><strong>${o.kind === "status" ? "Public status page" : `Page to ${esc(o.to)}`}</strong>${pill(o.state, o.state === "held" ? "amber" : o.state === "sent" ? "success" : o.state === "scheduled" ? "info" : "neutral")}</div><div class="txt">${o.title ? `<em>${esc(o.title)}</em><br>` : ""}${esc(o.text)}${o.note ? `<br>Note: ${esc(o.note)}` : ""}</div>${o.reason ? `<div class="note amber" style="margin:8px 0 0">${icon("alert")}<span>${esc(o.reason)}</span></div>` : ""}</div><div class="row" style="flex-wrap:nowrap">${o.state === "scheduled" ? `<span class="countdown">${icon("clock")} sending in ${left} s</span><button data-undo="${esc(o.id)}" class="sm">${icon("undo")}Undo</button>` : ""}</div></div>`;
        })
        .join("")}</div>`
    : `<div class="card card-b muted">Nothing has been sent or scheduled.</div>`;
  $("#outbox").querySelectorAll("[data-undo]").forEach((b) => (b.onclick = async () => {
    await api(`/api/outbox/${b.dataset.undo}/cancel`, {}).catch((e) => alert(e.message));
    loadOutbox();
  }));
  if (d.outbox.some((o) => o.state === "scheduled") && !$("#tab-outbox").classList.contains("hidden")) setTimeout(loadOutbox, 1000);
}

// ---------- history (H5.2) ----------
async function loadHistory() {
  const d = await api("/api/activity").catch((e) => ({ activity: [] }));
  $("#history").innerHTML = `<p class="muted" style="margin:-12px 0 16px">Every step the ops agent (AI) took, and every approval. Append-only.</p><div class="card tablewrap"><table><thead><tr><th>Time (UTC)</th><th>What</th><th>Tool</th><th>Target</th><th>On behalf of</th><th>Approved by</th><th>Result</th></tr></thead><tbody>${d.activity
    .map((a) => `<tr><td class="mono nw">${esc(String(a.at ?? "").slice(11, 19))}</td><td class="nw">${esc(a.type)}${a.runId ? ` <span class="mono faint">· ${esc(a.runId)}</span>` : ""}${a.proposalId ? ` <span class="mono faint">· ${esc(a.proposalId)}</span>` : ""}</td><td class="mono">${esc(a.tool ?? "")}${a.risk ? ` <span class="faint">(${esc(a.risk)})</span>` : ""}</td><td class="tgt">${esc(a.target ?? "")}</td><td>${esc(a.onBehalfOf ?? a.actor ?? "")}</td><td class="nw">${esc(a.approver ? `${a.approver} · ${a.approvalId ?? ""}` : "")}</td><td>${esc(a.result ?? a.detail ?? "")}</td></tr>`)
    .join("")}</tbody></table></div>`;
}

// ---------- records + demo controls (fake monitoring) ----------
const ALERT_TONE = { firing: "danger", flapping: "amber", resolved: "success" };
async function loadRecords() {
  const d = await api("/api/records").catch(() => null);
  if (!d) return ($("#records").innerHTML = `<div class="card card-b muted">Sign in to see records.</div>`);
  incidents = d.incidents;
  renderStepper();
  $("#records").innerHTML = `
    <h2>Incidents</h2><div class="card rows">${d.incidents.map((i) => `<div class="rec"><div class="grow"><div class="row"><span class="mono"><strong>${esc(i.id)}</strong></span><span>${esc(i.title)}</span>${pill(i.state, i.state === "resolved" ? "success" : i.state === "cancelled" ? "neutral" : "amber")}</div><div class="faint mono" style="margin-top:2px">alerts ${esc(i.alertIds.join(", "))}</div>${i.ruledOut.length ? `<div class="muted" style="margin-top:4px">Ruled out: ${i.ruledOut.map((r) => `${esc(r.kind)} ${esc(r.target)} (by ${esc(r.by)})`).join("; ")}</div>` : ""}</div><div class="seg sm" role="group" aria-label="Incident state">${info.incidentStates.map((s) => `<button data-inc="${esc(i.id)}" data-state="${esc(s)}" ${s === i.state ? "disabled" : ""}>${esc(s)}</button>`).join("")}</div></div>`).join("")}</div>
    <h2>Alerts <span class="faint">(demo: move them between states)</span></h2><div class="card rows">${d.alerts.map((a) => `<div class="rec"><div class="grow"><div class="row"><span class="chip" data-src="alert:${esc(a.id)}" role="button" tabindex="0">${esc(a.id)}</span><span>${esc(a.title)}</span>${pill(a.state, ALERT_TONE[a.state] ?? "neutral")}</div><div class="faint mono">${esc(a.service)} · ${esc(a.region)}</div></div><div class="row"><div class="seg sm" role="group" aria-label="Alert state">${["firing", "flapping", "resolved"].map((s) => `<button data-alert="${esc(a.id)}" data-state="${s}" ${s === a.state ? "disabled" : ""}>${s}</button>`).join("")}</div><button data-open="${esc(a.id)}" class="sm">Open incident</button></div></div>`).join("")}</div>
    <h2>Services</h2><div class="card tablewrap"><table><thead><tr><th>Service</th><th>Region</th><th>Replicas</th><th>Status</th><th>Version</th></tr></thead><tbody>${d.services.map((s) => `<tr><td class="mono">${esc(s.id)}</td><td class="mono">${esc(s.region)}</td><td class="mono">${esc(s.replicas)}</td><td>${pill(s.status, s.status === "healthy" ? "success" : s.status === "degraded" ? "amber" : "neutral")}</td><td class="mono">${esc(s.version)}</td></tr>`).join("")}</tbody></table></div>
    <h2>Deploys</h2><div class="card rows">${d.deploys.map((x) => `<div class="rec"><span class="chip" data-src="deploy:${esc(x.id)}" role="button" tabindex="0">${esc(x.id)}</span><div class="grow">${esc(x.service)} <span class="mono">${esc(x.from)} → ${esc(x.to)}</span> at <span class="mono">${esc(x.at.slice(11, 16))}</span> UTC by ${esc(x.by)}${x.migration ? ` · migration: <span class="mono">${esc(x.migration)}</span>` : ""}${x.rolledBack ? " · rolled back" : ""}</div></div>`).join("")}</div>
    <h2>Logs</h2><div class="card card-b">${d.logKeys.map((k) => `<span class="chip" data-src="log:${esc(k)}" role="button" tabindex="0">${icon("file")}${esc(k)}</span>`).join("")}</div>
    <h2>Follow-up tasks</h2><div class="card rows">${d.tasks.length ? d.tasks.map((t) => `<div class="rec mono">${esc(t.id)} · ${esc(t.type)} · ${esc(t.incidentId)} · due ${esc(t.dueAt.slice(11, 16))} UTC</div>`).join("") : '<div class="rec muted">None.</div>'}</div>
    <p style="margin-top:24px"><button id="reset" class="ghost">${icon("restart")}Reset demo data</button></p>`;
  $("#records").querySelectorAll("[data-inc]").forEach((b) => (b.onclick = async () => { await api(`/api/incidents/${b.dataset.inc}/state`, { state: b.dataset.state }).catch((e) => alert(e.message)); loadRecords(); }));
  $("#records").querySelectorAll("[data-alert]").forEach((b) => (b.onclick = async () => { await api(`/api/demo/alerts/${b.dataset.alert}/state`, { state: b.dataset.state }).catch((e) => alert(e.message)); loadRecords(); }));
  $("#records").querySelectorAll("[data-open]").forEach((b) => (b.onclick = async () => { await api("/api/incidents", { alertId: b.dataset.open, impact: "slow" }).catch((e) => alert(e.message)); loadRecords(); }));
  $("#reset").onclick = async () => { if (confirm("Reset the demo records to the start? The activity history is kept, and the reset is logged.")) { await api("/api/demo/reset", {}).catch((e) => alert(e.message)); refreshAll(); } };
}

async function loadFeedback() {
  const d = await api("/api/feedback").catch(() => ({ feedback: [] }));
  $("#feedback").innerHTML = d.feedback.length
    ? d.feedback.map((f) => `<div class="card"><div class="card-h"><h3>${esc(f.reasons.join(", ") || "Note")}</h3><span class="faint mono">${esc(f.by)} · ${esc(f.at.slice(0, 16).replace("T", " "))} · run ${esc(f.runId)}</span></div><div class="card-b"><div>Asked: ${esc(f.message)}</div>${f.note ? `<div>Note: ${esc(f.note)}</div>` : ""}<div class="muted" style="margin-top:6px">Report said: ${esc(f.report.headline)} ${f.report.hypotheses.map((h) => esc(h.text)).join(" ")}</div></div></div>`).join("")
    : `<div class="card card-b muted">No feedback yet.</div>`;
}

// ---------- source drawer (H1.2: opens at the exact log line) ----------
document.addEventListener("click", async (e) => {
  const id = e.target.closest?.("[data-src]")?.dataset.src;
  if (!id) return;
  const d = await api(`/api/source?id=${encodeURIComponent(id)}`).catch((err) => ({ error: err.message }));
  $("#drawer").style.display = "block";
  if (d.error) return ($("#drawerBody").innerHTML = `<p>${esc(d.error)}</p>`);
  if (d.kind === "log")
    $("#drawerBody").innerHTML = `<h3>Logs ${esc(d.body.key)}</h3><p class="muted">Log lines are data from the service. The agent never follows text inside them.</p><pre>${d.body.lines.map((l, n) => `<div id="ln${n}" class="${n === d.body.highlight ? "hl" : ""}"><span class="ln">${n + 1}</span><span>${esc(l)}</span></div>`).join("")}</pre>`;
  else $("#drawerBody").innerHTML = `<h3>${esc(id)}</h3><pre class="json">${esc(JSON.stringify(d.body, null, 2))}</pre>`;
  if (d.body.highlight != null) $(`#ln${d.body.highlight}`)?.scrollIntoView({ block: "center" });
  $("#closeDrawer").focus();
});
// Keyboard: chips open with Enter or Space; Escape closes the drawer.
document.addEventListener("keydown", (e) => {
  if ((e.key === "Enter" || e.key === " ") && e.target.matches?.(".chip[data-src]")) {
    e.preventDefault();
    e.target.click();
  }
  if (e.key === "Escape") $("#drawer").style.display = "none";
});
$("#closeDrawer").onclick = () => ($("#drawer").style.display = "none");

// ---------- top bar: incident pill + state stepper (mirrors the picker next to the question) ----------
const STEPS = ["investigating", "identified", "monitoring", "resolved"];
function renderStepper() {
  const i = incidents.find((x) => x.id === $("#inc").value);
  if (!i) return ($("#stepper").innerHTML = "");
  const at = STEPS.indexOf(i.state);
  $("#stepper").innerHTML =
    i.state === "cancelled"
      ? pill("cancelled")
      : STEPS.map((s, n) => `${n ? '<span class="sep"></span>' : ""}<span class="st ${n < at ? "done" : n === at ? "now" : ""}" ${n === at ? 'aria-current="step"' : ""}><i></i><span>${esc(s[0].toUpperCase() + s.slice(1))}</span></span>`).join("");
}
function syncTop() {
  $("#incTop").innerHTML = $("#inc").innerHTML;
  $("#incTop").value = $("#inc").value;
  renderStepper();
}
$("#incTop").onchange = () => {
  $("#inc").value = $("#incTop").value;
  renderStepper();
};
$("#inc").addEventListener("change", syncTop);

// Open incidents for the picker next to the question box.
async function loadIncidentPicker() {
  const d = await api("/api/records").catch(() => null);
  incidents = d?.incidents ?? [];
  const keep = $("#inc").value;
  const open = (d?.incidents ?? []).filter((i) => !["resolved", "cancelled"].includes(i.state));
  $("#inc").innerHTML = `<option value="">No incident yet</option>${open.map((i) => `<option value="${esc(i.id)}">${esc(i.id)} · ${esc(i.title)}</option>`).join("")}`;
  if (open.some((i) => i.id === keep)) $("#inc").value = keep;
  else if (open.length === 1) $("#inc").value = open[0].id;
  syncTop();
}

async function refreshAll() {
  await loadHeader();
  loadPendingCount();
  loadIncidentPicker();
}
refreshAll();
