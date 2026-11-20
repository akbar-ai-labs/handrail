// Sales copilot UI. Plain DOM; every piece of text goes in with textContent (no innerHTML of data).
const $ = (id) => document.getElementById(id);
function el(tag, attrs = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") n.className = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) n.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) n.append(c.nodeType ? c : String(c));
  return n;
}
async function api(method, path, body) {
  const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null;
  try { data = await r.json(); } catch { data = null; }
  return { ok: r.ok, status: r.status, data: data ?? { message: "Something went wrong on our side. Try again." } };
}

let me = null;
let currentRun = null;
const log = $("log");

// ---------- sign-in ----------
async function boot() {
  const r = await api("GET", "/api/me");
  if (r.status === 401) return showSignIn();
  me = r.data;
  $("signin").hidden = true;
  $("main").hidden = false;
  $("nav").hidden = false;
  $("who").textContent = `${me.user.name} (${me.user.role})`;
  $("mode").textContent = me.mode === "demo" ? "Demo mode · offline" : "Live";
  setUsage(me.usage.used, me.usage.limit);
  $("scope").textContent = me.scope;
  $("cant").textContent = me.cant;
  $("datause").textContent = [me.dataUse, me.retention].filter(Boolean).join(" ");
  $("paused").hidden = !me.paused;
  loadReports();
}
async function showSignIn() {
  $("signin").hidden = false;
  $("main").hidden = true;
  const users = (await api("GET", "/api/demo-users")).data;
  $("users").replaceChildren(...users.map((u) => el("button", { onclick: async () => { await api("POST", "/api/demo-signin", { userId: u.id }); boot(); } }, `${u.name} (${u.role})`)));
}
$("signout").onclick = async () => { await api("POST", "/api/signout"); location.reload(); };

// H8.4: the limit is visible before it's hit.
function setUsage(used, limit) {
  $("usage").textContent = `${used} of ${limit} questions today`;
}

// ---------- asking ----------
$("f").onsubmit = (e) => {
  e.preventDefault();
  const q = $("q").value.trim();
  if (!q || currentRun) return;
  $("q").value = "";
  ask(q);
};
$("stop").onclick = async () => {
  if (!currentRun?.runId) return;
  $("stop").disabled = true;
  await api("POST", `/api/runs/${currentRun.runId}/stop`);
};

async function ask(question) {
  log.append(el("div", { class: "me" }, `You: ${question}`));
  const card = el("div", { class: "card" });
  const progress = el("div", { class: "muted small" }, "Starting…");
  const steps = el("ul", { class: "steps" });
  card.append(progress, steps);
  log.append(card);
  currentRun = { runId: null, card, question };
  $("ask").disabled = true;
  $("stop").hidden = false;
  $("stop").disabled = false;
  const started = Date.now();
  let maxSteps = 8;
  let step = 0;
  const tick = setInterval(() => {
    const s = Math.round((Date.now() - started) / 1000);
    progress.textContent = `Step ${step} of up to ${maxSteps} · ${s} s${s >= 10 ? " · this usually takes under a minute" : ""}`;
  }, 500);
  const stepEls = {};
  try {
    const r = await fetch("/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: question }) });
    if (!r.ok) {
      const data = await r.json().catch(() => ({}));
      card.append(failureView(data.message ?? "Something went wrong on our side. Nothing was changed.", data.next ?? ["Try again"], question));
      return;
    }
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!line) continue;
        const ev = JSON.parse(line);
        if (ev.type === "run") { currentRun.runId = ev.runId; maxSteps = ev.maxSteps; }
        else if (ev.type === "progress") step = ev.step;
        else if (ev.type === "step") {
          if (!stepEls[ev.id]) { stepEls[ev.id] = el("li"); steps.append(stepEls[ev.id]); }
          stepEls[ev.id].className = ev.state;
          stepEls[ev.id].textContent = ev.label;
        } else if (ev.type === "action") card.append(actionView(ev));
        else if (ev.type === "approval") card.append(approvalView(ev.preview));
        else if (ev.type === "answer") card.append(answerView(ev.envelope, ev.runId, question));
        else if (ev.type === "stopped") card.append(el("div", { class: "callout info" }, ev.message), partialView(ev.partial));
        else if (ev.type === "error") card.append(failureView(ev.message, ev.next, question), partialView(ev.partial));
        else if (ev.type === "usage") setUsage(ev.used, ev.limit);
      }
    }
  } catch {
    card.append(failureView("I lost the connection to the server. Anything you approved is listed under What the AI did.", ["Try again"], question));
  } finally {
    clearInterval(tick);
    progress.textContent = `Finished in ${Math.round((Date.now() - started) / 1000)} s`;
    currentRun = null;
    $("ask").disabled = false;
    $("stop").hidden = true;
    loadReports();
  }
}

