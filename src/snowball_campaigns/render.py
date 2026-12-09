"""Turn campaign copy into the exact email each person gets.

Every email: "Hi <First>!", the variant's paragraphs ([label](https://...) links allowed,
{account} becomes the person's company), the campaign links, the sender's first name, then a
short footer with the unsubscribe line and postal address. The sender (safe-email-send)
appends the full signature.
Follow-ups reuse the first email's subject as "Re: ..." and thread under it.
"""
import html
import re

MD_LINK = re.compile(r"\[([^\]]+)\]\((https://[^)\s]+)\)")
UNSUBSCRIBE = 'If you\'d rather not get these, reply "unsubscribe" and I\'ll take you off my list.'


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
    if step == 1:
        for link in spec.get("links") or []:
            text.append(f"{link['label']}: {link['url']}")
            htm.append(f'<p><a href="{html.escape(link["url"], quote=True)}">{html.escape(link["label"])}</a></p>')
    sign = profile.get("first_name") or (profile.get("name") or "").split(" ")[0]
    text.append(sign)
    htm.append(f"<p>{html.escape(sign)}</p>")
    foot = [UNSUBSCRIBE] + ([profile["footer_address"]] if profile.get("footer_address") else [])
    if extra_line:
        foot.append(extra_line)  # deliverability test id (GlockApps), test sends only
    text.append("\n".join(foot))
    htm.append('<p style="font-size:12px;color:#6b7280;">' + "<br>".join(html.escape(f) for f in foot) + "</p>")
    return subject, "\n\n".join(text), '<div dir="ltr">' + "".join(htm) + "</div>"
