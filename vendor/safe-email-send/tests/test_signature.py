from types import SimpleNamespace

import pytest

from safe_email_send import signature
from safe_email_send.message import validate_html

ADDRESS = "pat.example@snowflake.com"
GMAIL = (
    '<div dir="ltr">Thanks for the time today.<br clear="all"><div><br></div>'
    '<span class="gmail_signature_prefix">-- </span><br>'
    '<div dir="ltr" class="gmail_signature" data-smartmail="gmail_signature"><div dir="ltr">'
    '<font face="arial" color="#29b5e8"><b>Pat Example</b></font><div>Sales Engineer | '
    '<a href="https://www.snowflake.com" onclick="steal()">Snowflake</a></div>'
    '<img src="https://ci3.googleusercontent.com/logo.png" width="120" height="30" onerror="x()">'
    '<img src="http://tracker.example.com/pixel.gif"><script>alert(1)</script>'
    '<div style="position:absolute">hidden</div></div></div></div>'
    '<div class="gmail_quote"><div class="gmail_signature">Someone else</div></div>'
)


def test_extracts_only_the_signature_cleaned_to_allowed_html():
    out_html, out_text = signature.with_address(signature.extract(GMAIL), ADDRESS)
    assert "Pat Example" in out_text and "Sales Engineer" in out_text and ADDRESS in out_text
    assert "Thanks for the time" not in out_text and "Someone else" not in out_text
    for bad in ("onclick", "onerror", "<script", "http://tracker", "position", "<font"):
        assert bad not in out_html
    assert 'src="https://ci3.googleusercontent.com/logo.png"' in out_html
    validate_html(out_html, allow_signature_images=True)  # the sender accepts it


def test_no_signature_returns_none():
    assert signature.extract("<div>Just a note, no signature.</div>") is None


class FakeImap:
    def __init__(self, bodies):
        self.bodies, self.calls = bodies, []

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
            return "OK", [" ".join(str(i + 1) for i in range(len(self.bodies))).encode()]
        assert command == "FETCH" and "BODY.PEEK[]<0." in args[1]
        return "OK", [(b"1 (UID 1 BODY[]<0>", self.bodies[int(args[0]) - 1])]

    def logout(self):
        pass


def mail(sender, html_body):
    return (f"From: {sender}\r\nTo: a@example.com\r\nSubject: hi\r\nMIME-Version: 1.0\r\n"
            f"Content-Type: text/html; charset=utf-8\r\n\r\n{html_body}").encode()


def test_from_sent_is_read_only_and_picks_the_common_signature():
    imap = FakeImap([mail(ADDRESS, GMAIL), mail(ADDRESS, GMAIL), mail("other@example.com", GMAIL.replace("Pat", "Mallory"))])
    out = signature.from_sent(SimpleNamespace(address=ADDRESS), "pw", factory=lambda *a, **k: imap)
    assert out["found"] and "Pat Example" in out["text"] and "Mallory" not in out["text"] and out["sent"] == 0
    assert ("select", '"[Gmail]/Sent Mail"', True) in imap.calls
    assert all(c[0] in ("select", "SEARCH", "FETCH") for c in imap.calls)  # never STORE, COPY or EXPUNGE


@pytest.mark.parametrize("bodies", [[], [mail(ADDRESS, "<div>No signature here</div>")]])
def test_from_sent_without_a_signature(bodies):
    out = signature.from_sent(SimpleNamespace(address=ADDRESS), "pw", factory=lambda *a, **k: FakeImap(bodies))
    assert out["found"] is False
