"""Turn campaign copy into the exact email each person gets.

Every email: "Hi <First>!", the variant's paragraphs ([label](https://...) links allowed,
{account} becomes the person's company), event/content links and the sender's first name. Product
update links document the claim for review, not a reason to put a link in a personal email. No
unsubscribe line or postal address: these read as personal emails. The sender (safe-email-send)
appends the full signature.
Follow-ups reuse the first email's subject as "Re: ..." and thread under it.
"""
import html
import re

MD_LINK = re.compile(r"\[([^\]]+)\]\((https://[^)\s]+)\)")


def step_copy(spec, step, key, thread_subject=None):
    """(subject, paragraphs) for step 1..4 and a variant key, falling back to default.

    Follow-ups reply in the person's real thread when `thread_subject` (what they actually
    got last) is known; imported campaigns sent several subjects, so this matters there.
    """
    if step == 1:
        v = spec["variants"][key]
        return v["subject"], v["paragraphs"]
    f = spec["followups"][step - 2]["variants"]
    v = f.get(key) or f.get("default") or next(iter(f.values()))
    first = thread_subject or spec["variants"][key]["subject"]
    return "Re: " + re.sub(r"^(re:\s*)+", "", first, flags=re.I), v["paragraphs"]


def _md_html(p):
    out, i = [], 0
    for m in MD_LINK.finditer(p):
        out.append(html.escape(p[i:m.start()]))
        out.append(f'<a href="{html.escape(m.group(2), quote=True)}">{html.escape(m.group(1))}</a>')
        i = m.end()
    out.append(html.escape(p[i:]))
    return "".join(out)


def render(spec, step, key, first, profile, extra_line=None, account="Example Co", thread_subject=None):
    subject, paragraphs = step_copy(spec, step, key, thread_subject)
    body = [p.strip().replace("{account}", account or "your team") for p in paragraphs
            if p.strip() and not re.match(r"^(hi|hey|hello) [^ ]+[!,]?$", p.strip(), re.I)]
    subject = subject.replace("{account}", account or "your team")
    paras = [f"Hi {first}!", *body]
    text = [MD_LINK.sub(lambda m: f"{m.group(1)} ({m.group(2)})", p) for p in paras]
    htm = [f"<p>{_md_html(p)}</p>" for p in paras]
    # Older campaigns had no email_links field and included links; preserve their approved copy.
    if step == 1 and spec.get("email_links", True):
        links = spec.get("links") or []
        if spec.get("type") == "event" and not links and (spec.get("event") or {}).get("url"):
            links = [{"label": "Register", "url": spec["event"]["url"]}]
        for link in links:
            text.append(f"{link['label']}: {link['url']}")
            htm.append(f'<p><a href="{html.escape(link["url"], quote=True)}">{html.escape(link["label"])}</a></p>')
    sign = profile.get("first_name") or (profile.get("name") or "").split(" ")[0]
    text.append(sign)
    htm.append(f"<p>{html.escape(sign)}</p>")
    if extra_line:  # deliverability test id (GlockApps), test sends only
        text.append(extra_line)
        htm.append(f'<p style="font-size:12px;color:#6b7280;">{html.escape(extra_line)}</p>')
    return subject, "\n\n".join(text), '<div dir="ltr">' + "".join(htm) + "</div>"