function failureView(message, next, question) {
  return el("div", { class: "callout warn" }, el("div", {}, message),
    el("div", { class: "row chips" }, (next ?? []).map((n) => el("button", { type: "button", onclick: () => (/try again/i.test(n) ? ask(question) : $("q").focus()) }, n))));
}

// H6.3: what was already found or done is kept and labelled.
function partialView(partial) {
  if (!partial || (!partial.actions.length && !partial.facts.length)) return null;
  return el("div", { class: "small muted" },
    partial.actions.length ? el("div", {}, `Already done: ${partial.actions.join("; ")}.`) : null,
    partial.facts.length ? el("div", {}, "Figures looked up before it stopped (partial): ", partial.facts.map((f) => el("a", { class: "fact", href: f.url ?? "#", target: "_blank", title: f.label }, `${f.label}: ${f.display}`)).flatMap((a) => [a, " "])) : null);
}

// ---------- answers (H1, H2, H7, H8) ----------
const STATUS_WORDS = { answered: "Answer", partial: "Partial answer", not_found: "Not in the data", needs_input: "Needs your input", refused: "Out of scope" };
function answerView(env, runId, question) {
  const box = el("div", { class: "answer" });
  box.append(el("div", { class: "row" },
    el("span", { class: "tag ai" }, env.aiLabel),
    el("span", { class: "tag" }, STATUS_WORDS[env.status] ?? env.status),
    env.confidenceWords ? el("span", { class: "tag" }, env.confidenceWords) : null));

  if (env.missing.length) {
    box.append(el("div", { class: "callout" },
      el("strong", {}, "Missing, so there's no full answer: "),
      env.missing.map((m) => el("div", {}, m.text, m.note ? el("div", { class: "small muted" }, m.note) : null))));
  }
  for (const c of env.conflicts) {
    box.append(el("div", { class: "callout info" },
      el("div", {}, `For ${c.where}, billing says ${c.billing.display} but the CRM says ${c.crm.display}. Which one should I use?`),
      el("div", { class: "small muted" }, `CRM export note: "${c.note}"`),
      c.chosen ? el("div", { class: "small" }, `You chose ${c.chosen === "crm" ? "the CRM" : "billing"} last time.`) : null,
      el("div", { class: "row chips" },
        el("button", { type: "button", onclick: () => choose("billing", question) }, "Use billing"),
        el("button", { type: "button", onclick: () => choose("crm", question) }, "Use CRM"),
        el("a", { href: c.billing.source.url, target: "_blank" }, "Open billing row"),
        el("a", { href: c.crm.source.url, target: "_blank" }, "Open CRM row"))));
  }

  const body = el("div", { class: "answer-body" });
  for (const s of env.segments) {
    if (s.type === "text") body.append(s.text);
    else if (s.type === "gap") body.append(el("span", { class: "gap", title: "This wasn't on record, so it isn't shown" }, s.text));
    else if (s.shared || !s.url) body.append(s.display);
    else body.append(el("a", { class: `fact${s.partial ? " partial" : ""}`, href: s.url, target: "_blank", title: s.label }, s.display));
  }
  box.append(body);

  if (env.sources.length) {
    const chips = env.sources.map((s) => el("a", { href: s.url, target: "_blank" }, `${s.title} · ${s.locator}`));
    const shown = el("span", {}, chips.slice(0, 3));
    const sources = el("div", { class: "sources" }, el("span", { class: "small muted" }, "Based on: "), shown);
    if (chips.length > 3) {
      const more = el("button", { type: "button", class: "link small", onclick: () => { shown.replaceChildren(...chips); more.remove(); } }, `+${chips.length - 3} more`);
      sources.append(more);
    }
    box.append(sources);
  } else if (env.status === "not_found") {
    box.append(el("div", { class: "small muted" }, "Looked in: billing export and CRM export."));
  }

  // H7.3 guided retry, H7.2 feedback with a reason.
  const retry = el("input", { placeholder: "Try again with guidance, e.g. only North" });
  box.append(el("div", { class: "row chips" },
    ["Shorter", "Explain what's missing", "Only billing figures"].map((g) => el("button", { type: "button", onclick: () => ask(`${question} (${g.toLowerCase()})`) }, g)),
    retry, el("button", { type: "button", onclick: () => retry.value.trim() && ask(`${question} (${retry.value.trim()})`) }, "Retry")));
  box.append(feedbackView(runId));
  return box;
}

