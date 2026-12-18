"use strict";
// People: your book's accounts, each with a directory of its people. Plain JS, uses app.js helpers
// (el, GET, POST, pill, table, toast, run, modal, copy). Names and titles go in as text only.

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
    main.replaceChildren(el("h1", {}, "People"), el("p", { class: "muted" }, "LinkedIn status and who you emailed, for every account in your book."), loader);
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
async function viewAccount(accountId) {
  const d = await GET(`/api/people/${accountId}`);
  P = { account_id: accountId, d };
  const counts = d.people.reduce((a, p) => { a[p.linkedin] = (a[p.linkedin] || 0) + 1; return a; }, {});
  const body = el("div", { id: "acct-body" });
  $("main").replaceChildren(
    el("div", { class: "row spread" }, el("div", {}, el("a", { href: "#/people", class: "small" }, "All accounts"),
      el("h1", {}, d.account), el("div", { class: "muted" }, `${d.segment || ""} | ${d.owner || ""} | ${d.people.length} people, Manager and up`)),
      el("div", { class: "row" }, pill(`${counts.CONNECTED || 0} connected`, "info"), pill(`${counts.PENDING || 0} pending`),
        pill(`${d.people.filter((p) => p.touches.length).length} emailed`), pill(`${d.people.filter((p) => p.replied).length} replied`, "ok"))),
    body);
  drawDirectory(body);
}

function drawDirectory(body) {
  const q = el("input", { placeholder: "Filter by name or title", class: "grow" });
  const side = el("select", {}, [["all", "Everyone"], ["technical", "Technical"], ["business", "Business"]].map(([v, l]) => el("option", { value: v }, l)));
  const li = el("select", {}, [["all", "Any LinkedIn"], ["CONNECTED", "Connected"], ["PENDING", "Pending"], ["NONE", "Not connected"]].map(([v, l]) => el("option", { value: v }, l)));
  const rows = el("div", {});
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
      ["LinkedIn", liCell],
      ["Last emailed", (p) => (p.touches[0] ? el("a", { href: `#/c/${p.touches[0].campaign}/board` }, p.touches[0].name) : "")],
      ["", (p) => el("span", { class: "row tight" }, p.replied ? pill("Replied", "ok") : null, p.opted_out ? pill("Opted out", "bad") : null)]], list));
  };
  [q, side, li].forEach((x) => x.addEventListener("input", draw));
  draw();
  body.replaceChildren(el("div", { class: "row" }, q, side, li), rows);
}
