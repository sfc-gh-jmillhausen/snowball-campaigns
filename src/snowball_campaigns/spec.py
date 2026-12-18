"""campaign.json: one file per campaign, the single source the other steps read.

{
  "id": "2026-12-holidata-la",          set by `new`
  "name": "Holidata LA invite",
  "type": "event" | "event_followup" | "update" | "content" | "checkin" | "meeting"   (campaign_types.json; legacy "campaign" = content),
  "theme": "one line on what this is and why now",
  "cta": "Register / reply / grab 15 minutes",
  "links": [{"label": "Register", "url": "https://..."}],
  "event": {"name": "...", "date": "2026-12-09", "url": "https://...",   events only
            "time": "10:00", "timezone": "America/Los_Angeles", "where": "Venue, city | Virtual"},
  "audience": {
    "owners": ["Avery Owner"],          account owners (defaults to your book)
    "segments": ["customer", "prospect"],
    "include_leads": true,
    "tiers": ["ic", "leader"],
    "sides": ["technical", "business"],
    "accounts": [],                      optional Salesforce account ids to narrow to
    "max_per_account": 25
  },
  "variants": {                          first email, by persona key (see audience.persona)
    "leader_technical": {"subject": "...", "paragraphs": ["...", "..."], "why": "who this is for"},
    "default": {...}                     used when no closer key exists
  },
  "followups": [                         0-3 entries, sent in the same thread
    {"after_business_days": 3, "variants": {"default": {"paragraphs": ["..."]}}}
  ]
}
"""
import json
import re
from datetime import date, datetime, timezone
from pathlib import Path

from .config import KitError, data_dir, write_private

# The only campaign types, shared with the app (web/lib/campaign-types.json) and the build skill.
CAMPAIGN_TYPES = json.loads((Path(__file__).with_name("campaign_types.json")).read_text())
TYPE_DEFS = {t["id"]: t for t in CAMPAIGN_TYPES["types"]}
LEGACY_TYPES = CAMPAIGN_TYPES["legacy"]
TYPES = set(TYPE_DEFS)
SEGMENTS = {"customer", "prospect"}
TIERS = {"ic", "leader"}
SIDES = {"technical", "business"}
VARIANT_KEYS = {f"{t}_{s}" for t in TIERS for s in SIDES} | {"leader", "ic", "technical", "business", "default"}


def campaigns_dir():
    return data_dir() / "campaigns"


def campaign_dir(campaign_id):
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{2,60}", campaign_id or ""):
        raise KitError(f"Bad campaign id {campaign_id!r}")
    return campaigns_dir() / campaign_id


def slug(name, month=None):
    s = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:40].strip("-")
    return f"{month or format(date.today(), '%Y-%m')}-{s or 'campaign'}"


def locked_steps(spec):
    """Steps 1..N that were sent before the campaign was imported; never sent or edited again."""
    return int((spec.get("imported") or {}).get("steps_sent", 0))


