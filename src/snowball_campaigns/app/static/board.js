"use strict";
// Campaign pipeline board. Plain JS, uses app.js helpers. Cards move on their own from the sender's
// history (forward only); drag a card, or a checked group, to move it yourself.

const BOARD = { perColumn: 50 };

async function tabBoard(d, body) {
  const id = d.spec.id;
  const b = await GET(`/api/campaigns/${id}/board`);
  const st = { selected: new Set(), q: "", account: "all", tier: "all", side: "all", li: "all", more: {}, showStopped: false };
  const names = Object.fromEntries(b.stages.map((s) => [s.id, s.name]));
  const accounts = [...new Set(b.cards.map((c) => c.account).filter(Boolean))].sort();
  const sel = (opts, key) => {
    const s = el("select", {}, opts.map(([v, l]) => el("option", { value: v }, l)));
    s.addEventListener("change", () => { st[key] = s.value; draw(); });
    return s;
  };
  const q = el("input", { placeholder: "Name or email", class: "grow" });
  q.addEventListener("input", () => { st.q = q.value.toLowerCase(); draw(); });
  const filters = el("div", { class: "row" }, q,
    sel([["all", "All accounts"], ...accounts.map((a) => [a, a])], "account"),
    sel([["all", "Any level"], ["leader", "Leaders"], ["ic", "ICs"]], "tier"),
    sel([["all", "Any side"], ["technical", "Technical"], ["business", "Business"]], "side"),
    sel([["all", "Any LinkedIn"], ["CONNECTED", "Connected"], ["PENDING", "Pending"], ["NONE", "Not connected"]], "li"),
    el("button", { onclick: () => stageEditor(id, b.stages) }, "Edit stages"));
  const bulk = el("div", { class: "row bulk hidden" });
  const cols = el("div", { class: "board" });
  const shown = (c) => (st.account === "all" || c.account === st.account) && (st.tier === "all" || c.tier === st.tier) &&
    (st.side === "all" || c.side === st.side) && (st.li === "all" || c.linkedin === st.li) &&
    (!st.q || `${c.name} ${c.email}`.toLowerCase().includes(st.q));

  const move = async (emails, stage) => {
    try {
      const r = await POST(`/api/campaigns/${id}/board/move`, { emails, stage });
      toast(`Moved ${r.moved} to ${names[stage]}` + (r.outcomes_logged ? `; logged ${r.outcomes_logged} in Results` : ""));
      tabBoard(d, body);
    } catch (e) { toast(e.message, true); }
  };
  const drawBulk = () => {
    if (!st.selected.size) { bulk.classList.add("hidden"); return; }
    const to = el("select", {}, b.stages.map((s) => el("option", { value: s.id }, s.name)));
    bulk.classList.remove("hidden");
    bulk.replaceChildren(el("b", {}, `${st.selected.size} selected`), "Move to", to,
      el("button", { class: "primary", onclick: () => move([...st.selected], to.value) }, "Move"),
      el("button", { onclick: () => { st.selected.clear(); draw(); } }, "Clear"));
  };
  const card = (c) => {
    const box = el("input", { type: "checkbox", onclick: (e) => e.stopPropagation() });
    box.checked = st.selected.has(c.email);
    box.addEventListener("change", () => { if (box.checked) st.selected.add(c.email); else st.selected.delete(c.email); drawBulk(); });
    const marks = [c.replied ? pill("Replied", "ok") : null, c.auto_reply ? pill("Auto-reply") : null,
      c.stopped ? pill(c.stopped, "bad") : null, c.left_out ? pill("Left out", "warn") : null, c.queued ? pill("Queued", "info") : null];
    const node = el("div", { class: "bcard", draggable: c.stopped ? null : "true", onclick: () => cardDetail(id, c, d, body) },
      el("div", { class: "row spread tight" }, el("span", { class: "row tight" }, c.stopped ? null : box, el("b", {}, c.name)), liDot(c.linkedin)),
      c.title ? el("div", { class: "small muted ellip", title: c.title }, c.title) : null,
      c.account ? el("div", { class: "small" }, c.account) : null,
      el("div", { class: "row tight small muted", style: "margin-top:4px" },
        c.last_step ? (c.last_step === 1 ? "First email" : `Follow-up ${c.last_step - 1}`) : "Not sent",
        c.days !== null ? ` | ${c.days}d here` : "", c.manual ? " | moved by you" : ""),
      el("div", { class: "row tight", style: "margin-top:4px" }, marks));
    node.addEventListener("dragstart", (e) => {
      const emails = st.selected.has(c.email) ? [...st.selected] : [c.email];
      e.dataTransfer.setData("application/json", JSON.stringify(emails)); e.dataTransfer.effectAllowed = "move";
    });
    return node;
  };
  const column = (stage, list, stopped) => {
    const limit = st.more[stage.id] || BOARD.perColumn;
    const colBody = el("div", { class: "bcol-body" }, list.slice(0, limit).map(card),
      list.length > limit ? el("button", { class: "small", onclick: () => { st.more[stage.id] = limit + BOARD.perColumn; draw(); } }, `Show more (${list.length - limit})`) : null,
      list.length ? null : el("div", { class: "small muted bempty" }, stopped ? "No one stopped" : "Drop here"));
    const col = el("div", { class: "bcol" + (stopped ? " stopped" : "") },
      el("div", { class: "bcol-head row spread" }, el("span", {}, el("b", {}, stage.name), " ", b.auto.includes(stage.id) ? el("span", { class: "small muted", title: "Fills in on its own" }, "auto") : null),
        pill(`${list.length}`, list.length ? "info" : "")), colBody);
    if (!stopped) {
      col.addEventListener("dragover", (e) => { e.preventDefault(); col.classList.add("drop"); });
      col.addEventListener("dragleave", (e) => { if (!col.contains(e.relatedTarget)) col.classList.remove("drop"); });
      col.addEventListener("drop", (e) => {
        e.preventDefault(); col.classList.remove("drop");
        let emails = [];
        try { emails = JSON.parse(e.dataTransfer.getData("application/json") || "[]"); } catch { /* ignore */ }
        if (emails.length) move(emails, stage.id);
      });
    }
    return col;
  };
  const draw = () => {
    const cards = b.cards.filter(shown);
    const by = {};
    cards.forEach((c) => (by[c.stage] = by[c.stage] || []).push(c));
    const stoppedList = by.stopped || [];
    cols.replaceChildren(b.stages.map((s) => column(s, by[s.id] || [])),
      st.showStopped ? column({ id: "stopped", name: "Stopped" }, stoppedList, true)
        : el("button", { class: "bcol-collapsed", onclick: () => { st.showStopped = true; draw(); } }, `Stopped (${stoppedList.length})`));
    drawBulk();
  };
  draw();
  const total = b.cards.length;
  body.replaceChildren(
    el("div", { class: "stats" }, b.stages.map((s) => stat(b.counts[s.id] || 0, s.name)), stat(b.counts.stopped || 0, "Stopped")),
    el("p", { class: "small muted" }, `${total} people. Cards move forward on their own from sends, replies and logged meetings. Drag a card (or check several) to move it yourself; a later send or reply can still move it on, never back. Dropping on Meeting set or Opportunity logs it in Results.`),
    filters, bulk, cols);
}

