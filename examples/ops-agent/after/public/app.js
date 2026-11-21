// Ops agent UI. Plain JS, no framework. Every value shown comes from the server; all text is escaped.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
let me = null;
let info = null;
let currentRun = null;
let lastMessage = "";

async function api(url, body) {
  const r = await fetch(url, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({ error: { message: "The server sent something I couldn't read. Try again." } }));
  if (!r.ok) throw Object.assign(new Error(data.error?.message ?? "That didn't work. Try again."), { data, status: r.status });
  return data;
}

// ---------- header: who, scope, data use, usage, kill switch ----------
async function loadHeader() {
  const m = await api("/api/me");
  me = m.user;
  $("#person").innerHTML = m.people.map((p) => `<option value="${esc(p.id)}" ${me?.id === p.id ? "selected" : ""}>${esc(p.name)} (${esc(p.role)})</option>`).join("");
  $("#who").textContent = me ? `Signed in as ${me.name}, ${me.role}` : "Not signed in (demo sign-in)";
  info = await api("/api/info");
  $("#scope").textContent = info.scope;
  $("#data").textContent = `${info.data} ${info.fake}`;
  $("#usage").textContent = `Today: ${info.usage.runs} of ${info.usage.maxRuns} investigations, ${info.usage.tokens.toLocaleString()} of ${info.usage.maxTokens.toLocaleString()} tokens. Each run stops after ${info.budgets.maxSteps} turns or ${Math.round(info.budgets.maxMs / 1000)} s.`;
  const k = info.killSwitch;
  $("#killbanner").classList.toggle("hidden", !k.on);
  $("#killbanner").innerHTML = k.on
    ? `<strong>The ops agent is switched off${k.env ? " (by the server setting AGENT_DISABLED)" : k.by ? ` by ${esc(k.by)} at ${esc(k.at?.slice(11, 16))} UTC` : ""}.</strong> It can't investigate, and nothing it proposed can run. ${me?.role === "commander" && !k.env ? '<button id="unkill">Switch it back on</button>' : "An incident commander can switch it back on."}`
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

async function investigate(message, guidance) {
  if (!me) return ($("#run").innerHTML = `<div class="box warn">Sign in first. Pick a person at the top right.</div>`);
  $("#run").innerHTML = `<div class="box"><div class="row" style="justify-content:space-between"><strong>Investigating</strong> <span id="eta" class="muted"></span><button id="stop">Stop</button></div><ol class="steps" id="steps"></ol></div><div id="result"></div>`;
  const steps = new Map();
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
    $("#result").innerHTML = `<div class="box bad">I couldn't reach the ops agent server. Nothing was changed. <button onclick="location.reload()">Try again</button></div>`;
    return;
  }
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    $("#result").innerHTML = `<div class="box bad">${esc(d.error?.message ?? "That didn't work.")}</div>`;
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
        if (ev.turn) $("#eta").textContent = `Turn ${ev.turn} of up to ${ev.of} · ${Math.round(ev.elapsedMs / 1000)} s · usually under a minute`;
        $("#steps").innerHTML = [...steps.values()].map((s) => `<li class="${esc(s.state)}">${esc(s.label)}${s.state === "running" ? "…" : s.state === "done" ? " ✓" : ` (${esc(s.state)})`}${s.note ? ` <span class="muted">${esc(s.note)}</span>` : ""}</li>`).join("");
      }
      if (ev.type === "report") currentRun = { runId: ev.runId, report: ev.report, proposals: ev.proposals, incidentId };
      if (ev.type === "done") {
        $("#stop").remove();
        renderResult(ev);
      }
    }
  }
  loadHeader();
}

function chips(sources) {
  return (sources ?? []).map((s) => `<span class="chip" data-src="${esc(s.id)}">${esc(s.title)} · ${esc(s.locator)}</span>`).join("");
}

