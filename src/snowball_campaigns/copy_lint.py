"""Built-in copy and spam checks. Errors block the send; warnings are shown in the readout.

Customer-safe rules (from earlier Snowball campaigns) plus common spam-filter triggers.
"""
import re
from urllib.parse import urlsplit

from .render import render

ERRORS = [
    (re.compile("[\u2014\u2013]"), "em/en dash"),
    (re.compile(r"\b(hard|harder|hardest|difficult|pain|painful|struggl\w*)\b", re.I), "negative framing"),
    (re.compile(r"\b(renewal|contract|telemetry|churn\w*|at[- ]risk|health score|consumption)\b", re.I), "internal term"),
    (re.compile(r"\b(we|I) (noticed|see|saw) (that )?(you|your)\b", re.I), "implies watching their usage"),
    (re.compile(r"\byour (usage|queries|credits|bill|spend)\b", re.I), "usage reference"),
    (re.compile(r"slack\.com|atlassian|jira|seismic|compass|PLT-\d+|snowflakecomputing\.app", re.I), "internal link or system"),
    (re.compile(r"\b(PrPr|PuPr|roadmap)\b"), "internal jargon"),
    (re.compile(r"\bin return\b", re.I), "transactional phrasing"),
    (re.compile(r"\{\{|\}\}|\{first\}"), "unfilled placeholder"),
]
SPAM = re.compile(r"\b(free|guarantee\w*|act now|limited time|click here|risk[- ]free|winner|urgent|100%|"
                  r"no obligation|special promotion|buy now|order now|cash|\$\$+|double your)\b", re.I)
ACRONYMS = {"AI", "ML", "SQL", "BI", "AWS", "GCP", "API", "CEO", "CTO", "CIO", "CDO", "VP", "ETL", "LLM", "SE",
            "AE", "GA", "UI", "PII", "ROI", "SDK", "IT", "US", "PT", "ET", "CT", "MT", "NYC", "LA", "SF", "RSVP",
            "FAQ", "PDF", "SaaS", "CSV", "JSON", "MCP", "GPU", "CPU", "OK", "Q&A", "AM", "PM", "DBT", "IAM"}
MAX_LINKS = 3
MAX_WORDS = 180
MAX_SUBJECT = 60  # phones cut the subject off around here
# Subjects that say nothing about what's inside: anywhere in the subject, or the whole subject.
GENERIC = re.compile(r"\b(quick question|touching base|circling back|just checking in|reaching out|quick chat)\b", re.I)
VAGUE = re.compile(r"^(hi|hello|hey|update|quick update|news|checking in|following up)\W*$", re.I)


def check_message(subject, text, html_body):
    """[(level, message)] for one rendered email."""
    out = []
    visible = re.sub(r"<[^>]+>", " ", html_body)
    for value, where in ((subject, "subject"), (text, "body")):
        for pattern, why in ERRORS:
            m = pattern.search(value)
            if m:
                out.append(("error", f"{where}: {why} ({m.group(0)!r})"))
        m = SPAM.search(value)
        if m:
            out.append(("error" if where == "subject" else "warn", f"{where}: spam-trigger word ({m.group(0)!r})"))
    urls = re.findall(r'href="([^"]+)"', html_body)
    if len(urls) > MAX_LINKS:
        out.append(("error", f"{len(urls)} links (max {MAX_LINKS}); spam filters penalize link-heavy mail"))
    for url in urls:
        parts = urlsplit(url)
        if parts.scheme != "https" or not parts.netloc:
            out.append(("error", f"link must be https: {url}"))
        if re.search(r"bit\.ly|tinyurl|t\.co/|goo\.gl", url):
            out.append(("error", f"link shorteners hurt deliverability: {url}"))
    if "!" in subject or (subject.isupper() and len(subject) > 4):
        out.append(("error", "subject: no exclamation marks or ALL CAPS"))
    if len(subject) > MAX_SUBJECT:
        out.append(("warn", f"subject is {len(subject)} characters; phones cut it off around {MAX_SUBJECT}"))
    topic = re.sub(r"^(\s*re:\s*)+", "", subject, flags=re.I)
    m = GENERIC.search(topic) or VAGUE.match(topic)
    if m:
        out.append(("warn", f"subject: generic ({m.group(0).strip()!r}); say what's in it for them"))
    caps = [w for w in re.findall(r"\b[A-Z]{3,}\b", text) if w not in ACRONYMS]
    if len(caps) > 2:
        out.append(("warn", f"ALL CAPS words: {', '.join(sorted(set(caps))[:5])}"))
    bangs = text.count("!") - 1  # the greeting has one
    if bangs > 1:
        out.append(("warn", f"{bangs} exclamation marks after the greeting"))
    words = len(re.findall(r"\w+", visible))
    if words > MAX_WORDS:
        out.append(("warn", f"{words} words; short emails get more replies (aim under {MAX_WORDS})"))
    return out


def lint_campaign(spec, profile):
    """Lint every step x variant with a sample first name. Returns {"<step>:<variant>": [...]}.
    Steps sent before an import are history, not copy to check."""
    results = {}
    steps = 1 + len(spec.get("followups") or [])
    done = int((spec.get("imported") or {}).get("steps_sent", 0))
    for step in range(done + 1, steps + 1):
        for key in spec.get("variants") or {}:
            subject, text, body = render(spec, step, key, "Alex", profile)
            results[f"{step}:{key}"] = check_message(subject, text, body)
    return results


def has_errors(results):
    return any(level == "error" for items in results.values() for level, _ in items)
