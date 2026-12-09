"use strict";
// People: your book's accounts, each with an org chart and a directory. Plain JS, uses app.js helpers
// (el, GET, POST, pill, table, toast, run, modal, copy). Names and titles go in as text only.

const ORG = { NODE_W: 216, NODE_H: 72, H_GAP: 28, V_GAP: 56, STACK_GAP: 10, INDENT: 22 };
const LEVEL_COLORS = ["#29b5e8", "#7d44cf", "#11567f", "#a3a29d"];
const LI_LABEL = { NONE: "Not connected", PENDING: "Pending", CONNECTED: "Connected" };
let P = null; // state of the open account

function liDot(status) {
  if (status === "CONNECTED") return el("span", { class: "li-dot on", title: "Connected on LinkedIn" }, "in");
  if (status === "PENDING") return el("span", { class: "li-dot pending", title: "LinkedIn request pending" }, "in");
  return null;
}
function liSearch(p) {
  const q = encodeURIComponent(`${p.name} ${p.account || ""}`.trim());
  return `https://www.linkedin.com/search/results/people/?keywords=${q}`;
}
const safeLink = (url) => (/^https:\/\/([a-z]{2,3}\.)?linkedin\.com\//.test(url || "") ? url : null);

// account list -----------------------------------------------------------------
async function viewPeople() {
  const r = await GET("/api/people");
  const main = $("main");
  const file = el("input", { placeholder: "/Users/you/.snowflake/cortex/cache/tool_outputs/.../query_001.json", class: "grow" });
  const load = el("button", { class: "primary", onclick: () => run(load, async () => {
    const x = await POST("/api/people/load", { file: file.value.trim() });
    toast(`${x.people} people at ${x.accounts} accounts`); reload();
  }) }, "Load result file");
  const showSql = el("button", { onclick: () => run(showSql, async () => {
    const x = await GET("/api/people/sql");
    modal(el("h2", {}, "Your book: Manager and up"), el("p", { class: "muted" }, "Run with the Snowflake SQL tool on Snowhouse. The pad column makes it save the result to a file."),
      el("div", { class: "code" }, x.sql), el("div", { class: "row" }, el("button", { onclick: () => copy(x.sql, "SQL") }, "Copy SQL"), el("button", { onclick: closeModal }, "Close")));
  }) }, "Show SQL");
  const loader = el("div", { class: "panel" },
    el("h3", {}, r.loaded ? "Refresh your book" : "Load your book"),
    el("p", { class: "muted" }, "Pulls Manager-and-up people at every account you own from Snowhouse. Cortex Code runs it and tells you where it saved the result."),
    el("div", { class: "row" }, el("button", { onclick: () => copy("Use the snowball-campaigns-people skill to refresh my book: run `snowball-campaigns people-sql` with the Snowflake SQL tool, then `snowball-campaigns people-load <result file>`.") }, "Copy prompt for Cortex Code"), showSql),
    el("label", {}, "Result file"), el("div", { class: "row" }, file, load));
  if (!r.loaded) {
    main.replaceChildren(el("h1", {}, "People"), el("p", { class: "muted" }, "Org charts and LinkedIn status for every account in your book."), loader);
    return;
  }
  const q = el("input", { placeholder: "Find an account", class: "grow" });
  const rows = el("div", {});
  const tot = r.accounts.reduce((a, x) => ({ people: a.people + x.people, connected: a.connected + x.connected, emailed: a.emailed + x.emailed, replied: a.replied + x.replied }),
    { people: 0, connected: 0, emailed: 0, replied: 0 });
  const draw = () => {
    const t = q.value.toLowerCase();
    rows.replaceChildren(table([
      ["Account", (a) => el("a", { href: `#/people/${a.account_id}` }, a.account)], ["Segment", "segment"], ["Owner", "owner"],
      ["People", "people"], ["Connected", (a) => a.connected ? pill(`${a.connected}`, "info") : "0"], ["Pending", "pending"],
      ["Emailed", "emailed"], ["Replied", (a) => a.replied ? pill(`${a.replied}`, "ok") : "0"]],
    r.accounts.filter((a) => !t || a.account.toLowerCase().includes(t))));
  };
  q.addEventListener("input", draw); draw();
  main.replaceChildren(el("h1", {}, "People"),
    el("div", { class: "muted" }, `Manager and up at ${r.accounts.length} accounts. Loaded ${r.loaded_at.replace("T", " ").slice(0, 16)} UTC.`),
    el("div", { class: "stats" }, stat(tot.people, "people"), stat(r.accounts.length, "accounts"), stat(tot.connected, "connected on LinkedIn"),
      stat(tot.emailed, "emailed by you"), stat(tot.replied, "replied")),
    el("div", { class: "row" }, q), rows, loader);
}

// one account --------------------------------------------------------------------
async function viewAccount(accountId, mode) {
  const d = await GET(`/api/people/${accountId}`);
  const byId = new Map(d.people.map((p) => [p.id, p]));
  const keep = P && P.account_id === accountId ? P : null;
  P = { account_id: accountId, d, byId, tree: d.tree, lines: d.lines, mode: mode || "chart",
    collapsed: keep ? keep.collapsed : null, side: keep ? keep.side : "all", li: keep ? keep.li : "all", q: "",
    selected: keep ? keep.selected : null, undo: keep ? keep.undo : [], redo: keep ? keep.redo : [], zoom: keep ? keep.zoom : 1 };
  if (!P.collapsed) P.collapsed = defaultCollapsed();
  const counts = d.people.reduce((a, p) => { a[p.linkedin] = (a[p.linkedin] || 0) + 1; return a; }, {});
  const body = el("div", { id: "acct-body" });
  $("main").replaceChildren(
    el("div", { class: "row spread" }, el("div", {}, el("a", { href: "#/people", class: "small" }, "All accounts"),
      el("h1", {}, d.account), el("div", { class: "muted" }, `${d.segment || ""} | ${d.owner || ""} | ${d.people.length} people, Manager and up`)),
      el("div", { class: "row" }, pill(`${counts.CONNECTED || 0} connected`, "info"), pill(`${counts.PENDING || 0} pending`),
        pill(`${d.people.filter((p) => p.touches.length).length} emailed`), pill(`${d.people.filter((p) => p.replied).length} replied`, "ok"))),
    el("div", { class: "tabs" }, [["chart", "Org chart"], ["directory", "Directory"]].map(([k, label]) =>
      el("a", { href: `#/people/${accountId}/${k}`, class: k === P.mode ? "active" : "" }, label))),
    body);
  if (P.mode === "directory") drawDirectory(body); else drawChartView(body);
}

function depthMap() {
  const depth = new Map();
  const walk = (id, n) => { depth.set(id, n); P.tree.nodes[id].children.forEach((c) => walk(c, n + 1)); };
  P.tree.roots.forEach((r) => walk(r, 0));
  return depth;
}
function defaultCollapsed() {
  const out = new Set();
  if (P.d.people.length <= 60) return out;
  const depth = depthMap();
  for (const [id, n] of depth) if (n >= 2 && P.tree.nodes[id].children.length) out.add(id);
  return out;
}
function descendantsOf(id) {
  const out = new Set(), stack = [...P.tree.nodes[id].children];
  while (stack.length) { const n = stack.pop(); if (out.has(n)) continue; out.add(n); stack.push(...P.tree.nodes[n].children); }
  return out;
}
function matches(p) {
  if (P.side !== "all" && p.side !== P.side) return false;
  if (P.li !== "all" && p.linkedin !== P.li) return false;
  return true;
}
function visibleSet() {
  const vis = new Set();
  for (const p of P.d.people) {
    if (!matches(p)) continue;
    for (let at = p.id, guard = 0; at && !vis.has(at) && guard < 500; at = P.tree.nodes[at].parent, guard++) vis.add(at);
  }
  return vis;
}

// Ported from Snowball's layoutOrg: leaf reports stack in a column, reports with teams spread out.
function layoutOrg(visible) {
  const { NODE_W, NODE_H, H_GAP, V_GAP, STACK_GAP, INDENT } = ORG;
  const kidsOf = (id) => (P.collapsed.has(id) ? [] : P.tree.nodes[id].children.filter((c) => visible.has(c)));
  const widths = new Map();
  const width = (id) => {
    if (widths.has(id)) return widths.get(id);
    const ch = kidsOf(id), leaves = ch.filter((c) => !kidsOf(c).length), branches = ch.filter((c) => kidsOf(c).length);
    const cols = (leaves.length ? [NODE_W + INDENT] : []).concat(branches.map(width));
    const w = Math.max(NODE_W, cols.reduce((s, v) => s + v, 0) + Math.max(0, cols.length - 1) * H_GAP);
    widths.set(id, w);
    return w;
  };
  const out = [];
  const place = (id, x, y, stacked, parent) => {
    const ch = kidsOf(id), leaves = ch.filter((c) => !kidsOf(c).length), branches = ch.filter((c) => kidsOf(c).length);
    out.push({ id, x: branches.length ? x + (width(id) - NODE_W) / 2 : x, y, stacked, parent });
    const childY = y + NODE_H + V_GAP;
    let cx = x;
    if (leaves.length) {
      leaves.forEach((leaf, i) => out.push({ id: leaf, x: cx + INDENT, y: childY + i * (NODE_H + STACK_GAP), stacked: true, parent: id }));
      cx += NODE_W + INDENT + H_GAP;
    }
    for (const b of branches) { place(b, cx, childY, false, id); cx += width(b) + H_GAP; }
  };
  let x = 0;
  for (const r of P.tree.roots.filter((r) => visible.has(r))) { place(r, x, 0, false, null); x += width(r) + H_GAP * 2; }
  return out;
}

function drawChartView(body) {
  const find = el("input", { placeholder: "Find a person", class: "grow", list: "org-names" });
  const names = el("datalist", { id: "org-names" }, P.d.people.map((p) => el("option", { value: p.name })));
  const side = el("select", { onchange: (e) => { P.side = e.target.value; drawChart(); } },
    [["all", "Everyone"], ["technical", "Technical"], ["business", "Business"]].map(([v, l]) => el("option", { value: v, selected: P.side === v }, l)));
  const li = el("select", { onchange: (e) => { P.li = e.target.value; drawChart(); } },
    [["all", "Any LinkedIn"], ["CONNECTED", "Connected"], ["PENDING", "Pending"], ["NONE", "Not connected"]].map(([v, l]) => el("option", { value: v, selected: P.li === v }, l)));
  find.addEventListener("change", () => {
    const p = P.d.people.find((x) => x.name.toLowerCase() === find.value.trim().toLowerCase());
    if (!p) return toast("No one by that name here", true);
    for (let at = P.tree.nodes[p.id].parent; at; at = P.tree.nodes[at].parent) P.collapsed.delete(at);
    P.side = "all"; P.li = "all"; side.value = "all"; li.value = "all";
    select(p.id); drawChart(p.id);
  });
  const btn = (label, fn, title) => el("button", { onclick: fn, title: title || "" }, label);
  const undoBtn = btn("Undo", () => undo(), "Cmd+Z"), redoBtn = btn("Redo", () => redo(), "Shift+Cmd+Z");
  P.undoBtn = undoBtn; P.redoBtn = redoBtn;
  const toolbar = el("div", { class: "row org-tools" }, find, names, side, li,
    btn("Expand all", () => { P.collapsed = new Set(); drawChart(); }),
    btn("Fold teams", () => { P.collapsed = new Set(Object.keys(P.tree.nodes).filter((id) => P.tree.nodes[id].children.length && P.tree.nodes[id].parent)); drawChart(); }),
    undoBtn, redoBtn,
    btn("-", () => zoom(-0.1), "Zoom out"), btn("+", () => zoom(0.1), "Zoom in"), btn("Fit", () => fit()),
    el("button", { class: "danger", onclick: (e) => {
      if (!confirm("Clear every reporting line you set at this account?")) return;
      run(e.target, async () => { const r = await POST("/api/people/org", { account_id: P.account_id, action: "reset-all" }); P.undo = []; P.redo = []; applyTree(r); });
    } }, "Reset account"));
  const wrap = el("div", { class: "org-wrap" }, el("div", { class: "org", id: "org" }), el("div", { class: "org-side", id: "org-side" }));
  body.replaceChildren(toolbar,
    el("p", { class: "small muted" }, "Reporting lines are suggested from titles. Drag someone onto their manager to fix a line. Lines you set are saved on this computer only."),
    wrap);
  drawChart();
  drawSide();
}

function zoom(delta) { P.zoom = Math.min(1.6, Math.max(0.4, Math.round((P.zoom + delta) * 10) / 10)); drawChart(); }
function fit() {
  const box = $("org"); const canvas = box && box.firstChild;
  if (!canvas) return;
  const w = Number(canvas.dataset.w) || 1;
  P.zoom = Math.min(1, Math.max(0.4, Math.floor(((box.clientWidth - 20) / w) * 10) / 10)); drawChart();
}

function drawChart(scrollTo) {
  const box = $("org");
  if (!box) return;
  const { NODE_W, NODE_H, V_GAP } = ORG;
  const vis = visibleSet();
  const placed = layoutOrg(vis);
  const at = new Map(placed.map((p) => [p.id, p]));
  const W = Math.max(...placed.map((p) => p.x + NODE_W), NODE_W) + 40;
  const H = Math.max(...placed.map((p) => p.y + NODE_H), NODE_H) + 40;
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", W); svg.setAttribute("height", H); svg.setAttribute("class", "org-lines");
  for (const c of placed) {
    const p = c.parent && at.get(c.parent);
    if (!p) continue;
    const px = p.x + NODE_W / 2 + 20, pb = p.y + NODE_H + 20, mid = p.y + NODE_H + V_GAP / 2 + 20;
    const d = c.stacked
      ? `M${px},${pb} V${mid} H${c.x - ORG.INDENT / 2 + 20} V${c.y + NODE_H / 2 + 20} H${c.x + 20}`
      : `M${px},${pb} V${mid} H${c.x + NODE_W / 2 + 20} V${c.y + 20}`;
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", d);
    if (P.tree.nodes[c.id].manual) path.setAttribute("class", "manual");
    svg.appendChild(path);
  }
  const canvas = el("div", { class: "org-canvas", style: `width:${W}px;height:${H}px;transform:scale(${P.zoom})`, "data-w": W });
  canvas.appendChild(svg);
  for (const c of placed) canvas.appendChild(orgNode(P.byId.get(c.id), c));
  const keep = [box.scrollLeft, box.scrollTop];
  box.replaceChildren(el("div", { class: "org-size", style: `width:${W * P.zoom}px;height:${H * P.zoom}px` }, canvas));
  if (!placed.length) box.replaceChildren(el("div", { class: "empty" }, "No one matches these filters."));
  [box.scrollLeft, box.scrollTop] = keep;
  if (scrollTo && at.get(scrollTo)) {
    const t = at.get(scrollTo);
    box.scrollTo({ left: Math.max(0, (t.x + 20) * P.zoom - box.clientWidth / 2 + NODE_W / 2), top: Math.max(0, (t.y + 20) * P.zoom - 80), behavior: "smooth" });
  }
  if (P.undoBtn) { P.undoBtn.disabled = !P.undo.length; P.redoBtn.disabled = !P.redo.length; }
}

function orgNode(p, c) {
  const n = P.tree.nodes[p.id];
  const hidden = P.collapsed.has(p.id) ? descendantsOf(p.id).size : 0;
  const toggle = n.children.length ? el("button", { class: "org-fold", title: hidden ? "Show team" : "Fold team", onclick: (e) => {
    e.stopPropagation();
    if (P.collapsed.has(p.id)) P.collapsed.delete(p.id); else P.collapsed.add(p.id);
    drawChart();
  } }, hidden ? `+${hidden}` : "-") : null;
  const last = p.touches[0];
  const node = el("div", { class: "onode" + (P.selected === p.id ? " selected" : "") + (matches(p) ? "" : " dim"), draggable: "true", "data-id": p.id,
    style: `left:${c.x + 20}px;top:${c.y + 20}px;width:${ORG.NODE_W}px;height:${ORG.NODE_H}px;--bar:${LEVEL_COLORS[p.level]}`,
    onclick: () => { select(p.id); drawChart(); } },
    el("div", { class: "onode-top" }, el("b", {}, p.name), el("span", { class: "row tight" }, p.replied ? el("span", { class: "dot ok", title: "Replied" }) : null, liDot(p.linkedin))),
    el("div", { class: "onode-title", title: p.title }, p.title || P.d.levels[p.level]),
    el("div", { class: "onode-foot" },
      last ? el("span", { class: "chip", title: `${last.name}, ${last.step === 1 ? "first email" : "follow-up " + (last.step - 1)}` }, last.name) : el("span", {}),
      el("span", { class: "row tight" }, n.manual ? el("span", { class: "chip set", title: "Line set by you" }, "set") : null, toggle)));
  node.addEventListener("dragstart", (e) => { e.dataTransfer.setData("text/plain", p.id); e.dataTransfer.effectAllowed = "move"; P.dragging = p.id; });
  node.addEventListener("dragend", () => { P.dragging = null; document.querySelectorAll(".onode.drop").forEach((x) => x.classList.remove("drop")); });
  node.addEventListener("dragover", (e) => {
    if (!P.dragging || P.dragging === p.id || descendantsOf(P.dragging).has(p.id)) return;
    e.preventDefault(); node.classList.add("drop");
  });
  node.addEventListener("dragleave", () => node.classList.remove("drop"));
  node.addEventListener("drop", (e) => {
    e.preventDefault(); node.classList.remove("drop");
    const who = e.dataTransfer.getData("text/plain");
    if (who && who !== p.id) moveLine(who, p.id);
  });
  return node;
}

// lines: undefined = suggested, null = top of chart, id = manager
const lineOf = (id) => (Object.prototype.hasOwnProperty.call(P.lines, id) ? P.lines[id] : undefined);
async function setLine(id, value) {
  const body = value === undefined ? { action: "reset" } : value === null ? { action: "top" } : { action: "set", manager_id: value };
  const r = await POST("/api/people/org", { account_id: P.account_id, person_id: id, ...body });
  applyTree(r);
}
function applyTree(r) { P.tree = r.tree; P.lines = r.lines; drawChart(); drawSide(); }
async function moveLine(id, value) {
  const before = lineOf(id);
  if (before === value) return;
  try {
    await setLine(id, value);
    P.undo.push({ id, before, after: value }); P.redo = [];
    const who = P.byId.get(id).name;
    toast(value === undefined ? `${who} is back on the suggested line` : value === null ? `${who} is now at the top` : `${who} now reports to ${P.byId.get(value).name}`);
    drawChart();
  } catch (e) { toast(e.message, true); }
}
async function undo() {
  const m = P && P.undo.pop(); if (!m) return;
  try { await setLine(m.id, m.before); P.redo.push(m); drawChart(); } catch (e) { P.undo.push(m); toast(e.message, true); }
}
async function redo() {
  const m = P && P.redo.pop(); if (!m) return;
  try { await setLine(m.id, m.after); P.undo.push(m); drawChart(); } catch (e) { P.redo.push(m); toast(e.message, true); }
}
document.addEventListener("keydown", (e) => {
  if (!P || !location.hash.startsWith(`#/people/${P.account_id}`) || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z") return;
  if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement && document.activeElement.tagName)) return;
  e.preventDefault();
  if (e.shiftKey) redo(); else undo();
});

