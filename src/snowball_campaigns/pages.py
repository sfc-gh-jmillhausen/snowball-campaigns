"""HTML pages: the campaign readout (who gets what, why, and the exact email) and the
results report. Both are written next to the campaign data, never into the repo.
"""
import html
from collections import Counter
from datetime import datetime, timezone

from .render import render

CSS = """body{font-family:-apple-system,Segoe UI,Arial,sans-serif;color:#1f2937;max-width:960px;margin:32px auto;padding:0 20px}
h1{color:#11567F;margin-bottom:4px}h2{color:#11567F;margin-top:36px;border-bottom:2px solid #29B5E8;padding-bottom:4px}
.muted{color:#6b7280}.cards{display:flex;gap:12px;flex-wrap:wrap;margin:16px 0}
.card{background:#F2F8FB;border-radius:8px;padding:12px 16px;min-width:140px}.card b{display:block;font-size:26px;color:#11567F}
table{border-collapse:collapse;width:100%;margin:8px 0}td,th{border-bottom:1px solid #e5e7eb;padding:6px 8px;text-align:left;font-size:14px}
.email{border:1px solid #DAE5EB;border-radius:8px;padding:16px;margin:12px 0;background:#fff}
.subject{font-weight:600;margin-bottom:8px}.err{color:#b91c1c}.warn{color:#92400e}.ok{color:#047857}"""

e = html.escape


def _page(title, body):
    return f'<!DOCTYPE html><meta charset="utf-8"><title>{e(title)}</title><style>{CSS}</style>{body}'


def _cards(items):
    return '<div class="cards">' + "".join(f'<div class="card"><b>{e(str(v))}</b>{e(k)}</div>' for k, v in items) + "</div>"


def readout(spec, profile, included, excluded, warnings, tests, lint):
    by_variant = {}
    for p in included:
        by_variant.setdefault(p["variant"], []).append(p)
    out = [f"<h1>{e(spec['name'])}</h1>",
           f'<p class="muted">{e(spec["type"].title())} campaign from {e(profile.get("name") or "")} '
           f'| books: {e(", ".join(spec["audience"]["owners"]))}</p>']
    if spec.get("theme"):
        out.append(f"<p>{e(spec['theme'])}</p>")
    out.append(_cards([("people", len(included)), ("accounts", len({p['account_id'] for p in included})),
                       ("versions", len(by_variant)), ("excluded", len(excluded)),
                       ("follow-ups", len(spec.get("followups") or []))]))
    if warnings:
        out.append("<h2>Heads-ups</h2><ul>" + "".join(f"<li>{e(w)}</li>" for w in warnings) + "</ul>")
    for key, people in sorted(by_variant.items(), key=lambda kv: -len(kv[1])):
        v = spec["variants"][key]
        out.append(f"<h2>{e(key.replace('_', ' ').title())}: {len(people)} people</h2>")
        if v.get("why"):
            out.append(f"<p><b>Why:</b> {e(v['why'])}</p>")
        rows = "".join(f"<tr><td>{e(p['first'])} {e(p.get('last') or '')}</td><td>{e(p.get('title') or '')}</td>"
                       f"<td>{e(p.get('account') or '')}</td><td>{e(p.get('type') or '')}</td></tr>" for p in people[:12])
        more = f'<p class="muted">and {len(people) - 12} more</p>' if len(people) > 12 else ""
        out.append(f"<table><tr><th>Name</th><th>Title</th><th>Account</th><th>Type</th></tr>{rows}</table>{more}")
        sample = people[0]
        for step in range(1, 2 + len(spec.get("followups") or [])):
            subject, _, body = render(spec, step, key, sample["first"], profile, account=sample.get("account"))
            when = "First email" if step == 1 else \
                f"Follow-up {step - 1} (after {spec['followups'][step - 2].get('after_business_days')} business days, no reply)"
            out.append(f'<p class="muted">{e(when)}, shown for {e(sample["first"])} at {e(sample.get("account") or "")}</p>'
                       f'<div class="email"><div class="subject">{e(subject)}</div>{body}</div>')
            items = (lint or {}).get(f"{step}:{key}") or []
            if items:
                out.append("<ul>" + "".join(f'<li class="{"err" if lvl == "error" else "warn"}">{e(msg)}</li>'
                                            for lvl, msg in items) + "</ul>")
    out.append("<h2>Deliverability tests</h2>" + _tests_table(tests))
    reasons = Counter(x["reason"] for x in excluded)
    out.append("<h2>Who was left out and why</h2><table><tr><th>Reason</th><th>People</th></tr>" +
               "".join(f"<tr><td>{e(r)}</td><td>{n}</td></tr>" for r, n in reasons.most_common()) + "</table>")
    out.append(f'<p class="muted">Generated {datetime.now(timezone.utc):%Y-%m-%d %H:%M} UTC by snowball-campaigns.</p>')
    return _page(spec["name"], "".join(out))


