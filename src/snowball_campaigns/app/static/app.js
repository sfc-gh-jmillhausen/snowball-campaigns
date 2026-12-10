"use strict";
// Snowball Campaigns front end. Plain JS, no build step.
// Every string from the API goes into the page as text (el() below); email HTML is only
// rendered inside sandboxed iframes, so names or copy can't inject markup or script.

const S = { token: sessionStorage.getItem("sc-token") || "", home: null };
const VARIANT_KEYS = ["default", "leader", "ic", "technical", "business", "leader_technical", "leader_business",
  "ic_technical", "ic_business"];

function takeToken() {
  const m = location.hash.match(/t=([A-Za-z0-9_-]+)(?:&r=([\w/-]+))?/);
  if (m) { S.token = m[1]; sessionStorage.setItem("sc-token", m[1]); history.replaceState(null, "", "#" + (m[2] || "/")); }
}

function kids(list) {
  return list.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false)
    .map((k) => (k instanceof Node ? k : document.createTextNode(String(k))));
}
// Views pass optional parts (null) and lists of elements; skip the nulls and flatten the lists.
const replaceChildrenRaw = Element.prototype.replaceChildren;
Element.prototype.replaceChildren = function (...parts) { return replaceChildrenRaw.apply(this, kids(parts)); };

function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") node.className = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (k === "value") node.value = v;
    else node.setAttribute(k, v === true ? "" : v);
  }
  node.append(...kids(children));
  return node;
}
const $ = (id) => document.getElementById(id);
function frame(html, cls) {
  const f = el("iframe", { class: cls || "", sandbox: "", referrerpolicy: "no-referrer" });
  f.srcdoc = '<!DOCTYPE html><meta charset="utf-8"><style>body{font:14px/1.5 -apple-system,Segoe UI,Arial,sans-serif;margin:14px;color:#1b1b18}</style>' + html;
  return f;
}