async function choose(source, question) {
  await api("POST", "/api/prefs", { conflictSource: source });
  ask(`${question} (use the ${source === "crm" ? "CRM" : "billing"} figures where they disagree)`);
}

function feedbackView(runId) {
  const wrap = el("div", { class: "small" });
  const open = el("button", { type: "button", class: "link", onclick: () => { open.remove(); wrap.append(form); } }, "Not right? Tell us why");
  const reasons = { wrong_facts: "Wrong facts", missing_info: "Missing information", wrong_tone: "Wrong tone", not_what_i_asked: "Not what I asked", other: "Something else" };
  let chosen = null;
  const note = el("input", { placeholder: "Optional note" });
  const status = el("span", { class: "muted" });
  const form = el("div", {}, el("div", {}, "What was wrong?"),
    el("div", { class: "row chips" }, Object.entries(reasons).map(([k, v]) => el("button", { type: "button", onclick: (e) => { chosen = k; [...e.target.parentNode.children].forEach((b) => (b.style.fontWeight = "")); e.target.style.fontWeight = "bold"; } }, v))),
    el("div", { class: "row" }, note, el("button", { type: "button", onclick: async () => {
      if (!chosen) { status.textContent = "Pick a reason first."; return; }
      const r = await api("POST", "/api/feedback", { runId, reason: chosen, note: note.value });
      status.textContent = r.ok ? "Thanks. The team reads these on the What the AI did page." : r.data.message;
    } }, "Send feedback"), status));
  wrap.append(open);
  return wrap;
}

// ---------- reversible actions with undo (H5.1) ----------
function actionView(ev) {
  const box = el("div", { class: "callout info" });
  const render = (state) => {
    box.replaceChildren();
    if (ev.kind === "report_saved") {
      if (state === "undone") box.append(`Undone. "${ev.title}" is in Deleted reports. `, el("button", { type: "button", class: "link", onclick: async () => { await api("POST", `/api/reports/${ev.reportId}/restore`); render("done"); loadReports(); } }, "Restore"));
      else box.append("Report saved: ", el("a", { href: `/report.html?id=${ev.reportId}`, target: "_blank" }, ev.title), ". ",
        el("button", { type: "button", class: "link", onclick: async () => { await api("POST", `/api/reports/${ev.reportId}/trash`, { undo: true }); render("undone"); loadReports(); } }, "Undo"));
    } else if (ev.kind === "report_deleted") {
      if (state === "undone") box.append(`Restored "${ev.title}".`);
      else box.append(`Moved "${ev.title}" to Deleted reports. `, el("button", { type: "button", class: "link", onclick: async () => { await api("POST", `/api/reports/${ev.reportId}/restore`); render("undone"); loadReports(); } }, "Undo"));
    }
  };
  render("done");
  return box;
}

