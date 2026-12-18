from types import SimpleNamespace

from safe_email_send import sent_examples

ADDRESS = "pat.example@snowflake.com"


class FakeImap:
    """Sent folder keyed by Message-ID."""

    def __init__(self, by_id):
        self.by_id, self.uids, self.calls = by_id, list(by_id), []

    def login(self, *_):
        return "OK", [b""]

    def list(self):
        return "OK", [b'(\\HasNoChildren \\Sent) "/" "[Gmail]/Sent Mail"']

    def select(self, folder, readonly=False):
        self.calls.append(("select", folder, readonly))
        return "OK", [b"3"]

    def uid(self, command, *args):
        self.calls.append((command, *args))
        if command == "SEARCH":
            assert args[1:3] == ("HEADER", "Message-ID")
            mid = args[3].strip('"')
            return "OK", [str(self.uids.index(mid) + 1).encode() if mid in self.by_id else b""]
        assert command == "FETCH" and "BODY.PEEK[]<0." in args[1]
        return "OK", [(b"1 (UID 1 BODY[]<0>", self.by_id[self.uids[int(args[0]) - 1]])]

    def logout(self):
        pass


def mail(sender, body, kind="plain", to="Ana Lopez <ana@example.com>"):
    return (f"From: {sender}\r\nTo: {to}\r\nSubject: AI lab, Nov 4-5\r\nDate: Tue, 27 Oct 2026 09:14:00 -0700\r\n"
            f"MIME-Version: 1.0\r\nContent-Type: text/{kind}; charset=utf-8\r\n\r\n{body}").encode()


def run(by_id, ids):
    imap = FakeImap(by_id)
    out = sent_examples.fetch(SimpleNamespace(address=ADDRESS), "pw", ids, factory=lambda *a, **k: imap)
    return out, imap


def test_reads_only_your_own_sent_emails_by_id_as_plain_text():
    by_id = {
        "<a1@snowflake.com>": mail(ADDRESS, "Hi Ana,\r\n\r\nJoin us at the AI lab.\r\n\r\nOn Mon, Oct 26, 2026 Pat wrote:\r\n> earlier"),
        "<b2@snowflake.com>": mail(ADDRESS, "<div>Hi Sam,<br>See you there.</div><script>x()</script>", kind="html",
                                   to="Sam <sam@example.com>"),
        "<c3@snowflake.com>": mail("someone@other.example.com", "not yours"),
    }
    out, imap = run(by_id, ["<a1@snowflake.com>", "<b2@snowflake.com>", "<c3@snowflake.com>", "<missing@snowflake.com>"])
    a, b, c, missing = out["examples"]
    assert a["found"] and a["text"] == "Hi Ana,\n\nJoin us at the AI lab." and a["to"] == {"name": "Ana Lopez", "email": "ana@example.com"}
    assert a["subject"] == "AI lab, Nov 4-5" and a["at"].startswith("2026-10-27T09:14")
    assert b["text"] == "Hi Sam,\nSee you there." and "<" not in b["text"]
    assert not c["found"] and "text" not in c and not missing["found"]
    assert out["sent"] == 0
    assert ("select", '"[Gmail]/Sent Mail"', True) in imap.calls
    assert all(call[0] in ("select", "SEARCH", "FETCH") for call in imap.calls)  # never STORE, COPY or EXPUNGE


def test_ignores_ids_that_could_inject_imap_syntax_and_caps_the_count():
    out, imap = run({}, ['<x" OR ALL@evil.example.com>', "not-an-id", *[f"<n{i}@snowflake.com>" for i in range(20)]])
    assert len(out["examples"]) == sent_examples.MAX_IDS
    assert all('"' not in call[3].strip('"') for call in imap.calls if call[0] == "SEARCH")


def test_no_ids_never_opens_the_mailbox():
    calls = []
    out = sent_examples.fetch(SimpleNamespace(address=ADDRESS), "pw", ["junk"], factory=lambda *a, **k: calls.append(1))
    assert out == {"examples": [], "sent": 0} and not calls