function select(id) { P.selected = id; drawSide(); }

function drawSide() {
  const side = $("org-side");
  if (!side) return;
  const p = P.selected && P.byId.get(P.selected);
  if (!p) { side.replaceChildren(el("div", { class: "muted small" }, "Click someone to see details, set who they report to, and track LinkedIn.")); return; }
  const n = P.tree.nodes[p.id];
  const below = descendantsOf(p.id);
  const manager = el("select", { class: "grow" },
    el("option", { value: "__top" }, "Top of chart (reports to no one here)"),
    P.d.people.filter((x) => x.id !== p.id && !below.has(x.id)).map((x) => el("option", { value: x.id, selected: n.parent === x.id }, `${x.name}, ${x.title || P.d.levels[x.level]}`)));
  if (!n.parent) manager.value = "__top";
  manager.addEventListener("change", () => moveLine(p.id, manager.value === "__top" ? null : manager.value));
  const suggested = n.suggested ? P.byId.get(n.suggested) : null;
  const status = el("select", {}, Object.entries(LI_LABEL).map(([v, l]) => el("option", { value: v, selected: p.linkedin === v }, l)));
  const url = el("input", { class: "grow", placeholder: "https://www.linkedin.com/in/...", value: p.linkedin_url || "" });
  const saveLi = el("button", { class: "primary", onclick: () => run(saveLi, async () => {
    const r = await POST("/api/people/linkedin", { person_id: p.id, status: status.value, url: url.value.trim() });
    p.linkedin = r.status || "NONE"; p.linkedin_url = r.url || null;
    toast("LinkedIn saved"); drawChart(); drawSide();
  }) }, "Save");
  const profile = safeLink(p.linkedin_url);
  side.replaceChildren(
    el("div", { class: "row spread" }, el("h3", {}, p.name), el("button", { onclick: () => { P.selected = null; drawSide(); drawChart(); } }, "Close")),
    el("div", { class: "muted" }, p.title || ""), el("div", { class: "small muted" }, `${P.d.levels[p.level]}${p.function ? " | " + p.function : ""} | ${p.side}`),
    p.email ? el("div", { class: "small" }, p.email) : null,
    el("div", { class: "row", style: "margin-top:8px" },
      p.opted_out ? pill("Opted out in Salesforce", "bad") : null, p.do_not_email ? pill("Do not email", "bad") : null,
      p.bounced ? pill("Bounced", "bad") : null, p.replied ? pill("Replied", "ok") : null),
    el("label", {}, "Reports to"), el("div", { class: "row" }, manager),
    n.manual ? el("div", { class: "row small", style: "margin-top:6px" }, el("span", { class: "muted" }, `Set by you. Suggested: ${suggested ? suggested.name : "top of chart"}.`),
      el("button", { onclick: () => moveLine(p.id, undefined) }, "Put back")) : el("div", { class: "small muted", style: "margin-top:6px" }, "Suggested from titles."),
    el("label", {}, "LinkedIn"), el("div", { class: "row" }, status, saveLi), el("div", { class: "row", style: "margin-top:6px" }, url),
    el("div", { class: "row small", style: "margin-top:6px" },
      el("a", { href: liSearch(p), target: "_blank", rel: "noopener noreferrer" }, "Find on LinkedIn"),
      profile ? el("a", { href: profile, target: "_blank", rel: "noopener noreferrer" }, "Open profile") : null),
    el("label", {}, "Your emails"),
    p.touches.length ? el("ul", { class: "small tight-list" }, p.touches.map((t) => el("li", {},
      el("a", { href: `#/c/${t.campaign}/board` }, t.name), ` ${t.step === 1 ? "first email" : "follow-up " + (t.step - 1)}, ${new Date(t.at * 1000).toLocaleDateString()}`)))
      : el("div", { class: "small muted" }, "None yet."));
}

