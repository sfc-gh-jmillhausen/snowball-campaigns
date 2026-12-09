"""Org chart for one account: Manager and up. Pure logic, ported from Snowball's lib/org-chart.ts.

Levels come from Salesforce seniority: CxO / Founder (0), VP (1), Director / Head of (2), Manager (3).
Reporting lines are suggested when nobody has set one: the CEO is the top, other C-suite report to
them, and everyone else reports to the closest more senior person in the same function (data,
engineering, finance...), falling back to the same side, then the top. With no CEO the C-suite sit
side by side. Lines set by hand win unless they would loop or point outside the chart, and someone
placed under a manager by hand is never picked as the top.

People are dicts from people.person(): id, level, title, function, department, side.
"""
import re

FUNCTIONS = [
    ("data", r"\b(data|analytics?|bi|business intelligence|insights?|ai|ml|machine learning|cdo|cao)\b"),
    ("engineering", r"\b(engineering|engineer|software|platform|technology|technical|tech|it|information|"
                    r"infrastructure|cloud|devops|architecture|architect|cto|cio)\b"),
    ("security", r"\b(security|ciso|cyber|risk)\b"),
    ("finance", r"\b(finance|financial|cfo|accounting|fp&a|controller|treasury|tax)\b"),
    ("marketing", r"\b(marketing|cmo|brand|growth|demand|communications)\b"),
    ("sales", r"\b(sales|revenue|cro|commercial|business development|partnerships?|channel)\b"),
    ("product", r"\b(product|cpo|design|ux)\b"),
    ("operations", r"\b(operations|operating|coo|supply|logistics|procurement)\b"),
    ("people", r"\b(people|hr|human resources|talent|chro|recruiting)\b"),
    ("legal", r"\b(legal|counsel|compliance|clo|privacy)\b"),
    ("customer", r"\b(customer|success|support|service|services|cx|experience)\b"),
]
FUNCTIONS = [(name, re.compile(rx)) for name, rx in FUNCTIONS]
SUPPORT = re.compile(r"\b(assistant|coordinator|administrator|admin)\b", re.I)
SENIOR_ASSISTANT = re.compile(r"\bassistant (general counsel|vice president|vp|director|controller|treasurer|cfo)\b", re.I)
CEO = re.compile(r"\bchief executive\b|\bceo\b", re.I)
FOUNDER = re.compile(r"\bfounder\b", re.I)
LEVELS = 4


def title_functions(text):
    t = " " + re.sub(r"[^a-z0-9&]+", " ", (text or "").lower()) + " "
    return {name for name, rx in FUNCTIONS if rx.search(t)}


def _functions(p):
    """Function words from the title, plus Salesforce's job function / department."""
    return title_functions(p.get("title")) | title_functions(p.get("function")) | title_functions(p.get("department"))


def is_support(title):
    return bool(SUPPORT.search(title or "")) and not SENIOR_ASSISTANT.search(title or "")


def top_score(title):
    return 1 if CEO.search(title or "") else 0


def pick_top(members, not_top=frozenset()):
    top = None
    for p in members:
        if p["level"] != 0 or p["id"] in not_top or is_support(p["title"]):
            continue
        if top_score(p["title"]) > (top_score(top["title"]) if top else 0):
            top = p
    return top


def _affinity(a, fa, b, fb):
    fn = (a.get("function") or "").lower()
    persona = 2 if fn and fn not in ("other", "unknown") and fn == (b.get("function") or "").lower() else 0
    return len(fa & fb) * 3 + persona + (1 if a.get("side") == b.get("side") else 0)


def infer_parents(members, not_top=frozenset()):
    """Suggested manager per person. Edges always point to a more senior level (or the top): no loops."""
    funcs = {p["id"]: _functions(p) for p in members}
    by_level = [[] for _ in range(LEVELS)]
    for p in members:
        by_level[p["level"]].append(p)
    top = pick_top(members, not_top)

    def bare_founder(p):
        return FOUNDER.search(p["title"] or "") and not funcs[p["id"]] and not top_score(p["title"])

    def best(child, pool):
        pick, score = None, -1
        for p in pool:
            if p["id"] == child["id"] or is_support(p["title"]) or bare_founder(p):
                continue
            s = _affinity(child, funcs[child["id"]], p, funcs[p["id"]])
            if s > score:
                pick, score = p, s
        return pick, score

    parents = {}
    for c in members:
        level = c["level"]
        if level == 0:
            parents[c["id"]] = top["id"] if top and top["id"] != c["id"] else None
            continue
        above = [by_level[lv] for lv in range(level - 1, -1, -1) if by_level[lv]]
        parent = None
        for pool in above:  # 1) closest level with a shared function or persona
            pick, score = best(c, pool)
            if pick and score >= 2:
                parent = pick
                break
        if not parent and above:  # 2) same side at the closest level, 3) the top, 4) anyone there
            pick, score = best(c, above[0])
            parent = pick if score >= 1 else (top or pick)
        parents[c["id"]] = parent["id"] if parent else None
    return parents


def build_tree(members, overrides=None, demote=None):
    """{"nodes": {id: {parent, suggested, manual, children}}, "roots": [...], "top": id|None}."""
    overrides = overrides or {}
    ids = {p["id"] for p in members}
    not_top = {i for i, t in overrides.items() if i in ids and t is not None and t != i and t in ids}
    if demote:
        not_top.add(demote)
    inferred = infer_parents(members, not_top)
    parent = dict(inferred)
    manual = set()

    def loops(pid, start):
        at, guard = start, 0
        while at and guard <= len(ids):
            if at == pid:
                return True
            at, guard = parent.get(at), guard + 1
        return False

    for pid in sorted(overrides):  # deterministic: the same saved lines always give the same tree
        if pid not in ids:
            continue
        target = overrides[pid]
        if target is not None and (target not in ids or target == pid):
            continue
        previous = parent.get(pid)
        parent[pid] = target
        if loops(pid, target):
            parent[pid] = previous
        else:
            manual.add(pid)

    nodes = {p["id"]: {"parent": parent.get(p["id"]), "suggested": inferred.get(p["id"]),
                       "manual": p["id"] in manual, "children": []} for p in members}
    roots = []
    for p in sorted(members, key=lambda x: x["level"]):  # stable: keeps the book's name order within a level
        par = nodes[p["id"]]["parent"]
        if par:
            nodes[par]["children"].append(p["id"])
        else:
            roots.append(p["id"])
    top = pick_top(members, not_top)
    return {"nodes": nodes, "roots": roots, "top": top["id"] if top else None}


def descendants(tree, pid):
    out, stack = set(), list(tree["nodes"].get(pid, {}).get("children", []))
    while stack:
        n = stack.pop()
        if n in out:
            continue
        out.add(n)
        stack.extend(tree["nodes"][n]["children"])
    return out


def tree_for_move(members, overrides, tree, pid):
    """Moving the inferred top under someone takes them off the top, which re-lines everyone who
    reported to them only for that reason, so check the move against that tree."""
    return build_tree(members, overrides, demote=pid) if pid == tree["top"] else tree


def can_move(members, overrides, pid, manager):
    tree = build_tree(members, overrides)
    if pid not in tree["nodes"] or (manager is not None and manager not in tree["nodes"]):
        return False
    if manager is None:
        return True
    return manager != pid and manager not in descendants(tree_for_move(members, overrides, tree, pid), pid)