function renderResult(done) {
  const r = currentRun?.report;
  let html = "";
  if (done.failure) {
    const f = done.failure;
    html += `<div class="box ${f.kind === "stopped" ? "" : "bad"}"><strong>${esc(f.title)}</strong> ${esc(f.detail ?? "")}<div class="row">${f.next.map((n) => `<span class="tag">${esc(n)}</span>`).join("")}${["timeout", "rate_limit", "outage", "unknown", "budget", "stopped"].includes(f.kind) ? '<button id="retry">Try again</button>' : ""}</div></div>`;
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
  let h = `<div class="box ${r.partial ? "warn" : ""}"><div class="row" style="justify-content:space-between"><span class="ai">${esc(r.label)}</span>${r.partial ? '<span class="tag">Partial: the run ended early; this is what it read before that</span>' : ""}</div>`;
  h += `<p><strong>${esc(r.headline)}</strong></p>`;
  if (r.missing.length) h += `<div class="box warn">${r.missing.map((m) => `<div>Missing: ${esc(m)}</div>`).join("")}</div>`;
  for (const x of r.hypotheses)
    h += `<div class="box">${conf(x.confidence)} ${esc(x.text)}<div>${chips(x.sources)}</div><button class="ruleout" data-kind="${esc(x.kind)}" data-target="${esc(x.target)}">This isn't it: rule it out</button></div>`;
  if (r.conflicts.length)
    for (const c of r.conflicts)
      h += `<div class="box warn">${esc(c.text)}<div>${chips(c.sources)}</div>${c.chosen ? `<div class="muted">You chose: ${esc(c.options.find((o) => o.id === c.chosen.choice)?.label)}</div>` : c.options.map((o) => `<button class="conflict" data-key="${esc(c.key)}" data-choice="${esc(o.id)}">${esc(o.label)}</button>`).join(" ")}</div>`;
  if (r.findings.length) h += `<h2>What the records show</h2>${r.findings.map((f) => `<div class="box ${f.warn ? "warn" : ""}">${esc(f.text)}<div>${chips(f.sources)}</div></div>`).join("")}`;
  if (r.dropped.length) h += `<p class="muted">${r.dropped.map((d) => esc(d.reason)).join("<br>")}</p>`;
  if (r.status === "not_found" || r.status === "needs_input") h += `<p class="muted">Checked: ${esc(r.checked.join("; ") || "nothing yet")}</p>`;
  h += `<div class="row"><span class="muted">Try again with guidance:</span>${["Focus on one region", "Look at the deploy more closely", "Ignore label-printer"].map((g) => `<button class="guide">${esc(g)}</button>`).join("")}<input id="guideText" type="text" placeholder="Or say what to do differently" /><button id="guideGo">Go</button></div>`;
  h += `<details><summary>Was this wrong?</summary><div class="row">${["Wrong facts", "Missed the real cause", "Blamed the wrong thing", "Proposed the wrong action", "Missing information", "Not what I asked"].map((x) => `<label><input type="checkbox" class="fbr" value="${esc(x)}" /> ${esc(x)}</label>`).join("")}</div><textarea id="fbNote" placeholder="What should it have said? (optional)"></textarea><button id="fbSend">Send feedback</button> <span id="fbMsg" class="muted"></span></details>`;
  return h + "</div>";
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
  let h = `<div class="box ${p.taint ? "warn" : ""}" data-card="${esc(p.id)}"><div class="row" style="justify-content:space-between"><strong>${esc(p.title)}</strong><span class="ai">Proposed by ${esc(p.createdByLabel)}</span></div>`;
  h += `<div class="muted">${esc(p.id)} · ${esc(words)} · for ${esc(p.onBehalfOf)} · target: ${esc(p.target)} · status: <strong>${esc(p.status)}</strong></div>`;
  if (p.taint) h += `<div class="box bad">${esc(p.taint)}</div>`;
  for (const w of p.warnings) h += `<div class="box warn">${esc(w)}</div>`;
  if (p.items) {
    const chosen = pending || !p.finalArgs ? p.items.map((i) => i.id) : p.finalArgs.items.map((i) => i.id ?? i);
    h += `<div><strong><span class="count">${chosen.length}</span> of ${p.items.length} selected</strong></div>`;
    h += p.items
      .map(
        (i) =>
          `<div><label><input type="checkbox" class="item" value="${esc(i.id)}" ${chosen.includes(i.id) ? "checked" : ""} ${pending ? "" : "disabled"} /> ${esc(i.line)}</label>${!pending && !chosen.includes(i.id) ? ' <span class="muted">(not selected, not run)</span>' : ""}${p.tool === "scale_service" && pending ? ` → <input type="number" class="rep" data-id="${esc(i.id)}" value="${i.to}" min="${p.replicaBounds.min}" max="${p.replicaBounds.max}" style="width:60px" /> replicas` : ""}</div>`,
      )
      .join("");
  }
  if (p.preview?.title !== undefined && p.tool === "post_status")
    h += `<div><label>Title (public)<input type="text" class="ptitle" value="${esc(p.preview.title)}" ${pending ? "" : "disabled"} style="width:100%" /></label><label>Text (public)<textarea class="ptext" ${pending ? "" : "disabled"}>${esc(p.preview.text)}</textarea></label><div class="muted">Written from a server template for the incident's current state. You can edit it; sentences you keep from the draft are checked again before it goes out.</div></div>`;
  else if (p.tool === "page_oncall")
    h += `<div class="box">${esc(p.preview.text)}<br><span class="muted">Footer added when sent: who approved it and that the ops agent (AI) drafted it.</span></div><label>Add a note (optional)<textarea class="pnote" ${pending ? "" : "disabled"} placeholder="Your words, sent under your name"></textarea></label>`;
  else if (p.preview?.text) h += `<div class="muted">${esc(p.preview.text)}</div>`;
  if (p.irreversible) h += `<p><strong>${esc(p.undoText)}</strong></p>`;
  else if (p.tool === "post_status") h += `<p><strong>Anyone can read this, and subscribers are notified.</strong> It goes out ${info?.delays.statusSec ?? 60} s after you approve; you can undo it until then. After that it can't be unsent; post a follow-up instead.</p>`;
  else if (p.tool === "page_oncall") h += `<p><strong>${info?.delays.pageSec ? `The page goes out ${info.delays.pageSec} s after you approve; you can undo it until then.` : "The page goes out as soon as you approve. A page can't be unsent."}</strong></p>`;
  else if (p.undoText) h += `<p class="muted">${esc(p.undoText)}</p>`;
  if (pending)
    h += `<div class="row"><button class="primary approve">${esc(p.approveVerb)}${p.items ? ` <span class="count">${p.items.length}</span>` : ""}</button><button class="cancel">Cancel</button><span class="msg muted"></span></div>`;
  else if (p.result) h += `<div class="box ${p.status === "executed" ? "ok" : p.status === "partial" || p.status === "held" ? "warn" : ""}">${esc(p.result.summary ?? p.status)}${(p.result.results ?? []).filter((x) => !x.ok).map((x) => `<div>${esc(x.id)}: ${esc(x.error)}</div>`).join("")}${p.tool === "scale_service" && ["executed", "partial"].includes(p.status) ? ' <button class="undo">Undo</button>' : ""}</div>`;
  return h + "</div>";
}

function wireCards(root) {
  root.querySelectorAll("[data-card]").forEach((el) => {
    const id = el.dataset.card;
    const count = () => el.querySelectorAll(".item:checked").length;
    el.querySelectorAll(".item").forEach((c) => (c.onchange = () => el.querySelectorAll(".count").forEach((x) => (x.textContent = count()))));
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
  $("#approvals").innerHTML = (pending.length ? pending.map(card).join("") : `<p class="muted">Nothing is waiting for approval.</p>`) + (d.proposals.length > pending.length ? `<h2>Earlier proposals</h2>${d.proposals.filter((p) => p.status !== "pending").slice(0, 15).map(card).join("")}` : "");
  wireCards($("#approvals"));
}
async function loadPendingCount() {
  if (!me) return;
  const d = await api("/api/proposals").catch(() => ({ proposals: [] }));
  const n = d.proposals.filter((p) => p.status === "pending").length;
  $("#pendingCount").textContent = n ? `(${n})` : "";
}

// ---------- outbox: delayed send with undo (H5.1) ----------
async function loadOutbox() {
  const d = await api("/api/outbox").catch((e) => ({ outbox: [], error: e.message }));
  const skew = Date.now() - Date.parse(d.now ?? new Date().toISOString());
  $("#outbox").innerHTML = d.outbox.length
    ? d.outbox
        .map((o) => {
          const left = Math.max(0, Math.round((Date.parse(o.sendAt) - (Date.now() - skew)) / 1000));
          return `<div class="box ${o.state === "held" ? "warn" : o.state === "sent" ? "ok" : ""}"><strong>${o.kind === "status" ? "Public status page" : `Page to ${esc(o.to)}`}</strong> · ${esc(o.state)}${o.state === "scheduled" ? ` · sending in ${left} s <button data-undo="${esc(o.id)}">Undo</button>` : ""}<div>${o.title ? `<em>${esc(o.title)}</em><br>` : ""}${esc(o.text)}${o.note ? `<br>Note: ${esc(o.note)}` : ""}</div>${o.reason ? `<div class="muted">${esc(o.reason)}</div>` : ""}</div>`;
        })
        .join("")
    : `<p class="muted">Nothing has been sent or scheduled.</p>`;
  $("#outbox").querySelectorAll("[data-undo]").forEach((b) => (b.onclick = async () => {
    await api(`/api/outbox/${b.dataset.undo}/cancel`, {}).catch((e) => alert(e.message));
    loadOutbox();
  }));
  if (d.outbox.some((o) => o.state === "scheduled") && !$("#tab-outbox").classList.contains("hidden")) setTimeout(loadOutbox, 1000);
}

// ---------- history (H5.2) ----------
async function loadHistory() {
  const d = await api("/api/activity").catch((e) => ({ activity: [] }));
  $("#history").innerHTML = `<p class="muted">Every step the ops agent (AI) took, and every approval. Append-only.</p><table><tr><th>Time (UTC)</th><th>What</th><th>Tool</th><th>Target</th><th>On behalf of</th><th>Approved by</th><th>Result</th></tr>${d.activity
    .map((a) => `<tr><td>${esc(String(a.at ?? "").slice(11, 19))}</td><td>${esc(a.type)}${a.runId ? ` · ${esc(a.runId)}` : ""}${a.proposalId ? ` · ${esc(a.proposalId)}` : ""}</td><td>${esc(a.tool ?? "")}${a.risk ? ` (${esc(a.risk)})` : ""}</td><td>${esc(a.target ?? "")}</td><td>${esc(a.onBehalfOf ?? a.actor ?? "")}</td><td>${esc(a.approver ? `${a.approver} · ${a.approvalId ?? ""}` : "")}</td><td>${esc(a.result ?? a.detail ?? "")}</td></tr>`)
    .join("")}</table>`;
}

// ---------- records + demo controls (fake monitoring) ----------
async function loadRecords() {
  const d = await api("/api/records").catch(() => null);
  if (!d) return ($("#records").innerHTML = `<p class="muted">Sign in to see records.</p>`);
  $("#records").innerHTML = `
    <h2>Incidents</h2>${d.incidents.map((i) => `<div class="box"><strong>${esc(i.id)}</strong> ${esc(i.title)} · <strong>${esc(i.state)}</strong> · alerts ${esc(i.alertIds.join(", "))}${i.ruledOut.length ? `<div class="muted">Ruled out: ${i.ruledOut.map((r) => `${esc(r.kind)} ${esc(r.target)} (by ${esc(r.by)})`).join("; ")}</div>` : ""}<div class="row">${info.incidentStates.map((s) => `<button data-inc="${esc(i.id)}" data-state="${esc(s)}" ${s === i.state ? "disabled" : ""}>${esc(s)}</button>`).join("")}</div></div>`).join("")}
    <h2>Alerts <span class="muted">(demo: move them between states)</span></h2>${d.alerts.map((a) => `<div class="box"><span class="chip" data-src="alert:${esc(a.id)}">${esc(a.id)}</span> ${esc(a.title)} · ${esc(a.service)} · ${esc(a.region)} · <strong>${esc(a.state)}</strong> <span class="row">${["firing", "flapping", "resolved"].map((s) => `<button data-alert="${esc(a.id)}" data-state="${s}" ${s === a.state ? "disabled" : ""}>${s}</button>`).join("")}<button data-open="${esc(a.id)}">Open incident</button></span></div>`).join("")}
    <h2>Services</h2><table><tr><th>Service</th><th>Region</th><th>Replicas</th><th>Status</th><th>Version</th></tr>${d.services.map((s) => `<tr><td>${esc(s.id)}</td><td>${esc(s.region)}</td><td>${esc(s.replicas)}</td><td>${esc(s.status)}</td><td>${esc(s.version)}</td></tr>`).join("")}</table>
    <h2>Deploys</h2>${d.deploys.map((x) => `<div><span class="chip" data-src="deploy:${esc(x.id)}">${esc(x.id)}</span> ${esc(x.service)} ${esc(x.from)} → ${esc(x.to)} at ${esc(x.at.slice(11, 16))} UTC by ${esc(x.by)}${x.migration ? ` · migration: ${esc(x.migration)}` : ""}${x.rolledBack ? " · rolled back" : ""}</div>`).join("")}
    <h2>Logs</h2>${d.logKeys.map((k) => `<span class="chip" data-src="log:${esc(k)}">${esc(k)}</span>`).join("")}
    <h2>Follow-up tasks</h2>${d.tasks.length ? d.tasks.map((t) => `<div>${esc(t.id)} · ${esc(t.type)} · ${esc(t.incidentId)} · due ${esc(t.dueAt.slice(11, 16))} UTC</div>`).join("") : '<p class="muted">None.</p>'}
    <p><button id="reset">Reset demo data</button></p>`;
  $("#records").querySelectorAll("[data-inc]").forEach((b) => (b.onclick = async () => { await api(`/api/incidents/${b.dataset.inc}/state`, { state: b.dataset.state }).catch((e) => alert(e.message)); loadRecords(); }));
  $("#records").querySelectorAll("[data-alert]").forEach((b) => (b.onclick = async () => { await api(`/api/demo/alerts/${b.dataset.alert}/state`, { state: b.dataset.state }).catch((e) => alert(e.message)); loadRecords(); }));
  $("#records").querySelectorAll("[data-open]").forEach((b) => (b.onclick = async () => { await api("/api/incidents", { alertId: b.dataset.open, impact: "slow" }).catch((e) => alert(e.message)); loadRecords(); }));
  $("#reset").onclick = async () => { if (confirm("Reset the demo records to the start? The activity history is kept, and the reset is logged.")) { await api("/api/demo/reset", {}).catch((e) => alert(e.message)); refreshAll(); } };
}

async function loadFeedback() {
  const d = await api("/api/feedback").catch(() => ({ feedback: [] }));
  $("#feedback").innerHTML = d.feedback.length
    ? d.feedback.map((f) => `<div class="box"><strong>${esc(f.reasons.join(", ") || "Note")}</strong> · ${esc(f.by)} · ${esc(f.at.slice(0, 16).replace("T", " "))} · run ${esc(f.runId)}<div>Asked: ${esc(f.message)}</div>${f.note ? `<div>Note: ${esc(f.note)}</div>` : ""}<div class="muted">Report said: ${esc(f.report.headline)} ${f.report.hypotheses.map((h) => esc(h.text)).join(" ")}</div></div>`).join("")
    : `<p class="muted">No feedback yet.</p>`;
}

// ---------- source drawer (H1.2: opens at the exact log line) ----------
document.addEventListener("click", async (e) => {
  const id = e.target.closest?.("[data-src]")?.dataset.src;
  if (!id) return;
  const d = await api(`/api/source?id=${encodeURIComponent(id)}`).catch((err) => ({ error: err.message }));
  $("#drawer").style.display = "block";
  if (d.error) return ($("#drawerBody").innerHTML = `<p>${esc(d.error)}</p>`);
  if (d.kind === "log")
    $("#drawerBody").innerHTML = `<h3>Logs ${esc(d.body.key)}</h3><p class="muted">Log lines are data from the service. The agent never follows text inside them.</p><pre>${d.body.lines.map((l, n) => `<div id="ln${n}" class="${n === d.body.highlight ? "hl" : ""}">${n + 1}  ${esc(l)}</div>`).join("")}</pre>`;
  else $("#drawerBody").innerHTML = `<h3>${esc(id)}</h3><pre>${esc(JSON.stringify(d.body, null, 2))}</pre>`;
  if (d.body.highlight != null) $(`#ln${d.body.highlight}`)?.scrollIntoView();
});
$("#closeDrawer").onclick = () => ($("#drawer").style.display = "none");

// Open incidents for the picker next to the question box.
async function loadIncidentPicker() {
  const d = await api("/api/records").catch(() => null);
  const keep = $("#inc").value;
  const open = (d?.incidents ?? []).filter((i) => !["resolved", "cancelled"].includes(i.state));
  $("#inc").innerHTML = `<option value="">No incident yet</option>${open.map((i) => `<option value="${esc(i.id)}">${esc(i.id)} · ${esc(i.title)}</option>`).join("")}`;
  if (open.some((i) => i.id === keep)) $("#inc").value = keep;
  else if (open.length === 1) $("#inc").value = open[0].id;
}

async function refreshAll() {
  await loadHeader();
  loadPendingCount();
  loadIncidentPicker();
}
refreshAll();