function drawDirectory(body) {
  const q = el("input", { placeholder: "Filter by name or title", class: "grow" });
  const side = el("select", {}, [["all", "Everyone"], ["technical", "Technical"], ["business", "Business"]].map(([v, l]) => el("option", { value: v }, l)));
  const li = el("select", {}, [["all", "Any LinkedIn"], ["CONNECTED", "Connected"], ["PENDING", "Pending"], ["NONE", "Not connected"]].map(([v, l]) => el("option", { value: v }, l)));
  const rows = el("div", {});
  const names = new Map(P.d.people.map((p) => [p.id, p.name]));
  const liCell = (p) => {
    const s = el("select", { onchange: async (e) => {
      try { const r = await POST("/api/people/linkedin", { person_id: p.id, status: e.target.value }); p.linkedin = r.status || "NONE"; toast("LinkedIn saved"); }
      catch (err) { toast(err.message, true); e.target.value = p.linkedin; }
    } }, Object.entries(LI_LABEL).map(([v, l]) => el("option", { value: v, selected: p.linkedin === v }, l)));
    return el("div", { class: "row tight" }, s, el("a", { href: safeLink(p.linkedin_url) || liSearch(p), target: "_blank", rel: "noopener noreferrer", class: "small" }, p.linkedin_url ? "Profile" : "Find"));
  };
  const draw = () => {
    const t = q.value.toLowerCase();
    const list = P.d.people.filter((p) => (side.value === "all" || p.side === side.value) && (li.value === "all" || p.linkedin === li.value) &&
      (!t || `${p.name} ${p.title}`.toLowerCase().includes(t)));
    rows.replaceChildren(table([["Name", "name"], ["Title", "title"], ["Level", (p) => P.d.levels[p.level]],
      ["Reports to", (p) => names.get(P.tree.nodes[p.id].parent) || ""], ["LinkedIn", liCell],
      ["Last emailed", (p) => (p.touches[0] ? el("a", { href: `#/c/${p.touches[0].campaign}/board` }, p.touches[0].name) : "")],
      ["", (p) => el("span", { class: "row tight" }, p.replied ? pill("Replied", "ok") : null, p.opted_out ? pill("Opted out", "bad") : null)]], list));
  };
  [q, side, li].forEach((x) => x.addEventListener("input", draw));
  draw();
  body.replaceChildren(el("div", { class: "row" }, q, side, li), rows);
}
