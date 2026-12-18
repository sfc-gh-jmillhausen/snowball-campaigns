"""Read-only: a few of your own sent emails, looked up by Message-ID, as plain text.

The app shows these as "what went out" for a campaign step. Bounded on every side: at most 12
messages, each fetched with BODY.PEEK in one fixed-size piece from Sent selected read-only, and only
plain text leaves (any HTML is reduced to text here). Nothing in the mailbox changes.
"""

import html
import imaplib
import re
import ssl
from email import policy
from email.parser import BytesParser
from email.utils import getaddresses, parsedate_to_datetime

from .imap_sync import ok
from .signature import _sent_folder

MAX_IDS, MAX_BYTES, MAX_TEXT = 12, 262144, 6000
# A Message-ID with nothing IMAP could read as syntax (no quotes, spaces or brackets inside).
MESSAGE_ID = re.compile(r"<[^<>\s\"\\]{1,250}@[^<>\s\"\\]{1,250}>")
# Where a reply starts quoting the earlier email.
QUOTE = re.compile(r"^(On .{5,200} wrote:|-{2,} ?Original Message ?-{2,}|>)", re.M)
TAGS = re.compile(r"<(script|style)\b.*?</\1>|<[^>]+>", re.S | re.I)
BREAKS = re.compile(r"<(br|/p|/div|/li|/tr|/h\d)\b[^>]*>", re.I)


def _text(msg):
    part = msg.get_body(preferencelist=("plain", "html"))
    if part is None:
        return ""
    body = part.get_content()
    if part.get_content_type() == "text/html":
        body = html.unescape(TAGS.sub("", BREAKS.sub("\n", body)))
    body = body.replace("\r\n", "\n")
    m = QUOTE.search(body)
    if m:
        body = body[:m.start()]
    return re.sub(r"\n{3,}", "\n\n", body).strip()[:MAX_TEXT]


def _who(msg):
    people = getaddresses([str(v) for v in msg.get_all("To", [])])
    if not people:
        return {"name": "", "email": ""}
    name, addr = people[0]
    return {"name": name.strip()[:120], "email": addr.strip().lower()[:200]}


def _when(msg):
    try:
        return parsedate_to_datetime(str(msg["Date"])).isoformat()
    except Exception:
        return None


def fetch(config, password, message_ids, factory=imaplib.IMAP4_SSL):
    ids = [i for i in dict.fromkeys(message_ids) if MESSAGE_ID.fullmatch(i)][:MAX_IDS]
    out = []
    if not ids:
        return {"examples": out, "sent": 0}
    server = factory("imap.gmail.com", 993, ssl_context=ssl.create_default_context(), timeout=30)
    try:
        ok(server.login(config.address, password), "login")
        ok(server.select(_sent_folder(server), readonly=True), "read-only selection")
        for mid in ids:
            found = ok(server.uid("SEARCH", None, "HEADER", "Message-ID", f'"{mid}"'), "sent search")
            uids = found[0].split() if found and isinstance(found[0], bytes) else []
            if not uids or len(uids) > 5:
                out.append({"message_id": mid, "found": False})
                continue
            response = ok(server.uid("FETCH", uids[-1].decode("ascii"), f"(UID BODY.PEEK[]<0.{MAX_BYTES}>)"),
                          "bounded sent fetch")
            raw = next((e[1] for e in response if isinstance(e, tuple) and isinstance(e[1], bytes)), None)
            if not raw:
                out.append({"message_id": mid, "found": False})
                continue
            msg = BytesParser(policy=policy.default).parsebytes(raw)
            senders = {a.lower() for _, a in getaddresses([str(v) for v in msg.get_all("From", [])])}
            if config.address.lower() not in senders:
                out.append({"message_id": mid, "found": False})
                continue
            out.append({"message_id": mid, "found": True, "subject": str(msg["Subject"] or "")[:300],
                        "to": _who(msg), "at": _when(msg), "text": _text(msg)})
    finally:
        try:
            server.logout()
        except Exception:
            pass
    return {"examples": out, "sent": 0}
