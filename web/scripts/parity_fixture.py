"""Write __tests__/fixtures/parity.json from the Python kit, so the TypeScript port of render,
copy lint and the copy hash can be checked against the code the sender actually runs.

  cd web && uv run --project .. python scripts/parity_fixture.py
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "src"))

from snowball_campaigns.copy_lint import check_message  # noqa: E402
from snowball_campaigns.deliverability import content_hash  # noqa: E402
from snowball_campaigns.render import render  # noqa: E402

PROFILE = {"email": "alex.seller@snowflake.com", "first_name": "Avery", "name": "Avery Seller",
           "footer_address": "Snowflake Inc., 135 Constitution Drive, Menlo Park, CA 94025"}

SPECS = [
    {
        "id": "2026-12-holidata-la", "name": "Holidata LA", "type": "event",
        "links": [{"label": "Register here", "url": "https://events.snowflake.com/holidata?city=la&x=1"}],
        "event": {"name": "Holidata", "date": "2026-12-09", "url": "https://events.snowflake.com/holidata"},
        "audience": {"owners": ["A"], "segments": ["customer"], "include_leads": False, "tiers": ["ic"], "sides": ["technical"],
                     "accounts": [], "max_per_account": 25},
        "variants": {
            "leader_technical": {"subject": "Holidata in LA on Dec 9 for {account}",
                                 "paragraphs": ["Hi there!", "We're hosting [Holidata](https://events.snowflake.com/holidata) in LA.",
                                                "Would {account}'s data team want two seats? It's <short> & sweet \"really\"."]},
            "default": {"subject": "FREE seats! ACT NOW", "paragraphs": ["We noticed your usage is up — renewal soon.",
                                                                        "Café ünïcode test, 100% sure, click here", "WOW AMAZING STUFF HERE"]},
        },
        "followups": [{"after_business_days": 3, "variants": {"default": {"paragraphs": ["Quick nudge on Holidata.", "Still keen?"]}}}],
    },
    {
        "id": "2026-12-update", "name": "Update", "type": "update", "links": [],
        "audience": {"owners": ["A"], "segments": ["customer"], "include_leads": False, "tiers": ["ic"], "sides": ["technical"],
                     "accounts": [], "max_per_account": 25},
        "variants": {"ic": {"subject": "Re: re: A short note", "paragraphs": ["Line one with a [link](http://insecure.example.com).",
                                                                               "See https://bit.ly/x and [a](https://tinyurl.com/y) and [b](https://a.com) [c](https://b.com)"]}},
        "followups": [],
    },
]

out = []
for spec in SPECS:
    for step in range(1, 2 + len(spec["followups"])):
        for key in spec["variants"]:
            for first, account in (("Alex", "Example Co"), ("Sam", None), ("Lee", "Klickly")):
                subject, text, body = render(spec, step, key, first, PROFILE, account=account)
                out.append({"spec": spec, "step": step, "key": key, "first": first, "account": account,
                            "subject": subject, "text": text, "html": body,
                            "lint": check_message(subject, text, body),
                            "hash": content_hash(spec, step, key, PROFILE) if first == "Alex" else None})

dest = Path(__file__).resolve().parents[1] / "__tests__" / "fixtures" / "parity.json"
dest.parent.mkdir(parents=True, exist_ok=True)
dest.write_text(json.dumps({"profile": PROFILE, "cases": out}, indent=1, ensure_ascii=False))
print(f"wrote {len(out)} cases to {dest}")
