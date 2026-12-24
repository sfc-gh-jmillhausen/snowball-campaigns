"""snowball-campaigns command line. Every command prints JSON for the skills to read.

Order for a campaign:
  new -> (write copy in campaign.json) -> audience-sql/audience-load -> verify -> lint -> publish
  -> prepare ID (show the preview) -> approve ID --batch B --digest D --confirm APPROVE (only on the user's yes)
  -> status / followups / approve-followups / stop-followups / cancel -> report
Without the app: batch ID --step N -> safe-email-send prepare/preview/approve.
People: people-sql -> people-load FILE -> people [ACCOUNT] / linkedin. Board: board ID [--move EMAIL --to STAGE].
Or run `snowball-campaigns app` for the local app.
"""
import argparse
import json
import sys

from . import __version__, service
from . import spec as specs
from .config import KitError


def parser():
    root = argparse.ArgumentParser(prog="snowball-campaigns", description=__doc__,
                                   formatter_class=argparse.RawDescriptionHelpFormatter)
    root.add_argument("--version", action="version", version=__version__)
    sub = root.add_subparsers(dest="command", required=True)
    a = sub.add_parser("app", help="Open the local Snowball Campaigns app")
    a.add_argument("--port", type=int, default=0)
    a.add_argument("--no-open", action="store_true")
    i = sub.add_parser("init", help="Create or update your profile (no network)")
    for flag in ("name", "first-name", "email", "role", "book", "timezone", "intro", "signature-html", "signature-text",
                 "mail-tester-user", "glockapps-project-id", "tests", "snowflake-connection", "footer-address", "never-accounts",
                 "verification-cache", "sender-cmd", "state-schema", "snowflake-warehouse", "app-url"):
        i.add_argument(f"--{flag}")
    for flag in ("campaign-gap-days", "max-followups", "daily-cap"):
        i.add_argument(f"--{flag}", type=int)
    sub.add_parser("doctor", help="Check profile, sender, keys")
    sub.add_parser("connections", help="Snowflake connections saved on this Mac (no sign-in)")
    sub.add_parser("practice", help="Create a fictional self-only practice batch (never sends)")
    n = sub.add_parser("new", help="Start a campaign file")
    n.add_argument("name")
    n.add_argument("--type", required=True, choices=sorted(specs.TYPES | set(specs.LEGACY_TYPES)))
    sub.add_parser("list")
    sub.add_parser("types", help="The campaign types, what each needs and its default ask")
    ideas = sub.add_parser("ideas-sql", help="SQL for upcoming events and a snapshot of your book")
    ideas.add_argument("--days", type=int, default=60)
    ideas.add_argument("--geo", default="NoAM")
    context = sub.add_parser("account-context", help="Index authorized local account files by account ID (paths only)")
    context.add_argument("action", choices=["configure", "refresh", "candidates"])
    context.add_argument("values", nargs="*", help="configure: folders; candidates: one Salesforce account ID")
    for name, help_ in (("audience-sql", "Print the audience SQL"), ("verify", "ZeroBounce the included people"),
                        ("lint", "Copy and spam checks on every step/version"), ("readout", "HTML: who gets what, why, exact email"),
                        ("status", "Sent, replies, follow-ups due"), ("audience", "Run the audience query on Snowhouse"),
                        ("replies", "Replies, auto-replies and bounces to review")):
        c = sub.add_parser(name, help=help_)
        c.add_argument("id")
        if name == "audience-sql":
            c.add_argument("--pad", action="store_true", help="add a pad column so the SQL tool saves the result to a file")
    al = sub.add_parser("audience-load", help="Apply guardrails to an audience result file")
    al.add_argument("id")
    al.add_argument("file")
    for name in ("test", "test-result"):
        t = sub.add_parser(name)
        t.add_argument("id")
        t.add_argument("--step", type=int, default=1)
        t.add_argument("--variant", required=True)
        t.add_argument("--kind", required=True, choices=["mail-tester", "glockapps"])
    b = sub.add_parser("batch", help="Build the send batch for a step (gated)")
    b.add_argument("id")
    b.add_argument("--step", type=int, default=1)
    b.add_argument("--max", type=int)
    u = sub.add_parser("unsubscribe", help="Add to do-not-email and suppress in the sender")
    u.add_argument("email")
    u.add_argument("--reason", default="Replied unsubscribe")
    o = sub.add_parser("outcome", help="Record a meeting, registration or opportunity")
    o.add_argument("id")
    o.add_argument("email")
    o.add_argument("kind", choices=["meeting", "registered", "opportunity"])
    o.add_argument("--note")
    im = sub.add_parser("import", help="Turn emails already sent into a campaign you can continue")
    im.add_argument("name")
    im.add_argument("--type", required=True, choices=sorted(specs.TYPES | set(specs.LEGACY_TYPES)))
    im.add_argument("--source", action="append", required=True,
                    help="sender source_id prefix, optionally @STEP (e.g. snowball:<id>: or holidata-followup:@2)")
    im.add_argument("--followup-suffix", help="source_id suffix marking the next step (e.g. #followup)")
    im.add_argument("--dry-run", action="store_true", help="show what would be imported")
    for name in ("import-sql",):
        sub.add_parser(name, help="SQL to refresh imported people from Snowhouse").add_argument("id")
    il = sub.add_parser("import-load", help="Fill imported people from the Snowhouse result and re-check opt-outs")
    il.add_argument("id")
    il.add_argument("file")
    os_ = sub.add_parser("opps-sql", help="SQL: opps created at touched accounts since the first send")
    os_.add_argument("ids", nargs="*")
    r = sub.add_parser("report", help="HTML results across campaigns")
    r.add_argument("ids", nargs="*")
    r.add_argument("--opps", help="result file of the opps-sql query")
    r.add_argument("--window")
    sub.add_parser("people-sql", help="SQL for Manager-and-up people at every account in your book")
    pl = sub.add_parser("people-load", help="Load the people-sql result file (your book's people)")
    pl.add_argument("file")
    pp = sub.add_parser("people", help="Accounts in your book, or one account's people")
    pp.add_argument("account", nargs="?", help="account id or part of the name")
    li = sub.add_parser("linkedin", help="Set your LinkedIn status for a person")
    li.add_argument("person")
    li.add_argument("status", choices=["NONE", "PENDING", "CONNECTED"])
    li.add_argument("--url", help="https://www.linkedin.com/in/... (empty string clears)")
    bd = sub.add_parser("board", help="Pipeline board counts, or move people to a stage")
    bd.add_argument("id")
    bd.add_argument("--move", nargs="+", metavar="EMAIL")
    bd.add_argument("--to", metavar="STAGE_ID")
    sg = sub.add_parser("signature", help="Copy your signature from your Gmail Sent mail (read-only; sends nothing)")
    sg.add_argument("action", choices=["import"])
    ky = sub.add_parser("keys", help="Save an API key to the Keychain through a macOS window (no Terminal needed)")
    ky.add_argument("action", choices=["set", "share"], help="set: this Mac only. share: app owner stores the team's key in the app")
    ky.add_argument("name", choices=["zerobounce", "glockapps"])
    ky.add_argument("--role", help="share: the Snowflake role that owns the app")
    pl = sub.add_parser("pull", help="Copy a campaign from the Snowball app to this Mac before changing it")
    pl.add_argument("id")
    pb = sub.add_parser("publish", help="Send a campaign you created or changed here to the Snowball app")
    pb.add_argument("id")
    pr = sub.add_parser("prepare", help="Build a send from the app's campaign and show what would go out (sends nothing)")
    pr.add_argument("id")
    pr.add_argument("--step", type=int, default=1)
    ap = sub.add_parser("approve", help="Queue a prepared send, only after the user's explicit yes to that preview")
    ap.add_argument("id")
    ap.add_argument("--batch", required=True)
    ap.add_argument("--digest", required=True)
    ap.add_argument("--confirm", required=True)
    fu = sub.add_parser("followups", help="Follow-up copy waiting for approval (sends nothing)")
    fu.add_argument("id")
    fu.add_argument("--step", type=int)
    af = sub.add_parser("approve-followups", help="Schedule follow-ups, only after the user's yes to that copy")
    af.add_argument("id")
    af.add_argument("--step", type=int)
    af.add_argument("--digest", required=True)
    af.add_argument("--confirm", required=True)
    sub.add_parser("stop-followups", help="Stop every follow-up of a campaign from sending on its own").add_argument("id")
    sub.add_parser("cancel", help="Cancel a queued batch approved on this Mac").add_argument("batch")
    sd = sub.add_parser("sender", help="Connect this Mac's sender to the Snowball app in Snowhouse")
    sd.add_argument("action", choices=["install", "uninstall", "run", "once", "status", "migrate"])
    rs = sub.add_parser("reset", help="Wipe Snowball from this Mac to try setup again (lists only, unless --confirm RESET)")
    rs.add_argument("--confirm")
    rs.add_argument("--keep-install", action="store_true", help="keep the kit download and tools; wipe settings, Gmail and the connection")
    rs.add_argument("--keys", action="store_true", help="also remove ZeroBounce/GlockApps keys saved on this Mac")
    rs.add_argument("--force", action="store_true", help="wipe even with approved emails still waiting to send")
    return root


