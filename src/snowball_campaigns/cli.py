"""snowball-campaigns command line. Every command prints JSON for the skills to read.

Order for a campaign:
  new -> (write copy in campaign.json) -> audience-sql/audience-load -> verify -> lint
  -> test (mail-tester, glockapps) -> readout -> batch --step 1 -> safe-email-send prepare/preview/approve
  -> status / batch --step 2..4 for follow-ups -> report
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
                 "mail-tester-user", "glockapps-project-id", "tests", "snowflake-connection", "footer-address",
                 "verification-cache", "sender-cmd"):
        i.add_argument(f"--{flag}")
    for flag in ("campaign-gap-days", "max-followups", "daily-cap"):
        i.add_argument(f"--{flag}", type=int)
    sub.add_parser("doctor", help="Check profile, sender, keys")
    n = sub.add_parser("new", help="Start a campaign file")
    n.add_argument("name")
    n.add_argument("--type", required=True, choices=sorted(specs.TYPES))
    sub.add_parser("list")
    ideas = sub.add_parser("ideas-sql", help="SQL for upcoming events and a snapshot of your book")
    ideas.add_argument("--days", type=int, default=60)
    ideas.add_argument("--geo", default="NoAM")
    for name, help_ in (("audience-sql", "Print the audience SQL"), ("verify", "ZeroBounce the included people"),
                        ("lint", "Copy and spam checks on every step/version"), ("readout", "HTML: who gets what, why, exact email"),
                        ("status", "Sent, replies, follow-ups due"), ("audience", "Run the audience via snow CLI"),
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
    os_ = sub.add_parser("opps-sql", help="SQL: opps created at touched accounts since the first send")
    os_.add_argument("ids", nargs="*")
    r = sub.add_parser("report", help="HTML results across campaigns")
    r.add_argument("ids", nargs="*")
    r.add_argument("--opps", help="result file of the opps-sql query")
    r.add_argument("--window")
    return root


def dispatch(a):
    c = a.command
    if c == "app":
        from .app.server import serve
        return serve(port=a.port, open_browser=not a.no_open)
    if c == "init":
        fields = {k: v for k, v in vars(a).items() if k != "command"}
        return service.init(**fields)
    simple = {"doctor": service.doctor, "list": service.list_campaigns}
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
    if c == "opps-sql":
        return service.opps_sql(a.ids)
    if c == "report":
        return service.report(a.ids, a.opps, a.window)
    raise KitError(f"Unknown command {c}")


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