def _tests_table(tests):
    if not tests:
        return '<p class="err">No tests run yet.</p>'
    rows = []
    for step, variants in sorted(tests.items()):
        for key, t in variants.items():
            lint = t.get("lint", {}).get("passed")
            mt = t.get("mail_tester", {}).get("score")
            gl = t.get("glockapps", {}).get("inbox_rate")
            rows.append(f"<tr><td>{e(step)}</td><td>{e(key)}</td><td>{'pass' if lint else 'not run' if lint is None else 'FAIL'}</td>"
                        f"<td>{'' if mt is None else f'{mt}/10'}</td><td>{'' if gl is None else f'{round(gl * 100)}% inbox'}</td></tr>")
    return "<table><tr><th>Step</th><th>Version</th><th>Lint</th><th>mail-tester</th><th>GlockApps</th></tr>" + "".join(rows) + "</table>"


def results(campaigns, profile, opps=None):
    """campaigns: [{"spec", "audience", "steps": {email: {step: rec}}, "history"}]."""
    total = Counter()
    rows = []
    for c in campaigns:
        spec, steps, h = c["spec"], c["steps"], c["history"]
        people = set(steps)
        replied = {m for m in people if h.replied(m, campaign=spec["id"])}
        bounced = {m for m in people if h.bounced(m)}
        auto = {m for m in people if h.auto_replied(m, campaign=spec["id"])}
        unsub = {m for m in people if m in h.dne and "unsubscribe" in h.dne[m].get("reason", "").lower()}
        sent = {s: sum(1 for x in steps.values() if s in x and x[s]["sent"]) for s in range(1, 5)}
        outcomes = Counter(o["kind"] for o in c.get("outcomes", []))
        accts = {p["account_id"] for p in c.get("audience", []) if p["email"] in people}
        row = {"campaign": spec["name"], "people": len(people), "accounts": len(accts), "sent_1": sent[1],
               "followups": sent[2] + sent[3] + sent[4], "replied": len(replied), "bounced": len(bounced),
               "auto": len(auto), "unsubscribed": len(unsub), "meetings": outcomes.get("meeting", 0),
               "registered": outcomes.get("registered", 0)}
        rows.append(row)
        total.update({k: v for k, v in row.items() if isinstance(v, int)})
    rate = f"{int(100 * total['replied'] / total['people'] + 0.5)}%" if total["people"] else "0%"
    out = [f"<h1>Campaign results</h1><p class=\"muted\">{e(profile.get('name') or '')}</p>",
           _cards([("people emailed", total["people"]), ("reply rate", rate), ("replies", total["replied"]),
                   ("meetings", total["meetings"]), ("registrations", total["registered"]),
                   ("bounces", total["bounced"])])]
    if opps:
        out.append(_cards([("opps created at touched accounts", opps.get("opps", 0)),
                           ("accounts with a new opp", opps.get("accounts", 0))]))
        out.append(f'<p class="muted">Opportunities created after the first email at accounts we emailed '
                   f'({e(opps.get("window", ""))}). Correlation, not attribution.</p>')
    cols = ["campaign", "people", "accounts", "sent_1", "followups", "replied", "auto", "bounced", "unsubscribed",
            "meetings", "registered"]
    labels = ["Campaign", "People", "Accounts", "First emails", "Follow-ups", "Replied", "Auto-replies", "Bounced",
              "Unsubscribed", "Meetings", "Registered"]
    out.append("<table><tr>" + "".join(f"<th>{e(x)}</th>" for x in labels) + "</tr>" +
               "".join("<tr>" + "".join(f"<td>{e(str(r[c]))}</td>" for c in cols) + "</tr>" for r in rows) + "</table>")
    out.append(f'<p class="muted">Generated {datetime.now(timezone.utc):%Y-%m-%d %H:%M} UTC from your safe-email-send '
               f'ledger. Opens are not tracked.</p>')
    return _page("Campaign results", "".join(out)), rows, dict(total)