async function api(method, path, body) {
  const res = await fetch(path, {
    method, headers: { "X-Session-Token": S.token, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({ error: "Bad response" }));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}
const GET = (p) => api("GET", p);
const POST = (p, b) => api("POST", p, b || {});

function toast(msg, bad) {
  const t = $("toast");
  t.textContent = msg; t.className = "toast" + (bad ? " bad" : "");
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.add("hidden"), bad ? 7000 : 3500);
}
async function run(btn, fn) {
  const label = btn && btn.textContent;
  if (btn) { btn.disabled = true; btn.textContent = "Working..."; }
  try { return await fn(); } catch (e) { toast(e.message, true); throw e; }
  finally { if (btn) { btn.disabled = false; btn.textContent = label; } }
}
async function copy(text, what) {
  try { await navigator.clipboard.writeText(text); toast(`${what || "Prompt"} copied. Paste it into Cortex Code.`); }
  catch { toast("Couldn't copy; select the text and copy it", true); }
}
function modal(...content) { $("modal-body").replaceChildren(...content); $("modal").classList.remove("hidden"); }
function closeModal() { $("modal").classList.add("hidden"); $("modal-body").replaceChildren(); }
$("modal").addEventListener("click", (e) => { if (e.target.id === "modal") closeModal(); });

function stat(value, label) { return el("div", { class: "stat" }, el("b", {}, value), el("span", {}, label)); }
function pill(text, kind) { return el("span", { class: "pill " + (kind || "") }, text); }
function table(cols, rows) {
  return el("table", {}, el("tr", {}, cols.map((c) => el("th", {}, c[0]))),
    rows.map((r) => el("tr", {}, cols.map((c) => el("td", {}, typeof c[1] === "function" ? c[1](r) : r[c[1]] ?? "")))));
}
function promptBox(title, text) {
  return el("div", { class: "panel" }, el("div", { class: "row spread" }, el("h3", {}, title),
    el("button", { onclick: () => copy(text) }, "Copy prompt for Cortex Code")), el("div", { class: "code" }, text));
}

// router -----------------------------------------------------------------------
window.addEventListener("hashchange", route);
async function route() {
  takeToken();
  closeModal();
  const h = location.hash.replace(/^#/, "") || "/";
  document.querySelectorAll("nav a").forEach((a) => a.classList.toggle("active",
    (h === "/" && a.dataset.nav === "home") || h.startsWith("/" + a.dataset.nav) || (h.startsWith("/c/") && a.dataset.nav === "home")));
  const main = $("main");
  if (!S.token) { main.replaceChildren(el("div", { class: "empty" }, "Open the app from the link printed by ", el("span", { class: "kbd" }, "snowball-campaigns app"), ".")); return; }
  main.replaceChildren(el("div", { class: "loading" }, "Loading"));
  try {
    const m = h.match(/^\/c\/([a-z0-9-]+)(?:\/(\w+))?/);
    const acct = h.match(/^\/people\/(001[A-Za-z0-9]{12,15})(?:\/(\w+))?/);
    if (m) await viewCampaign(m[1], m[2] || "overview");
    else if (acct) await viewAccount(acct[1], acct[2] || "chart");
    else if (h.startsWith("/people")) await viewPeople();
    else if (h.startsWith("/results")) await viewResults();
    else if (h.startsWith("/setup")) await viewSetup();
    else await viewHome();
    if (m || h.startsWith("/results") || h.startsWith("/people")) GET("/api/home").then((x) => senderPill(x.sender)).catch(() => {});
  } catch (e) { main.replaceChildren(el("div", { class: "panel" }, el("b", {}, "Couldn't load: "), e.message)); }
}
function senderPill(sender) {
  const p = $("sender-pill");
  if (!sender) { p.textContent = "Sender not set up"; p.className = "pill warn"; return; }
  p.textContent = sender.enabled ? "Sender on" : "Sender paused";
  p.title = sender.pause_reason || "";
  p.className = "pill " + (sender.enabled ? "ok" : "warn");
}

// home -------------------------------------------------------------------------
async function viewHome() {
  const h = await GET("/api/home");
  S.home = h;
  senderPill(h.sender);
  const main = $("main");
  if (!h.has_profile) {
    main.replaceChildren(el("h1", {}, "Welcome to Snowball Campaigns"),
      el("p", { class: "muted" }, "Finish setup first: profile, Gmail sender and test accounts."),
      promptBox("Set up with Cortex Code", "Use the snowball-campaigns-setup skill to set me up."));
    return;
  }
  const name = el("input", { placeholder: "e.g. Holidata LA invite", class: "grow" });
  const type = el("select", {}, ["event", "update", "campaign"].map((t) => el("option", { value: t }, t)));
  const create = el("button", { class: "primary", onclick: () => run(create, async () => {
    if (!name.value.trim()) return toast("Give it a name", true);
    const r = await POST("/api/campaigns", { name: name.value.trim(), type: type.value });
    location.hash = `#/c/${r.id}/overview`;
  }) }, "New campaign");
  const cap = h.profile.limits.daily_cap;
  main.replaceChildren(
    el("div", { class: "row spread" }, el("div", {}, el("h1", {}, `Hi ${(h.profile.name || "").split(" ")[0]}!`),
      el("div", { class: "muted" }, `Book: ${(h.profile.book || []).join(", ")}`)),
      el("button", { onclick: () => copy("Use the snowball-campaigns-ideas skill: what campaign should I send this month?") }, "Get campaign ideas in Cortex Code")),
    el("div", { class: "stats" }, stat(h.campaigns.length, "campaigns"), stat(`${h.sent_24h ?? "?"} / ${cap}`, "emails sent last 24h"),
      stat(h.profile.limits.campaign_gap_days + " days", "between campaigns per person"),
      stat(h.profile.limits.max_followups, "max follow-ups")),
    h.sender_error ? el("div", { class: "panel" }, pill("Sender", "bad"), " ", h.sender_error, " ", el("a", { href: "#/setup" }, "Check setup")) : null,
    el("div", { class: "panel" }, el("div", { class: "row" }, name, type, create)),
    h.campaigns.length ? el("div", { class: "grid" }, h.campaigns.map(campaignCard))
      : el("div", { class: "empty" }, "No campaigns yet. Create one above, or ask Cortex Code for ideas."));
}
function campaignCard(c) {
  const steps = c.steps || {};
  const sent = Object.values(steps).reduce((a, s) => a + (s.sent || 0), 0);
  return el("div", { class: "card link", onclick: () => (location.hash = `#/c/${c.id}/overview`) },
    el("div", { class: "row spread" }, el("h3", {}, c.name), pill(c.type, "info")),
    el("div", { class: "muted small" }, c.id),
    el("div", { class: "stats" }, stat(c.people, "people"), stat(sent, "emails sent"), stat(c.replied ?? 0, "replies")),
    c.funnel ? funnel(c.funnel) : null);
}
function funnel(stages) {
  const max = Math.max(1, ...stages.map((s) => s.count));
  return el("div", { class: "funnel" }, stages.map((s) => el("div", { class: "funnel-row", title: `${s.name}: ${s.count}` },
    el("span", { class: "small muted" }, s.name), el("span", { class: "funnel-bar" }, el("i", { style: `width:${Math.round((100 * s.count) / max)}%` })),
    el("span", { class: "small" }, s.count))));
}

// campaign ---------------------------------------------------------------------
const TABS = [["overview", "Overview"], ["board", "Board"], ["audience", "Audience"], ["emails", "Emails"], ["tests", "Tests"], ["send", "Send"], ["replies", "Replies"]];
async function viewCampaign(id, tab) {
  const d = await GET(`/api/campaigns/${id}`);
  const s = d.spec;
  const views = { overview: tabOverview, board: tabBoard, audience: tabAudience, emails: tabEmails, tests: tabTests, send: tabSend, replies: tabReplies };
  const body = el("div", {});
  $("main").replaceChildren(
    el("div", { class: "row spread" }, el("div", {}, el("a", { href: "#/", class: "small" }, "All campaigns"),
      el("h1", {}, s.name), el("div", { class: "muted" }, `${s.type} | ${s.id}`)),
      el("div", { class: "row" }, d.imported ? pill("Imported", "warn") : null, pill(`${d.audience ? d.audience.included.length : 0} people`, "info"),
        pill(`${d.status.replied || 0} replies`, d.status.replied ? "ok" : ""))),
    el("div", { class: "next" }, el("b", {}, "Next: "), d.next),
    el("div", { class: "tabs" }, TABS.map(([k, label]) => el("a", { href: `#/c/${id}/${k}`, class: k === tab ? "active" : "" }, label))),
    body);
  await (views[tab] || tabOverview)(d, body);
}
const reload = () => route();

function tabOverview(d, body) {
  const s = d.spec, a = s.audience;
  const f = (k, v, ph) => el("input", { value: v || "", placeholder: ph || "", "data-k": k, class: "grow" });
  const theme = el("textarea", { placeholder: "What this is and why now (one or two lines)" }, s.theme || "");
  const cta = f("cta", s.cta, "Register / reply / grab 15 minutes");
  const links = el("textarea", { placeholder: "One per line: Label | https://..." },
    (s.links || []).map((l) => `${l.label} | ${l.url}`).join("\n"));
  const ev = s.event || {};
  const evName = f("ev", ev.name, "Event name"), evDate = el("input", { type: "date", value: ev.date || "" }), evUrl = f("evu", ev.url, "https://...");
  const owners = f("owners", (a.owners || []).join("; "), "Account owners, separated by ;");
  const box = (label, checked) => { const i = el("input", { type: "checkbox" }); i.checked = checked; return [i, el("span", { class: "check" }, i, label)]; };
  const [cust, custL] = box("Customers", a.segments.includes("customer"));
  const [pros, prosL] = box("Prospects (churned, inactive, suspect)", a.segments.includes("prospect"));
  const [leads, leadsL] = box("Include Salesforce leads", !!a.include_leads);
  const [ic, icL] = box("ICs", a.tiers.includes("ic"));
  const [ld, ldL] = box("Leaders (Manager and up)", a.tiers.includes("leader"));
  const [tech, techL] = box("Technical", a.sides.includes("technical"));
  const [biz, bizL] = box("Business", a.sides.includes("business"));
  const per = el("input", { type: "number", min: 1, max: d.limits.max_per_account, value: a.max_per_account || d.limits.max_per_account, style: "width:90px" });
  const save = el("button", { class: "primary", onclick: () => run(save, async () => {
    const patch = {
      theme: theme.value.trim(), cta: cta.value.trim(),
      links: links.value.split("\n").map((l) => l.split("|").map((x) => x.trim())).filter((x) => x[0] && x[1]).map(([label, url]) => ({ label, url })),
      audience: { owners: owners.value.split(";").map((x) => x.trim()).filter(Boolean),
        segments: [cust.checked && "customer", pros.checked && "prospect"].filter(Boolean), include_leads: leads.checked,
        tiers: [ic.checked && "ic", ld.checked && "leader"].filter(Boolean), sides: [tech.checked && "technical", biz.checked && "business"].filter(Boolean),
        max_per_account: Number(per.value) },
    };
    if (s.type === "event") patch.event = { name: evName.value.trim(), date: evDate.value, url: evUrl.value.trim() };
    const r = await POST(`/api/campaigns/${s.id}/save`, { patch });
    toast(r.problems.length ? "Saved. Still to do: " + r.problems.join("; ") : "Saved");
    reload();
  }) }, "Save");
  const steps = Object.entries(d.status.steps).map(([n, st]) => el("div", { class: "step" },
    el("h3", {}, n === "1" ? "First email" : `Follow-up ${n - 1}`, pill(`${st.sent} sent`, st.sent ? "ok" : "")),
    st.queued ? el("div", { class: "small" }, `${st.queued} queued`) : null,
    d.status.followups[n] ? el("div", { class: "small muted" }, `${d.status.followups[n].ready_now} ready now`) : null));
  const im = d.imported;
  body.replaceChildren(
    el("div", { class: "steps" }, steps),
    im ? el("div", { class: "panel" }, el("h3", {}, "Imported from your sent history"),
      el("p", { class: "muted" }, `${im.people} people, first sent ${im.first_sent.slice(0, 10)}. ` +
        `${im.steps_sent === 1 ? "The first email" : `The first email and ${im.steps_sent - 1} follow-up(s)`} went out before this kit; ` +
        "they're locked. New follow-ups reply in each person's original thread."),
      el("div", { class: "small" }, "Subjects: ", im.subjects.join(" | "))) : null,
    el("h2", {}, "Campaign"),
    el("div", { class: "panel" }, el("label", {}, "Theme"), theme, el("label", {}, "Call to action"), el("div", { class: "row" }, cta),
      el("label", {}, "Links (max 3 in an email, public https pages)"), links,
      s.type === "event" ? el("div", {}, el("label", {}, "Event"), el("div", { class: "row" }, evName, evDate, evUrl)) : null),
    im ? null : el("h2", {}, "Audience"),
    im ? null : el("div", { class: "panel" }, el("label", {}, "Books (Salesforce account owners)"), el("div", { class: "row" }, owners),
      el("label", {}, "Accounts"), custL, prosL, leadsL, el("label", {}, "Seniority"), icL, ldL, el("label", {}, "Side"), techL, bizL,
      el("label", {}, "People per account (leaders first)"), per,
      el("p", { class: "small muted" }, "Changing the audience means reloading it on the Audience tab.")),
    el("div", { class: "row" }, save),
    el("h2", {}, "Limits on your account"),
    el("div", { class: "muted" }, `One campaign per person per ${d.limits.campaign_gap_days} days. Up to ${d.limits.max_followups} follow-ups, ` +
      `${d.limits.followup_gap_business_days}+ business days apart. ${d.limits.daily_cap} emails a day, weekdays 9 to 5. ` +
      `Tests: ${d.required_tests.join(", ")}.`));
}

function tabAudience(d, body) {
  const id = d.spec.id, im = !!d.imported;
  const file = el("input", { placeholder: "/Users/you/.snowflake/cortex/cache/tool_outputs/.../query_001.json", class: "grow" });
  const load = el("button", { class: "primary", onclick: () => run(load, async () => {
    const r = await POST(`/api/campaigns/${id}/${im ? "import-load" : "audience-load"}`, { file: file.value.trim() });
    toast(`${r.included} in, ${r.excluded} left out`); reload();
  }) }, "Load result file");
  const showSql = el("button", { onclick: () => run(showSql, async () => {
    const r = await GET(`/api/campaigns/${id}/${im ? "import-sql" : "audience-sql"}`);
    modal(el("h2", {}, im ? "People lookup SQL" : "Audience SQL"), el("p", { class: "muted" }, "Run with the Snowflake SQL tool on Snowhouse. The pad column makes it save the result to a file."),
      el("div", { class: "code" }, r.sql), el("div", { class: "row" }, el("button", { onclick: () => copy(r.sql, "SQL") }, "Copy SQL"), el("button", { onclick: closeModal }, "Close")));
  }) }, "Show SQL");
  const prompt = im
    ? `Use the snowball-campaigns-build skill to refresh the imported people for campaign ${id}: run \`snowball-campaigns import-sql ${id}\` with the Snowflake SQL tool, then \`snowball-campaigns import-load ${id} <result file>\`.`
    : `Use the snowball-campaigns-build skill to load the audience for campaign ${id}: run \`snowball-campaigns audience-sql ${id} --pad\` with the Snowflake SQL tool and give me the result file path.`;
  const loader = el("div", { class: "panel" },
    el("h3", {}, im ? "Refresh people from Snowhouse" : d.audience ? "Reload the audience" : "Load the audience"),
    el("p", { class: "muted" }, im ? "Same people who got the original emails, with current Salesforce data. Re-checks opt-outs before any follow-up."
      : "Cortex Code runs the query on Snowhouse with your login and tells you where it saved the result. Paste that file path here."),
    el("div", { class: "row" }, el("button", { onclick: () => copy(prompt) }, "Copy prompt for Cortex Code"), showSql),
    el("label", {}, "Result file"), el("div", { class: "row" }, file, load));
  if (!d.audience) { body.replaceChildren(loader); return; }
  const a = d.audience;
  const verifyBtn = el("button", { class: "primary", disabled: a.unverified === 0, onclick: () => {
    if (!confirm(`Check ${a.unverified} addresses with ZeroBounce? That spends up to ${a.unverified} credits.`)) return;
    run(verifyBtn, async () => { const r = await POST(`/api/campaigns/${id}/verify`); toast(`${r.kept} kept, ${r.dropped} dropped`); reload(); });
  } }, a.unverified ? `Verify ${a.unverified} with ZeroBounce` : "All verified");
  const q = el("input", { placeholder: "Filter people", class: "grow" });
  const rows = el("div", {});
  const draw = () => {
    const t = q.value.toLowerCase();
    const list = a.included.filter((p) => !t || [p.first, p.last, p.title, p.account, p.variant].join(" ").toLowerCase().includes(t));
    rows.replaceChildren(table([["Name", (p) => `${p.first} ${p.last || ""}`], ["Title", "title"], ["Account", "account"],
      ["Version", "variant"], ["Type", "type"], ["ZeroBounce", (p) => p.zerobounce ? pill(p.zerobounce, "ok") : pill("not checked", "warn")]], list.slice(0, 300)),
      list.length > 300 ? el("p", { class: "muted small" }, `Showing 300 of ${list.length}`) : null);
  };
  q.addEventListener("input", draw); draw();
  body.replaceChildren(
    el("div", { class: "stats" }, stat(a.included.length, "people in"), stat(new Set(a.included.map((p) => p.account_id)).size, "accounts"),
      stat(a.excluded, "left out"), stat(a.unverified, "not yet verified"), stat(a.source_rows, "rows from Snowhouse")),
    el("div", { class: "row" }, verifyBtn, el("span", { class: "muted small" }, `Loaded ${a.loaded_at.replace("T", " ").slice(0, 16)} UTC. Reload before sending if it's more than 3 days old.`)),
    a.warnings.length ? el("div", { class: "panel" }, el("h3", {}, "Heads-ups"), el("ul", {}, a.warnings.map((w) => el("li", {}, w)))) : null,
    el("h2", {}, "Who was left out and why"),
    table([["Reason", 0], ["People", 1]], Object.entries(a.excluded_by_reason)),
    el("h2", {}, "Who's in"), el("div", { class: "row" }, q), rows, loader);
}

function tabEmails(d, body) {
  const s = d.spec;
  const variants = JSON.parse(JSON.stringify(s.variants || {}));
  const followups = JSON.parse(JSON.stringify(s.followups || []));
  const byKey = {};
  d.emails.forEach((e) => (byKey[`${e.step}:${e.variant}`] = e));
  const paras = (v) => (v.paragraphs || []).join("\n\n");
  const toParas = (t) => t.split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean);
  const save = el("button", { class: "primary", onclick: () => run(save, async () => {
    const r = await POST(`/api/campaigns/${s.id}/save`, { patch: { variants, followups } });
    const errors = Object.values(r.lint).flat().filter((x) => x.level === "error").length;
    toast(errors ? `Saved with ${errors} lint error(s) to fix` : "Saved. Tests on changed copy reset."); reload();
  }) }, "Save emails");
  const cards = Object.keys(variants).map((key) => {
    const v = variants[key], e = byKey[`1:${key}`] || {};
    if (v.locked) return el("div", { class: "card" },
      el("h3", {}, "First email ", pill("Sent before import", "ok"), " ", pill(`${e.people || 0} sent`, "info")),
      el("div", { class: "subject" }, e.subject || v.subject), el("p", { class: "muted small" }, v.paragraphs.join(" ")));
    const subj = el("input", { value: v.subject || "", class: "grow", oninput: (ev) => (v.subject = ev.target.value) });
    const text = el("textarea", { oninput: (ev) => (v.paragraphs = toParas(ev.target.value)) }, paras(v));
    const why = el("input", { value: v.why || "", class: "grow", placeholder: "Who this is for", oninput: (ev) => (v.why = ev.target.value) });
    return el("div", { class: "card" },
      el("div", { class: "row spread" }, el("h3", {}, key.replace("_", " "), " ", pill(`${e.people || 0} people`, "info")),
        el("button", { class: "danger", onclick: () => { if (confirm(`Remove version ${key}?`)) { delete variants[key]; save.click(); } } }, "Remove")),
      el("div", { class: "email" },
        el("div", {}, el("label", {}, "Subject"), el("div", { class: "row" }, subj),
          el("label", {}, "Body (blank line between paragraphs; {account} = their company)"), text,
          el("label", {}, "Why (shown in the readout)"), el("div", { class: "row" }, why), lintList(e.lint)),
        el("div", {}, el("label", {}, `Exact email for ${e.sample || "a sample person"}`), el("div", { class: "subject" }, e.subject || ""), frame(e.html || ""))));
  });
  const addKey = el("select", {}, VARIANT_KEYS.filter((k) => !variants[k]).map((k) => el("option", { value: k }, k)));
  const add = el("button", { onclick: () => { variants[addKey.value] = { subject: "", paragraphs: [], why: "" }; save.click(); } }, "Add version");
  const fups = followups.map((f, i) => {
    const v = f.variants.default || Object.values(f.variants)[0] || (f.variants.default = { paragraphs: [] });
    const e = byKey[`${i + 2}:${Object.keys(variants)[0]}`] || {};
    if (f.locked) return el("div", { class: "card" },
      el("h3", {}, `Follow-up ${i + 1} `, pill("Sent before import", "ok"), " ", pill(`${e.people || 0} sent`, "info")),
      el("p", { class: "muted small" }, v.paragraphs.join(" ")));
    const days = el("input", { type: "number", min: d.limits.followup_gap_business_days, value: f.after_business_days, style: "width:80px",
      oninput: (ev) => (f.after_business_days = Number(ev.target.value)) });
    return el("div", { class: "card" },
      el("div", { class: "row spread" }, el("h3", {}, `Follow-up ${i + 1}`),
        el("button", { class: "danger", onclick: () => { followups.splice(i, 1); save.click(); } }, "Remove")),
      el("div", { class: "email" },
        el("div", {}, el("label", {}, "Business days after the previous email"), days,
          el("label", {}, "Body (same thread, Re: subject; only to people with no reply)"),
          el("textarea", { oninput: (ev) => (v.paragraphs = toParas(ev.target.value)) }, paras(v)), lintList(e.lint)),
        el("div", {}, el("label", {}, "Exact email"), el("div", { class: "subject" }, e.subject || ""), frame(e.html || ""))));
  });
  const addF = el("button", { disabled: followups.length >= d.limits.max_followups, onclick: () => {
    followups.push({ after_business_days: d.limits.followup_gap_business_days, variants: { default: { paragraphs: [] } } }); save.click();
  } }, followups.length >= d.limits.max_followups ? `Max ${d.limits.max_followups} follow-ups` : "Add follow-up");
  body.replaceChildren(
    el("div", { class: "row spread" }, el("div", { class: "row" }, save, d.imported ? null : addKey, d.imported ? null : add),
      el("button", { onclick: () => copy(`Use the snowball-campaigns-build skill to draft the email versions and follow-ups for campaign ${s.id} in my voice.`) }, "Draft with Cortex Code")),
    el("p", { class: "muted small" }, "The greeting, your sign-off, campaign links and the unsubscribe footer are added for you."),
    cards.length ? cards : el("div", { class: "empty" }, "No versions yet. Add one, or draft them with Cortex Code."),
    el("h2", {}, "Follow-ups"), fups, el("div", { class: "row" }, addF));
}
function lintList(items) {
  if (!items || !items.length) return el("div", { class: "small", style: "margin-top:8px" }, pill("Lint clean", "ok"));
  return el("ul", { class: "lint" }, items.map((x) => el("li", { class: x.level }, x.message)));
}

function tabTests(d, body) {
  const id = d.spec.id, pend = d.pending_tests || {};
  const mt = d.thresholds.mail_tester, gl = d.thresholds.glockapps;
  const startTest = (btn, e, kind) => run(btn, async () => {
    const r = await POST(`/api/campaigns/${id}/test`, { step: e.step, variant: e.variant, kind });
    if (r.lint_passed === false) return toast("Fix the lint errors on the Emails tab first", true);
    await sendFlow(id, r.test_batch, { test: true, note: `${r.recipients} test inbox(es). Results take a few minutes.` });
  });
  const check = (btn, e, kind) => run(btn, async () => {
    const r = await POST(`/api/campaigns/${id}/test-result`, { step: e.step, variant: e.variant, kind });
    toast(r.ready ? (r.passed ? "Passed" : "Below the bar; adjust the copy and retest") : r.detail, r.ready && !r.passed); if (r.ready) reload();
  });
  const cell = (e, kind, value, ok) => {
    const k = `${e.step}:${e.variant}:${kind}`;
    const start = el("button", { onclick: (ev) => startTest(ev.target, e, kind) }, value === null || value === undefined ? "Run" : "Rerun");
    const chk = pend[k] ? el("button", { onclick: (ev) => check(ev.target, e, kind) }, "Check result") : null;
    return el("div", { class: "row" }, value === null || value === undefined ? pill("not run") : pill(kind === "glockapps" ? `${Math.round(value * 100)}% inbox` : `${value}/10`, ok ? "ok" : "bad"), start, chk);
  };
  const rows = d.emails.filter((e) => !e.locked).map((e) => ({ ...e, label: `${e.step === 1 ? "First email" : "Follow-up " + (e.step - 1)} / ${e.variant}` }));
  body.replaceChildren(
    el("p", { class: "muted" }, `Every version needs lint + mail-tester ${mt}/10. Each step needs one GlockApps test at ${Math.round(gl * 100)}%+ inbox. ` +
      "Results are tied to the exact copy; editing resets them. Versions with identical emails share results."),
    table([["Step / version", "label"], ["Lint", (e) => e.tests.lint === undefined || e.tests.lint === null ? (e.lint.some((x) => x.level === "error") ? pill("errors", "bad") : pill("clean", "ok")) : pill(e.tests.lint ? "pass" : "fail", e.tests.lint ? "ok" : "bad")],
      ["mail-tester", (e) => cell(e, "mail-tester", e.tests.mail_tester, e.tests.mail_tester >= mt)],
      ["GlockApps", (e) => cell(e, "glockapps", e.tests.glockapps, e.tests.glockapps >= gl)],
      ["Gate", (e) => e.gate.length ? el("div", { class: "small" }, e.gate.map((g) => el("div", {}, g.replace(/^step \d+ \w+: /, "")))) : pill("clear", "ok")]], rows));
}

async function tabSend(d, body) {
  const id = d.spec.id;
  let sender = null;
  try { sender = await GET("/api/home").then((h) => (senderPill(h.sender), h.sender)); } catch { /* shown below */ }
  const ctl = (label, path, cls, ask) => {
    const b = el("button", { class: cls || "", onclick: () => { if (ask && !confirm(ask)) return; run(b, async () => { await POST(path); toast(label + ": done"); reload(); }); } }, label);
    return b;
  };
  const steps = Object.entries(d.status.steps).map(([n, st]) => {
    const out = el("div", {});
    const build = el("button", { class: "primary", onclick: () => run(build, async () => {
      const r = await POST(`/api/campaigns/${id}/batch`, { step: Number(n) });
      const held = Object.entries(r.held_by_reason || {});
      out.replaceChildren(
        r.blocked ? el("div", { class: "panel" }, pill("Blocked", "bad"), el("ul", {}, r.problems.map((p) => el("li", {}, p)))) : null,
        r.batch ? el("div", { class: "panel" }, pill(`${r.messages} ready`, "ok"), r.left_for_next_wave ? ` ${r.left_for_next_wave} more next wave (daily cap)` : "",
          " ", el("button", { class: "go", onclick: () => sendFlow(id, r.batch, {}) }, "Review and approve")) : null,
        !r.blocked && !r.batch ? el("div", { class: "panel" }, "Nobody ready for this step right now.") : null,
        held.length ? table([["Held", 0], ["People", 1]], held) : null);
    }) }, `Build ${n === "1" ? "first email" : "follow-up " + (n - 1)} batch`);
    const f = d.status.followups[n];
    if (Number(n) <= (d.locked_steps || 0)) return el("div", { class: "step" },
      el("h3", {}, n === "1" ? "First email" : `Follow-up ${n - 1}`, pill(`${st.sent} sent`, st.sent ? "ok" : "")),
      el("div", { class: "small muted" }, "Sent before import"));
    return el("div", { class: "step" },
      el("h3", {}, n === "1" ? "First email" : `Follow-up ${n - 1}`, pill(`${st.sent} sent`, st.sent ? "ok" : "")),
      f ? el("div", { class: "small muted" }, `${f.ready_now} ready now`, Object.keys(f.held).length ? ` | held: ${Object.entries(f.held).map(([k, v]) => `${k} ${v}`).join(", ")}` : "") : null,
      el("div", { style: "margin-top:8px" }, build), out);
  });
  body.replaceChildren(
    el("div", { class: "panel" }, el("div", { class: "row spread" },
      el("div", {}, el("b", {}, "Sender: "), sender ? (sender.enabled ? "on (sends approved mail 9 to 5 weekdays)" : `paused${sender.pause_reason ? " (" + sender.pause_reason + ")" : ""}`) : "not reachable"),
      el("div", { class: "row" }, ctl("Check inbox", "/api/sync"), ctl("Pause", "/api/pause", "danger"),
        ctl("Resume", "/api/resume", "", "Resume sending every approved message in your queue, 9 to 5 weekdays?")))),
    el("div", { class: "steps" }, steps),
    el("h2", {}, "Recent batch files"),
    d.batches.length ? table([["File", "name"], ["Messages", "messages"], ["Created (UTC)", (b) => b.created.replace("T", " ")]], d.batches) : el("p", { class: "muted" }, "None yet."));
}

async function sendFlow(id, path, opts) {
  modal(el("div", { class: "loading" }, "Preparing the batch in safe-email-send"));
  let prep, pv;
  try {
    prep = await POST(`/api/campaigns/${id}/prepare`, { path });
    pv = await POST("/api/preview", { batch_id: prep.batch_id });
  } catch (e) { modal(el("h2", {}, "Couldn't prepare"), el("p", {}, e.message), el("button", { onclick: closeModal }, "Close")); return; }
  const msgs = pv.messages, seen = new Map();
  msgs.forEach((m) => { if (!seen.has(m.subject + "|" + m.html.length)) seen.set(m.subject + "|" + m.html.length, m); });
  const samples = [...seen.values()].slice(0, 6);
  const status = el("div", {});
  const approve = el("button", { class: "go", onclick: () => {
    if (!confirm(`Approve ${msgs.length} email(s) exactly as shown?`)) return;
    run(approve, async () => {
      await POST("/api/approve", { batch_id: pv.batch_id, digest: pv.digest });
      approve.remove(); cancel.remove();
      status.replaceChildren(el("div", { class: "panel" }, pill("Approved", "ok"), " Now send it:",
        el("div", { class: "row", style: "margin-top:8px" },
          el("button", { class: "primary", onclick: (ev) => { if (!confirm("Send now? This sends every approved message in your queue, ignoring the 9-5 window.")) return;
            run(ev.target, async () => { const r = await POST("/api/send-now"); toast(`Sender: ${JSON.stringify(r).slice(0, 160)}`); }); } }, "Send now"),
          opts.test ? null : el("button", { onclick: (ev) => run(ev.target, async () => { await POST("/api/resume"); toast("Queued; sends 9 to 5 weekdays while your laptop is awake"); }) }, "Send 9 to 5 via the worker"),
          el("button", { onclick: () => { closeModal(); reload(); } }, "Done"))));
    });
  } }, `Approve ${msgs.length} email(s)`);
  const cancel = el("button", { class: "danger", onclick: () => run(cancel, async () => { await POST("/api/cancel", { batch_id: pv.batch_id }); toast("Batch cancelled"); closeModal(); }) }, "Cancel batch");
  modal(
    el("div", { class: "row spread" }, el("h2", { style: "margin-top:0" }, opts.test ? "Review the test send" : "Review before approving"), el("button", { onclick: closeModal }, "Close")),
    opts.note ? el("p", { class: "muted" }, opts.note) : null,
    pv.config_matches ? null : el("div", { class: "panel" }, pill("Sender settings changed since prepare; cancel and rebuild", "bad")),
    el("div", { class: "stats" }, stat(msgs.length, "emails"), stat(pv.policy.max_24h, "max per 24h"), stat(pv.policy.hours, "send window"),
      stat(new Date(pv.expires_at * 1000).toLocaleString(), "approval expires")),
    el("h3", {}, "Recipients"),
    el("div", { class: "code", style: "max-height:120px" }, msgs.map((m) => m.to).join(", ")),
    el("h3", { style: "margin-top:16px" }, `Exact emails (${samples.length} distinct shown, signature included)`),
    samples.map((m) => el("div", { class: "panel" }, el("div", { class: "small muted" }, `To ${m.to}`), el("div", { class: "subject" }, m.subject), frame(m.html))),
    el("p", { class: "small muted" }, `Digest ${pv.digest.slice(0, 16)}...`),
    el("div", { class: "row" }, approve, cancel), status);
}

async function tabReplies(d, body) {
  const id = d.spec.id;
  const rows = await GET(`/api/campaigns/${id}/replies`);
  const label = { REPLY_CANDIDATE: ["Reply", "ok"], REPLY_REVIEW: ["Reply (check)", "warn"], AUTO_REPLY: ["Auto-reply", ""], BOUNCE_CANDIDATE: ["Bounce", "bad"] };
  const act = (r) => el("div", { class: "row" },
    r.do_not_email ? pill("Do not email", "bad") : el("button", { class: "danger", onclick: (ev) => {
      if (!confirm(`Unsubscribe ${r.email}? They'll never get another email from you.`)) return;
      run(ev.target, async () => { await POST("/api/unsubscribe", { email: r.email }); reload(); }); } }, "Unsubscribe"),
    ["meeting", "registered", "opportunity"].map((k) => el("button", { onclick: (ev) => run(ev.target, async () => {
      await POST(`/api/campaigns/${id}/outcome`, { email: r.email, kind: k }); toast(`Logged ${k}`); }) }, `+ ${k}`)));
  const sync = el("button", { onclick: () => run(sync, async () => { await POST("/api/sync"); reload(); }) }, "Check inbox");
  body.replaceChildren(
    el("div", { class: "row spread" }, el("p", { class: "muted" }, "Read replies in Gmail. A reply pauses that person automatically; follow up by hand."), sync),
    rows.length ? table([["When (UTC)", (r) => r.at.replace("T", " ")], ["Who", (r) => `${r.name || r.email}`], ["Account", "account"],
      ["What", (r) => pill(...(label[r.event] || [r.event]))], ["", act]], rows) : el("div", { class: "empty" }, "No replies yet."),
    el("p", { class: "small muted" }, 'Unsubscribe-button requests arrive in your inbox as emails titled "unsubscribe" and are not threaded. Unsubscribe those senders here or with Cortex Code.'));
}

// results ----------------------------------------------------------------------
async function viewResults() {
  const r = await POST("/api/results", {});
  const t = r.totals || {};
  const file = el("input", { placeholder: "Opps result file (.json)", class: "grow" });
  const win = el("input", { placeholder: "Window, e.g. since 2026-12-01" });
  const loadOpps = el("button", { class: "primary", onclick: () => run(loadOpps, async () => {
    await POST("/api/results", { opps_file: file.value.trim(), window: win.value.trim() }); reload(); }) }, "Add opportunities");
  const sqlBtn = el("button", { onclick: () => run(sqlBtn, async () => {
    const o = await GET("/api/opps-sql"); win.value = o.window;
    modal(el("h2", {}, "Opportunities at accounts you emailed"), el("div", { class: "code" }, o.sql),
      el("div", { class: "row" }, el("button", { onclick: () => copy("Run this with the Snowflake SQL tool on Snowhouse and give me the result file path:\n" + o.sql) }, "Copy prompt for Cortex Code"),
        el("button", { onclick: closeModal }, "Close")));
  }) }, "Get the opps query");
  const rate = t.people ? Math.round((100 * t.replied) / t.people) + "%" : "0%";
  $("main").replaceChildren(el("h1", {}, "Results"),
    el("div", { class: "stats" }, stat(t.people || 0, "people emailed"), stat(rate, "reply rate"), stat(t.replied || 0, "replies"),
      stat(t.meetings || 0, "meetings"), stat(t.registered || 0, "registrations"), stat(t.bounced || 0, "bounces"),
      r.opps ? stat(r.opps.opps, "opps at emailed accounts") : null),
    el("div", { class: "panel" }, el("h3", {}, "Opportunities"), el("p", { class: "muted small" }, "Created after the first email at accounts you emailed. Correlation, not attribution."),
      el("div", { class: "row" }, sqlBtn, file, win, loadOpps)),
    el("h2", {}, "Report"), el("p", { class: "muted small" }, `Saved at ${r.report}. Share only what your manager needs.`),
    frame(r.html.replace(/^<!DOCTYPE html>/, ""), "frame tall"));
}

// setup ------------------------------------------------------------------------
async function viewSetup() {
  const [doc, h] = await Promise.all([GET("/api/doctor").catch((e) => ({ error: e.message, checks: [] })), GET("/api/home")]);
  senderPill(h.sender);
  $("main").replaceChildren(el("h1", {}, "Setup"),
    doc.error ? el("div", { class: "panel" }, doc.error) : el("div", { class: "row" }, pill(doc.ok ? "Ready to send" : "Not ready yet", doc.ok ? "ok" : "warn"), el("span", { class: "muted small" }, `v${doc.version}`)),
    table([["Check", "check"], ["", (c) => pill(c.ok ? "ok" : "fix", c.ok ? "ok" : "bad")],
      ["How to fix", (c) => c.fix ? el("div", { class: "row" }, el("span", { class: "kbd" }, c.fix), el("button", { onclick: () => copy(c.fix, "Command") }, "Copy")) : ""]], doc.checks),
    el("p", { class: "muted small" }, "When a password or key is needed, Cortex Code opens a small Mac window to paste it into. Never paste one in a chat."),
    promptBox("Finish setup with Cortex Code", "Use the snowball-campaigns-setup skill to finish my setup."),
    h.has_profile ? el("div", { class: "panel" }, el("h3", {}, "Daily send limit"),
      el("div", { class: "row" },
        el("input", { id: "cap", type: "number", min: 1, max: 1000, value: h.profile.limits.daily_cap }),
        el("span", { class: "muted small" }, "emails per 24h (max 1000)"),
        el("button", { onclick: async () => { try { await POST("/api/daily-cap", { daily_cap: $("cap").value }); toast("Daily limit saved"); viewSetup(); } catch (e) { toast(e.message, true); } } }, "Save"))) : null,
    h.has_profile ? el("div", { class: "panel" }, el("h3", {}, "Profile"),
      el("div", {}, `${h.profile.name} (${h.profile.email}), ${h.profile.role}`), el("div", { class: "muted" }, `Book: ${(h.profile.book || []).join(", ")}`)) : null);
}

route();