async function cardDetail(id, c, d, body) {
  const t = await POST(`/api/campaigns/${id}/board/card`, { email: c.email }).catch((e) => ({ timeline: [], error: e.message }));
  const status = el("select", {}, Object.entries(LI_LABEL).map(([v, l]) => el("option", { value: v, selected: c.linkedin === v }, l)));
  const saveLi = c.person_id ? el("button", { onclick: () => run(saveLi, async () => {
    await POST("/api/people/linkedin", { person_id: c.person_id, status: status.value }); c.linkedin = status.value; toast("LinkedIn saved");
  }) }, "Save") : null;
  const log = (kind) => el("button", { onclick: (e) => run(e.target, async () => {
    await POST(`/api/campaigns/${id}/outcome`, { email: c.email, kind }); toast(`Logged ${kind}`); closeModal(); tabBoard(d, body);
  }) }, `+ ${kind}`);
  modal(el("div", { class: "row spread" }, el("h2", {}, c.name), el("button", { onclick: closeModal }, "Close")),
    el("div", { class: "muted" }, [c.title, c.account].filter(Boolean).join(" | ")), el("div", { class: "small" }, c.email),
    el("div", { class: "row", style: "margin-top:8px" }, c.stopped ? pill(c.stopped, "bad") : null, c.left_out ? pill(`Left out: ${c.left_out}`, "warn") : null,
      c.replied ? pill("Replied", "ok") : null),
    c.person_id ? el("div", { class: "row", style: "margin-top:10px" }, el("span", { class: "small muted" }, "LinkedIn"), status, saveLi,
      el("a", { href: safeLink(c.linkedin_url) || liSearch({ name: c.name, account: c.account }), target: "_blank", rel: "noopener noreferrer", class: "small" },
        c.linkedin_url ? "Open profile" : "Find on LinkedIn"),
      c.account_id ? el("a", { href: `#/people/${c.account_id}`, class: "small" }, "Org chart") : null) : null,
    el("div", { class: "row", style: "margin-top:10px" }, ["meeting", "registered", "opportunity"].map(log)),
    el("h3", { style: "margin-top:16px" }, "Timeline"),
    t.error ? el("div", { class: "small" }, t.error) : t.timeline.length ? table([["When", (r) => (r.at ? new Date(r.at * 1000).toLocaleString() : "")], ["What", "what"], ["", (r) => r.detail || ""]], t.timeline)
      : el("div", { class: "small muted" }, "Nothing yet."));
}

function stageEditor(id, stages) {
  const list = stages.map((s) => ({ ...s }));
  const box = el("div", {});
  const auto = new Set(["queue", "emailed", "followed_up", "replied", "meeting", "opportunity"]);
  const draw = () => box.replaceChildren(list.map((s, i) => el("div", { class: "row", style: "margin:6px 0" },
    el("input", { value: s.name, class: "grow", maxlength: "32", oninput: (e) => (s.name = e.target.value) }),
    auto.has(s.id) ? pill("auto") : pill("manual"),
    el("button", { disabled: i === 0, onclick: () => { [list[i - 1], list[i]] = [list[i], list[i - 1]]; draw(); } }, "Up"),
    el("button", { disabled: i === list.length - 1, onclick: () => { [list[i + 1], list[i]] = [list[i], list[i + 1]]; draw(); } }, "Down"),
    el("button", { class: "danger", disabled: list.length <= 2, onclick: () => { list.splice(i, 1); draw(); } }, "Remove"))));
  draw();
  const save = el("button", { class: "primary", onclick: () => run(save, async () => {
    await POST(`/api/campaigns/${id}/board/stages`, { stages: list }); toast("Stages saved"); closeModal(); reload();
  }) }, "Save stages");
  modal(el("h2", {}, "Board stages"),
    el("p", { class: "muted small" }, "Auto stages fill in from sends, replies and logged meetings; keep them in order. Stages you add are manual. Cards in a removed stage move to the stage before it."),
    box, el("div", { class: "row" }, el("button", { disabled: list.length >= 10, onclick: () => { list.push({ name: "New stage" }); draw(); } }, "Add stage"), save,
      el("button", { onclick: closeModal }, "Cancel")));
}