def dispatch(a):
    c = a.command
    if c == "account-context":
        from . import account_context
        if a.action == "configure":
            return account_context.configure(a.values)
        if a.values and (a.action != "candidates" or len(a.values) != 1):
            raise KitError("Only candidates takes one account ID")
        if a.action == "candidates":
            if not a.values:
                raise KitError("Give the Salesforce account ID")
            return account_context.candidates(a.values[0])
        return account_context.refresh()
    if c == "app":
        from .app.server import serve
        return serve(port=a.port, open_browser=not a.no_open)
    if c == "sender":
        from . import agent, launch
        if a.action == "run":
            return agent.run()
        if a.action == "once":
            # Progress on stderr (stdout stays one JSON line): a browser sign-in can sit for minutes unseen.
            print("Signing in to Snowhouse. If a browser tab opened, finish signing in there.", file=sys.stderr, flush=True)
            sh = agent.Snowhouse(service.load_profile())
            print("Signed in. Checking in with the Snowball app and syncing your history...", file=sys.stderr, flush=True)
            out = agent.once(sh, agent.load_state(), {})
            agent.clear_sign_in()  # signed in here, so the background sender can stop waiting
            return {k: (len(v) if isinstance(v, list) else v) for k, v in out.items()}
        if a.action == "migrate":
            return agent.migrate()
        return getattr(launch, a.action)()
    if c == "reset":
        from . import reset
        return reset.run(confirm=a.confirm, keep_install=a.keep_install, keys=a.keys, force=a.force)
    if c == "types":
        from . import spec as specs
        return {"types": specs.CAMPAIGN_TYPES["types"], "rule": "Use only these types."}
    if c == "signature":
        from . import agent
        return agent.import_signature(service.load_profile())
    if c == "keys":
        if a.action == "share":
            from . import agent
            if a.name != "zerobounce":
                raise KitError("Only the ZeroBounce key can be shared with the team")
            return agent.share_key(a.name, role=a.role)
        return service.set_key(a.name)
    if c in ("pull", "publish"):
        from . import agent
        return agent.pull_campaign(a.id) if c == "pull" else agent.publish_campaign(a.id)
    if c in ("prepare", "approve", "followups", "approve-followups", "stop-followups", "cancel"):
        from . import approvals
        if c == "prepare":
            return approvals.prepare(a.id, a.step)
        if c == "approve":
            return approvals.approve(a.id, a.batch, a.digest, a.confirm)
        if c == "followups":
            return approvals.followups(a.id, a.step)
        if c == "approve-followups":
            return approvals.approve_followups(a.id, a.digest, a.confirm, a.step)
        if c == "stop-followups":
            return approvals.stop_followups(a.id)
        return approvals.cancel(a.batch)
    if c == "init":
        fields = {k: v for k, v in vars(a).items() if k != "command"}
        return service.init(**fields)
    if c == "practice":
        from .practice import build
        return build()
    simple = {"doctor": service.doctor, "list": service.list_campaigns, "connections": service.connections}
    if c in simple:
        return simple[c]()
    if c == "new":
        return service.new(a.name, a.type)
    if c == "ideas-sql":
        return service.ideas_sql(a.days, a.geo)
    if c == "audience-sql":
        return service.audience_sql(a.id, a.pad)
    per_id = {"verify": service.verify_audience, "lint": service.lint, "readout": service.readout,
              "status": service.status, "audience": service.audience_snow, "replies": service.replies}
    if c in per_id:
        return per_id[c](a.id)
    if c == "audience-load":
        return service.audience_load(a.id, a.file)
    if c == "test":
        return service.test_start(a.id, a.step, a.variant, a.kind)
    if c == "test-result":
        return service.test_result(a.id, a.step, a.variant, a.kind)
    if c == "batch":
        return service.build_batch(a.id, a.step, a.max)
    if c == "unsubscribe":
        return service.unsubscribe(a.email, a.reason)
    if c == "outcome":
        return service.outcome(a.id, a.email, a.kind, a.note)
    if c == "import":
        if a.dry_run:
            steps, sent, by_step = service.import_preview(a.source, a.followup_suffix)
            return {"people": len(steps), "sent": len(sent), "sent_by_step": by_step}
        return service.import_campaign(a.name, a.type, a.source, a.followup_suffix)
    if c == "import-sql":
        return service.import_sql(a.id)
    if c == "import-load":
        return service.import_load(a.id, a.file)
    if c == "opps-sql":
        return service.opps_sql(a.ids)
    if c == "report":
        return service.report(a.ids, a.opps, a.window)
    if c == "people-sql":
        return service.people_sql()
    if c == "people-load":
        return service.people_load(a.file)
    if c == "people":
        return _people(a.account)
    if c == "linkedin":
        return service.linkedin_set(a.person, a.status, a.url)
    if c == "board":
        if a.move:
            if not a.to:
                raise KitError("--move needs --to STAGE_ID")
            return service.board_move(a.id, a.move, a.to)
        b = service.board(a.id)
        return {"campaign": b["campaign"], "stages": [{**s, "count": b["counts"].get(s["id"], 0)} for s in b["stages"]],
                "stopped": b["counts"].get("stopped", 0)}
    raise KitError(f"Unknown command {c}")


def _account_id(text):
    """An account id, or a unique part of an account name in your book."""
    if text.startswith("001"):
        return text
    hits = [a for a in service.people_accounts()["accounts"] if text.lower() in a["account"].lower()]
    if len(hits) != 1:
        names = ", ".join(a["account"] for a in hits[:8])
        raise KitError(f"{len(hits)} accounts match {text!r}" + (f": {names}" if names else ""))
    return hits[0]["account_id"]


def _people(account):
    if not account:
        return service.people_accounts()
    d = service.people_account(_account_id(account))
    return {"account": d["account"], "account_id": d["account_id"], "people": [
        {"id": p["id"], "name": p["name"], "title": p["title"], "level": d["levels"][p["level"]],
         "linkedin": p["linkedin"], "last_emailed": (p["touches"][0]["name"] if p["touches"] else None),
         "replied": p["replied"]} for p in d["people"]]}


def main(argv=None):
    args = parser().parse_args(argv)
    try:
        result = dispatch(args)
    except KitError as err:
        print(json.dumps({"error": str(err)}), file=sys.stderr)
        raise SystemExit(2)
    if result is not None:
        print(json.dumps(result, indent=1, default=str))


if __name__ == "__main__":
    main()
