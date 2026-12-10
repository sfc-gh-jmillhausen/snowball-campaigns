"""Read the user's Gmail signature from their own Sent mail. Read-only and bounded.

Gmail marks the signature of every message composed in Gmail with class="gmail_signature". This
takes it from recent sent messages, keeps only HTML the sender allows (message.SafeHTML) and builds a
plain-text version. Nothing in the mailbox changes: Sent is selected read-only and fetched with
BODY.PEEK in fixed-size pieces.
"""

import html
import imaplib
import re
import ssl
from collections import Counter
from email import policy
from email.parser import BytesParser
from email.utils import getaddresses
from html.parser import HTMLParser
from urllib.parse import urlsplit

from .config import SafetyError
from .imap_sync import ok
from .message import SafeHTML, validate_html

LIMIT, MAX_BYTES = 25, 262144
VOID = {"br", "img", "hr", "meta", "wbr", "input", "link", "col", "area", "source"}
BAD_CSS = re.compile(r"url|expression|@|\\|display\s*:|visibility|opacity|position", re.I)
BLOCK = {"div", "p", "tr", "li", "table", "ul", "ol"}


class _Signature(HTMLParser):
    """Copies the first gmail_signature element outside a quoted reply, cleaned to allowed HTML."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.stack, self.capture, self.done = [], None, False
        self.out, self.text = [], []

    def _quoted(self):
        return any("gmail_quote" in cls.split() for _, cls in self.stack)

    def handle_starttag(self, tag, attrs):
        cls = dict(attrs).get("class") or ""
        if tag not in VOID:
            self.stack.append((tag, cls))
        if self.done:
            return
        if self.capture is None:
            if "gmail_signature" in cls.split() and not self._quoted():
                self.capture = len(self.stack)
            return
        self._emit_start(tag, attrs)

    def _emit_start(self, tag, attrs):
        if tag == "br":
            self.out.append("<br>")
            self.text.append("\n")
            return
        if tag == "img":
            src = dict(attrs).get("src") or ""
            u = urlsplit(src)
            if u.scheme == "https" and u.hostname and not (u.query or u.fragment or u.username):
                alt = dict(attrs).get("alt") or ""
                size = "".join(f' {k}="{html.escape(v)}"' for k, v in attrs if k in ("width", "height") and v and v.isdigit())
                self.out.append(f'<img src="{html.escape(src)}" alt="{html.escape(alt)}"{size}>')
            return
        tag = "span" if tag == "font" else tag
        if tag not in SafeHTML.TAGS:
            return  # keep the text, drop the element
        keep = []
        for name, value in attrs:
            if value is None:
                continue
            if name == "href" and tag == "a":
                u = urlsplit(value)
                if u.scheme in ("https", "mailto", "tel") and (u.scheme != "https" or u.netloc):
                    keep.append((name, value))
            elif name == "style" and not BAD_CSS.search(value) and "<" not in value:
                keep.append((name, value))
            elif name in SafeHTML.ATTRS - {"class", "style"}:
                keep.append((name, value))
        self.out.append(f"<{tag}" + "".join(f' {k}="{html.escape(v)}"' for k, v in keep) + ">")

    def handle_endtag(self, tag):
        if tag in VOID:
            return
        depth = len(self.stack)
        while self.stack and self.stack[-1][0] != tag:
            self.stack.pop()  # unclosed children
        if self.stack:
            self.stack.pop()
        if self.capture is not None and not self.done:
            if depth <= self.capture:
                self.done = True
                return
            out = "span" if tag == "font" else tag
            if out in SafeHTML.TAGS:
                self.out.append(f"</{out}>")
            if out in BLOCK:
                self.text.append("\n")

    def handle_data(self, data):
        if self.capture is not None and not self.done:
            self.out.append(html.escape(data))
            self.text.append(data)


def extract(html_body):
    """(html, text) of the signature in one sent message, or None."""
    p = _Signature()
    try:
        p.feed(html_body)
        p.close()
    except Exception:
        return None
    text = re.sub(r"[ \t]+\n", "\n", re.sub(r"\n{3,}", "\n\n", "".join(p.text))).strip()
    if not text:
        return None
    return "".join(p.out).strip(), text


def with_address(sig, address):
    """The sender requires the address in both versions; add a line with it if it's missing."""
    out_html, out_text = sig
    if address not in out_text:
        out_text += "\n" + address
    if address not in out_html:
        out_html += f'<div><a href="mailto:{html.escape(address)}">{html.escape(address)}</a></div>'
    return out_html, out_text


def _sent_folder(server):
    for entry in ok(server.list(), "LIST"):
        if isinstance(entry, bytes):
            m = re.fullmatch(rb'\(([^)]*)\) (?:NIL|"(?:[^"\\]|\\.)*") (.+)', entry)
            if m and b"\\sent" in m[1].lower().split():
                return m[2].decode("ascii")
    return '"[Gmail]/Sent Mail"'


def from_sent(config, password, factory=imaplib.IMAP4_SSL, limit=LIMIT):
    server = factory("imap.gmail.com", 993, ssl_context=ssl.create_default_context(), timeout=30)
    found = []
    try:
        ok(server.login(config.address, password), "login")
        ok(server.select(_sent_folder(server), readonly=True), "read-only selection")
        data = ok(server.uid("SEARCH", None, "ALL"), "sent search")
        if len(data) != 1 or not isinstance(data[0], bytes) or len(data[0]) > 2_000_000:
            raise SafetyError("Sent folder search result too large")
        for uid in [int(x) for x in data[0].split()][-limit:][::-1]:
            response = ok(server.uid("FETCH", str(uid), f"(UID BODY.PEEK[]<0.{MAX_BYTES}>)"), "bounded sent fetch")
            raw = next((e[1] for e in response if isinstance(e, tuple) and isinstance(e[1], bytes)), None)
            if not raw:
                continue
            msg = BytesParser(policy=policy.default).parsebytes(raw)
            senders = {a.lower() for _, a in getaddresses([str(v) for v in msg.get_all("From", [])])}
            part = msg.get_body(preferencelist=("html",)) if config.address in senders else None
            if part is None:
                continue
            try:
                sig = extract(part.get_content())
            except Exception:
                sig = None
            if sig:
                found.append(sig)
    finally:
        try:
            server.logout()
        except Exception:
            pass
    if not found:
        return {"found": False, "checked_messages": limit, "sent": 0}
    best, _ = Counter(found).most_common(1)[0]
    out_html, out_text = with_address(best, config.address)
    try:
        validate_html(out_html, allow_signature_images=True)
    except SafetyError as e:
        return {"found": False, "reason": str(e), "sent": 0}
    return {"found": True, "html": out_html, "text": out_text, "from_messages": len(found), "sent": 0}