def new(name, kind, profile, month=None):
    kind = LEGACY_TYPES.get(kind, kind)
    if kind not in TYPES:
        raise KitError(f"type must be one of {sorted(TYPES)}")
    cid = slug(name, month)
    path = campaign_dir(cid) / "campaign.json"
    if path.exists():
        raise KitError(f"Campaign {cid} already exists")
    spec = {
        "id": cid, "name": name, "type": kind, "theme": "", "cta": "", "links": [],
        "audience": {"owners": list(profile.get("book") or []), "segments": ["customer"], "include_leads": False,
                     "tiers": ["ic", "leader"], "sides": ["technical"], "accounts": [],
                     "max_per_account": profile["limits"]["max_per_account"]},
        "variants": {}, "followups": [],
        "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
    if kind == "event":
        spec["event"] = {"name": "", "date": "", "url": ""}
    save(spec)
    return spec


def load(campaign_id):
    path = campaign_dir(campaign_id) / "campaign.json"
    if not path.exists():
        raise KitError(f"No campaign {campaign_id}. List them with `snowball-campaigns list`.")
    spec = json.loads(path.read_text())
    spec["type"] = LEGACY_TYPES.get(spec.get("type"), spec.get("type"))
    return spec


def _https(url):
    return str(url or "").startswith("https://")


def type_problems(spec):
    """What this campaign's type still needs (campaign_types.json). Checked before the first email
    and on publish, never for follow-ups of a campaign already under way."""
    t = TYPE_DEFS.get(LEGACY_TYPES.get(spec.get("type"), spec.get("type")))
    if not t:
        return [f"type must be one of: {', '.join(x['label'] for x in CAMPAIGN_TYPES['types'])}"]
    ev, links = spec.get("event") or {}, [l for l in spec.get("links") or [] if _https(l.get("url"))]
    have = {"event.name": bool(ev.get("name")), "event.date": bool(ev.get("date")),
            "event.link": _https(ev.get("url")) or bool(links), "link": bool(links),
            "theme": bool(str(spec.get("theme") or "").strip()),
            "link_or_ask": bool(links) or bool(str(spec.get("cta") or "").strip())}
    return [CAMPAIGN_TYPES["checks"][k] for k in t["required"] if not have.get(k)]


def save(spec):
    write_private(campaign_dir(spec["id"]) / "campaign.json", json.dumps(spec, indent=1))


def read_json(campaign_id, name, default=None):
    path = campaign_dir(campaign_id) / name
    return json.loads(path.read_text()) if path.exists() else default


def write_json(campaign_id, name, value):
    write_private(campaign_dir(campaign_id) / name, json.dumps(value, indent=1, default=str))


def all_ids():
    root = campaigns_dir()
    return sorted(p.name for p in root.iterdir() if (p / "campaign.json").exists()) if root.exists() else []


def validate(spec, profile, *, need_copy=True):
    """Return a list of problems. Empty list = valid."""
    p = []
    if LEGACY_TYPES.get(spec.get("type"), spec.get("type")) not in TYPES:
        p.append(f"type must be one of {sorted(TYPES)}")
    a = spec.get("audience") or {}
    if not a.get("owners"):
        p.append("audience.owners is empty (whose book?)")
    if not set(a.get("segments") or []) or set(a.get("segments") or []) - SEGMENTS:
        p.append("audience.segments must be customer and/or prospect")
    if set(a.get("tiers") or []) - TIERS or not a.get("tiers"):
        p.append("audience.tiers must be ic and/or leader")
    if set(a.get("sides") or []) - SIDES or not a.get("sides"):
        p.append("audience.sides must be technical and/or business")
    for link in spec.get("links") or []:
        if not str(link.get("url", "")).startswith("https://"):
            p.append(f"link {link.get('label')!r} must be https")
    if spec.get("type") == "event" and not locked_steps(spec):
        ev = spec.get("event") or {}
        if not ev.get("name") or not ev.get("date"):
            p.append("event.name and event.date are required for an event invite")
    if need_copy:
        variants = spec.get("variants") or {}
        if not variants:
            p.append("no email variants written yet")
        for key, v in variants.items():
            if key not in VARIANT_KEYS:
                p.append(f"unknown variant key {key!r} (use e.g. leader_technical, ic_business, default)")
            if v.get("locked"):
                continue
            if not str(v.get("subject", "")).strip():
                p.append(f"variant {key}: subject missing")
            if not v.get("paragraphs"):
                p.append(f"variant {key}: paragraphs missing")
    followups = spec.get("followups") or []
    cap = profile["limits"]["max_followups"]
    if len(followups) > cap:
        p.append(f"{len(followups)} follow-ups; the limit is {cap} per campaign")
    gap = profile["limits"]["followup_gap_business_days"]
    for i, f in enumerate(followups, 2):
        if f.get("locked"):
            continue
        if int(f.get("after_business_days", 0)) < gap:
            p.append(f"follow-up {i - 1}: after_business_days must be at least {gap}")
        if need_copy and not f.get("variants"):
            p.append(f"follow-up {i - 1}: no copy")
    return p