// ---------- approval card (H4.2, H4.3, H4.5, H5.1) ----------
function approvalView(initial) {
  const box = el("div", { class: "card" });
  let preview = initial;
  const proposalArgs = initial.proposal.args;
  const recipients = Object.fromEntries(initial.emails.map((e) => [e.to.contactId, e.to]));
  const checked = new Set(proposalArgs.contactIds);
  const greeting = el("select", {}, Object.entries(me.greetings).map(([k, v]) => el("option", { value: k, selected: k === proposalArgs.greeting }, v.replace("{first_name}", "[their first name]"))));
  const closing = el("select", {}, Object.entries(me.closings).map(([k, v]) => el("option", { value: k, selected: k === proposalArgs.closing }, v)));
  const note = el("textarea", { rows: 2, cols: 60, placeholder: "Optional note in your own words. Figures belong in the report." });
  const title = el("h3", {});
  const emailBox = el("div", { class: "email" });
  const problems = el("div", {});
  const consequence = el("p", { class: "small" });
  const sendBtn = el("button", { type: "button" });
  const cancelBtn = el("button", { type: "button" }, "Cancel");
  const people = el("div", {}, Object.values(recipients).map((r) => el("label", { class: "row" },
    el("input", { type: "checkbox", checked: true, onchange: (e) => { e.target.checked ? checked.add(r.contactId) : checked.delete(r.contactId); refresh(); } }),
    `${r.name} <${r.email}>`, r.external ? el("span", { class: "tag ext" }, "outside the company") : null)));
  greeting.onchange = refresh;
  closing.onchange = refresh;
  let t;
  note.oninput = () => { clearTimeout(t); t = setTimeout(refresh, 400); };
  const edits = () => ({ contactIds: [...checked], greeting: greeting.value, closing: closing.value, note: note.value });

  function draw() {
    const n = checked.size;
    title.textContent = `Email this report to ${n} ${n === 1 ? "person" : "people"}?`;
    sendBtn.textContent = `Send to ${n}`;
    sendBtn.disabled = n === 0 || !preview.hash || preview.problems.length > 0;
    const first = preview.emails[0];
    emailBox.replaceChildren(...(first ? [
      el("p", {}, el("strong", {}, "Subject: "), first.subject),
      ...first.lines.map((l) => el("p", { class: l.staff ? "staff" : "" }, l.text)),
      el("p", { class: "small muted" }, "Each person gets their own copy with their own first name. Every sentence except your note comes from a fixed template filled from the records."),
    ] : [el("p", {}, "Nothing to preview.")]));
    problems.replaceChildren(...[
      preview.changedSinceDraft ? el("div", { class: "callout warn" }, "The figures changed since this email was drafted. This preview shows the new figures.") : null,
      ...preview.problems.map((p) => el("div", { class: "callout warn" }, p.message))].filter(Boolean));
    const outside = [...checked].filter((id) => recipients[id]?.external).length;
    consequence.textContent = `This will be sent from the sales dashboard on behalf of ${me.user.name} to ${[...checked].map((id) => recipients[id].name).join(", ") || "nobody"}${outside ? ` (${outside} outside the company)` : ""}. You'll have ${me.sendDelaySeconds} seconds to undo. After that it can't be taken back. (Demo: it goes to a fake outbox; nothing really leaves.)`;
  }
  async function refresh() {
    const r = await api("POST", `/api/proposals/${initial.proposal.id}/preview`, { edits: edits() });
    if (r.ok) preview = r.data;
    draw();
  }
  sendBtn.onclick = async () => {
    sendBtn.disabled = true;
    const r = await api("POST", `/api/proposals/${initial.proposal.id}/approve`, { edits: edits(), previewHash: preview.hash });
    if (!r.ok) {
      if (r.data.error === "changed_since_preview") await refresh();
      problems.prepend(el("div", { class: "callout warn" }, r.data.message));
      sendBtn.disabled = false;
      return;
    }
    box.replaceChildren(scheduledView(r.data));
  };
  cancelBtn.onclick = async () => {
    const r = await api("POST", `/api/proposals/${initial.proposal.id}/cancel`);
    box.replaceChildren(el("div", { class: "callout info" }, r.ok ? "Cancelled. Nothing was sent." : r.data.message));
  };
  box.append(el("span", { class: "tag ai" }, "Drafted with AI from a template"), title,
    el("div", { class: "small muted" }, "Recipients (untick to remove):"), people,
    el("div", { class: "row" }, el("span", { class: "small" }, "Greeting"), greeting, el("span", { class: "small" }, "Closing"), closing),
    el("div", {}, note), problems, emailBox, consequence, el("div", { class: "row" }, sendBtn, cancelBtn));
  draw();
  return box;
}

