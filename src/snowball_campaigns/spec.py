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
  "send_on": "2027-01-04",             optional: when the user wants the first email to go out
  "audience": {
    "owners": ["Avery Owner"],          account owners (defaults to your book)
    "segments": ["customer", "prospect"],
    "include_leads": true,
    "tiers": ["ic", "leader"],
    "sides": ["technical", "business"],
    "accounts": [],                      optional Salesforce account ids to narrow to
    "exclude_accounts": [],              optional Salesforce account ids or exact account names to leave out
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
# A first email dressed up as a reply or forward. Follow-ups get "Re:" from the kit, never from the copy.
FAKE_THREAD = re.compile(r"^\s*(re|fwd?)\s*:", re.I)
SEGMENTS = {"customer", "prospect"}
TIERS = {"ic", "leader"}
SIDES = {"technical", "business"}
VARIANT_KEYS = {f"{t}_{s}" for t in TIERS for s in SIDES} | {"leader", "ic", "technical", "business", "default"}
ACCOUNT_ID = re.compile(r"001[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?")
ACCOUNT_VARIANT = re.compile(r"account_001[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?_(?:leader_technical|leader_business|ic_technical|ic_business|leader|ic|technical|business|default)")


def valid_variant(key):
    return key in VARIANT_KEYS or bool(ACCOUNT_VARIANT.fullmatch(key))
# Every field the kit and the app read. Anything else is a typo or an invented field that would be
# silently ignored (an account the user asked to leave out still getting the email), so it's an error.
FIELDS = {"id", "name", "type", "theme", "cta", "links", "email_links", "event", "send_on", "audience", "variants", "account_variants",
          "followups", "created_at", "imported", "series", "renamed_at"}
AUDIENCE_FIELDS = {"owners", "segments", "include_leads", "tiers", "sides", "accounts", "exclude_accounts",
                   "max_per_account"}
EVENT_FIELDS = {"name", "date", "url", "time", "timezone", "where"}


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
        "email_links": kind != "update",
        "audience": {"owners": list(profile.get("book") or []), "segments": ["customer"], "include_leads": False,
                     "tiers": ["ic", "leader"], "sides": ["technical"], "accounts": [],
                     "max_per_account": profile["limits"]["max_per_account"]},
        "variants": {}, "followups": [],
        "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
    if kind == "event":
        spec["event"] = {"name": "", "date": "", "url": "", "time": "", "timezone": "", "where": ""}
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
    have = _have(spec)
    return [CAMPAIGN_TYPES["checks"][k] for k in t["required"] if not have.get(k)]


def type_warnings(spec):
    """Recommended details still missing (an invite with no start time). Shown, never blocking."""
    t = TYPE_DEFS.get(LEGACY_TYPES.get(spec.get("type"), spec.get("type")))
    if not t or locked_steps(spec):
        return []
    have = _have(spec)
    return [CAMPAIGN_TYPES["checks"][k] for k in t["recommended"] if k in CAMPAIGN_TYPES["checks"] and not have.get(k)]


def _have(spec):
    ev, links = spec.get("event") or {}, [l for l in spec.get("links") or [] if _https(l.get("url"))]
    return {"event.name": bool(ev.get("name")), "event.date": bool(ev.get("date")),
            "event.url": _https(ev.get("url")) or bool(links), "link": bool(links),
            "event.time": bool(ev.get("time")), "event.timezone": bool(ev.get("timezone")),
            "event.where": bool(ev.get("where")),
            "theme": bool(str(spec.get("theme") or "").strip()),
            "link_or_ask": bool(links) or bool(str(spec.get("cta") or "").strip())}


def max_followups(spec, profile):
    """Follow-ups allowed: the type's cap (campaign_types.json) or the profile limit, whichever is lower."""
    t = TYPE_DEFS.get(LEGACY_TYPES.get(spec.get("type"), spec.get("type"))) or {}
    return min(int(t.get("max_followups", 3)), int(profile["limits"]["max_followups"]))


def variant_for(spec, account_id, tier, side):
    """Account-specific copy wins when explicitly mapped; legacy persona fallback is unchanged."""
    from .audience import variant_key

    mapping = spec.get("account_variants") or {}
    mapped = mapping.get(account_id or "") if isinstance(mapping, dict) else None
    if mapped:
        for key in (f"{tier}_{side}", tier, side, "default"):
            if key in mapped:
                return mapped[key]
    if mapping:
        return None
    return variant_key(tier, side, spec.get("variants") or {})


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
    for where, fields, allowed in (("", spec, FIELDS), ("audience.", a, AUDIENCE_FIELDS),
                                   ("event.", spec.get("event") or {}, EVENT_FIELDS)):
        for key in sorted(set(fields) - allowed):
            p.append(f"unknown field {where}{key} (allowed: {', '.join(sorted(allowed))})")
    for key in ("accounts", "exclude_accounts"):
        if not isinstance(a.get(key) or [], list) or not all(isinstance(x, str) and x.strip() for x in a.get(key) or []):
            p.append(f"audience.{key} must be a list of Salesforce account ids" + (" or account names" if key == "exclude_accounts" else ""))
    if spec.get("send_on"):
        try:
            date.fromisoformat(str(spec["send_on"]))
        except ValueError:
            p.append("send_on must be a date like 2027-01-04")
    if not a.get("owners"):
        p.append("audience.owners is empty (whose book?)")
    if not set(a.get("segments") or []) or set(a.get("segments") or []) - SEGMENTS:
        p.append("audience.segments must be customer and/or prospect")
    if set(a.get("tiers") or []) - TIERS or not a.get("tiers"):
        p.append("audience.tiers must be ic and/or leader")
    if set(a.get("sides") or []) - SIDES or not a.get("sides"):
        p.append("audience.sides must be technical and/or business")
    if "email_links" in spec and not isinstance(spec["email_links"], bool):
        p.append("email_links must be true or false")
    mapped = spec.get("account_variants")
    if mapped is not None and not isinstance(mapped, dict):
        p.append("account_variants must map account IDs to copy versions")
        mapped = {}
    mapped = mapped or {}
    if mapped and spec.get("followups"):
        p.append("Account-aware copy needs a separately reviewed follow-up plan; remove follow-ups for this pilot")
    if mapped and not a.get("accounts"):
        p.append("Account-aware copy needs explicit Salesforce account IDs in audience.accounts")
    if mapped and set(a.get("accounts") or []) != set(mapped):
        p.append("Account-aware pilot needs a verified email version for every selected account")
    if mapped and len(mapped) > 5:
        p.append("Account-aware pilot is limited to five accounts; review the copy before expanding")
    if mapped and (spec.get("type") not in ("update", "event") or not spec.get("links")):
        p.append("Account-aware pilot needs a product or event source link")
    if spec.get("type") == "event" and spec.get("email_links") is False:
        p.append("Event invitations need their registration link in the email")
    if mapped and any(not str(version).startswith("account_") for choices in mapped.values()
                      if isinstance(choices, dict) for version in choices.values()):
        p.append("Account-aware pilot cannot use generic email versions")
    if mapped:
        selected_roles = {f"{tier}_{side}" for tier in (a.get("tiers") or []) for side in (a.get("sides") or [])}
        for account_id, choices in mapped.items():
            if isinstance(choices, dict):
                for role in selected_roles:
                    tier, side = role.split("_", 1)
                    if not any(key in choices for key in (role, tier, side, "default")):
                        p.append(f"account_variants: {account_id} lacks account-specific copy for {role}")
    for account_id, choices in mapped.items():
        if not ACCOUNT_ID.fullmatch(account_id):
            p.append(f"account_variants: invalid Salesforce account ID {account_id!r}")
        if not isinstance(choices, dict) or not choices or set(choices) - VARIANT_KEYS:
            p.append(f"account_variants: invalid role mapping for {account_id}")
            continue
        for key, version in choices.items():
            if not isinstance(version, str) or version not in (spec.get("variants") or {}):
                p.append(f"account_variants: {account_id} {key} needs an existing email version")
            elif version.startswith("account_") and not version.startswith(f"account_{account_id}_"):
                p.append(f"account_variants: {account_id} {key} maps another account's email")
            elif version.startswith("account_") and version != f"account_{account_id}_{key}":
                p.append(f"account_variants: {account_id} {key} maps the wrong role")
    mapped_keys = {version for choices in mapped.values() if isinstance(choices, dict)
                   for version in choices.values() if isinstance(version, str)}
    selected_accounts = set(a.get("accounts") or [])
    for account_id in mapped:
        if selected_accounts and account_id not in selected_accounts:
            p.append(f"account_variants: {account_id} is outside the selected accounts")
    for key in (spec.get("variants") or {}):
        if key.startswith("account_") and key not in mapped_keys:
            p.append(f"account_variants: {key} is not assigned to an account")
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
            if not valid_variant(key):
                p.append(f"unknown variant key {key!r} (use e.g. leader_technical, ic_business, default)")
            if v.get("locked"):
                continue
            if not str(v.get("subject", "")).strip():
                p.append(f"variant {key}: subject missing")
            elif FAKE_THREAD.match(str(v.get("subject"))):
                p.append(f"variant {key}: the subject can't start with Re: or Fwd: (it would pass for a reply)")
            if not v.get("paragraphs"):
                p.append(f"variant {key}: paragraphs missing")
            if spec.get("type") == "update" and spec.get("email_links") is False and any(
                    re.search(r"https?://|\]\(", str(paragraph), re.I) for paragraph in v.get("paragraphs") or []):
                p.append(f"variant {key}: source-only product updates cannot include links in the email")
    followups = spec.get("followups") or []
    # Follow-ups that already went out (imported) never count against a lower cap.
    cap = max(max_followups(spec, profile), sum(1 for f in followups if f.get("locked")))
    if len(followups) > cap:
        label = (TYPE_DEFS.get(LEGACY_TYPES.get(spec.get("type"), spec.get("type"))) or {}).get("label", "this campaign")
        p.append(f"{len(followups)} follow-ups; the limit is {cap} for {label}")
    gap = profile["limits"]["followup_gap_business_days"]
    for i, f in enumerate(followups, 2):
        if f.get("locked"):
            continue
        if int(f.get("after_business_days", 0)) < gap:
            p.append(f"follow-up {i - 1}: after_business_days must be at least {gap}")
        if need_copy and not f.get("variants"):
            p.append(f"follow-up {i - 1}: no copy")
    return p