function scheduledView(share) {
  const box = el("div", { class: "callout info" });
  const undo = el("button", { type: "button", onclick: async () => {
    const r = await api("POST", `/api/shares/${share.id}/undo`);
    clearInterval(timer);
    box.replaceChildren(r.ok ? "Undone. Nothing was sent." : r.data.message);
  } }, "Undo");
  const text = el("span", {});
  box.append(text, " ", undo);
  const timer = setInterval(async () => {
    const left = Math.ceil((share.sendAt - Date.now()) / 1000);
    if (left > 0) { text.textContent = `Sending to ${share.recipients.join(", ")} in ${left} s.`; return; }
    const r = await api("GET", `/api/shares/${share.id}`);
    if (!r.ok || r.data.status === "scheduled") { text.textContent = "Sending…"; return; }
    clearInterval(timer);
    const s = r.data;
    box.className = s.status === "sent" ? "callout info" : "callout warn";
    box.replaceChildren(s.status === "sent" ? `Sent to ${s.recipients.join(", ")} (fake outbox: nothing really left this computer).` : `${s.message} Ask the copilot to prepare it again.`);
  }, 1000);
  text.textContent = `Sending to ${share.recipients.join(", ")} in ${me.sendDelaySeconds} s.`;
  return box;
}

// ---------- reports list (rename = a person's correction that sticks; delete is reversible) ----------
async function loadReports() {
  const r = await api("GET", "/api/reports");
  if (!r.ok) return;
  const live = r.data.filter((x) => !x.trashed);
  const trashed = r.data.filter((x) => x.trashed);
  $("reports").replaceChildren(...[
    live.length ? el("ul", {}, live.map((x) => el("li", {}, el("a", { href: `/report.html?id=${x.id}`, target: "_blank" }, x.title), " ",
      el("span", { class: "tag ai" }, x.createdBy === "ai" ? "AI" : "you"), " ",
      el("button", { type: "button", class: "link small", onclick: async () => { const t = prompt("New title", x.title); if (t !== null) { await api("POST", `/api/reports/${x.id}/rename`, { title: t }); loadReports(); } } }, "Rename"), " ",
      el("button", { type: "button", class: "link small", onclick: async () => { await api("POST", `/api/reports/${x.id}/trash`); loadReports(); } }, "Delete")))) : el("p", { class: "muted small" }, "No reports yet. Ask the copilot to save one."),
    trashed.length ? el("div", { class: "small" }, "Deleted reports (restore any time): ", trashed.map((x) => el("button", { type: "button", class: "link", onclick: async () => { await api("POST", `/api/reports/${x.id}/restore`); loadReports(); } }, `Restore "${x.title}"`))) : null].filter(Boolean));
}

boot();
