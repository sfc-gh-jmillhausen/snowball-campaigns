"""Local web app for Snowball Campaigns. Python stdlib only.

Security model (it can send email, so it's strict):
- Binds 127.0.0.1 only, random port by default.
- Each launch makes a random session token. The browser gets it in the URL fragment
  (never sent over the network), and every /api call must send it as X-Session-Token.
- Host must be 127.0.0.1/localhost on our port (blocks DNS rebinding); POSTs also need a
  matching Origin and a JSON body, so other websites can't trigger actions.
- Approve only works for a batch id + digest this session has previewed.
- All rules live in service.py; the app can't do anything the CLI wouldn't allow.
"""
import hmac
import json
import re
import secrets
import sys
import threading
import traceback
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from .. import service
from ..config import KitError, data_dir

STATIC = Path(__file__).resolve().parent / "static"
FILES = {"/": ("index.html", "text/html; charset=utf-8"), "/app.js": ("app.js", "text/javascript; charset=utf-8"),
         "/people.js": ("people.js", "text/javascript; charset=utf-8"),
         "/board.js": ("board.js", "text/javascript; charset=utf-8"),
         "/app.css": ("app.css", "text/css; charset=utf-8"), "/icon.png": ("icon.png", "image/png")}
MAX_BODY = 2_000_000
CID = r"([a-z0-9][a-z0-9-]{2,60})"
ACC = r"(001[A-Za-z0-9]{12,15})"


class AppState:
    def __init__(self, token):
        self.token = token
        self.previewed = set()
        self.lock = threading.Lock()  # one action at a time: campaign files and the sender ledger aren't concurrent-safe


def routes(state):
    """(method, regex, handler(match, body)). Handlers return JSON-able data."""

    def preview(m, b):
        out = service.preview(b["batch_id"])
        state.previewed.add((out["batch_id"], out["digest"]))
        return out

    def approve(m, b):
        if (b.get("batch_id"), b.get("digest")) not in state.previewed:
            raise KitError("Open the preview of this exact batch before approving it")
        return service.approve(b["batch_id"], b["digest"])

    def html_file(path):
        p = Path(path)
        return {"html": p.read_text() if p.exists() else ""}

    def result_file(path):
        """Audience/opps result files from the browser: JSON inside the user's home folder only."""
        p = Path(str(path or "")).expanduser().resolve()
        if p.suffix != ".json" or Path.home().resolve() not in p.parents or not p.is_file():
            raise KitError("Pick the .json result file the Cortex Code SQL tool saved (inside your home folder)")
        return str(p)

    return [
        ("GET", r"/api/home", lambda m, b: service.home()),
        ("GET", r"/api/doctor", lambda m, b: service.doctor()),
        ("GET", r"/api/ideas-sql", lambda m, b: service.ideas_sql()),
        ("POST", r"/api/campaigns", lambda m, b: service.new(b["name"], b["type"])),
        ("GET", rf"/api/campaigns/{CID}", lambda m, b: service.campaign_detail(m[1])),
        ("GET", rf"/api/campaigns/{CID}/audience-sql", lambda m, b: service.audience_sql(m[1], pad=True)),
        ("GET", rf"/api/campaigns/{CID}/import-sql", lambda m, b: service.import_sql(m[1])),
        ("POST", rf"/api/campaigns/{CID}/import-load",
         lambda m, b: service.import_load(m[1], result_file(b["file"]))),
        ("GET", rf"/api/campaigns/{CID}/replies", lambda m, b: service.replies(m[1])),
        ("POST", rf"/api/campaigns/{CID}/save", lambda m, b: service.save_campaign(m[1], b["patch"])),
        ("POST", rf"/api/campaigns/{CID}/audience-load",
         lambda m, b: service.audience_load(m[1], result_file(b["file"]))),
        ("POST", rf"/api/campaigns/{CID}/verify", lambda m, b: service.verify_audience(m[1])),
        ("POST", rf"/api/campaigns/{CID}/readout", lambda m, b: html_file(service.readout(m[1])["readout"])),
        ("POST", rf"/api/campaigns/{CID}/test",
         lambda m, b: service.test_start(m[1], int(b["step"]), b["variant"], b["kind"])),
        ("POST", rf"/api/campaigns/{CID}/test-result",
         lambda m, b: service.test_result(m[1], int(b["step"]), b["variant"], b["kind"])),
        ("POST", rf"/api/campaigns/{CID}/batch", lambda m, b: service.build_batch(m[1], int(b.get("step", 1)))),
        ("POST", rf"/api/campaigns/{CID}/prepare", lambda m, b: service.prepare(m[1], b["path"])),
        ("POST", rf"/api/campaigns/{CID}/outcome",
         lambda m, b: service.outcome(m[1], b["email"], b["kind"], b.get("note", ""))),
        ("POST", r"/api/preview", preview),
        ("POST", r"/api/approve", approve),
        ("POST", r"/api/cancel", lambda m, b: service.cancel(b["batch_id"])),
        ("POST", r"/api/send-now", lambda m, b: service.send_now()),
        ("POST", r"/api/resume", lambda m, b: service.resume()),
        ("POST", r"/api/daily-cap", lambda m, b: service.set_daily_cap(b["daily_cap"])),
        ("POST", r"/api/pause", lambda m, b: service.pause()),
        ("POST", r"/api/sync", lambda m, b: service.sync()),
        ("POST", r"/api/unsubscribe",
         lambda m, b: service.unsubscribe(b["email"], b.get("reason") or "Replied unsubscribe")),
        ("POST", r"/api/results", lambda m, b: {**service.report(opps_file=result_file(b["opps_file"]) if b.get("opps_file") else None,
                                                                 window=b.get("window")),
                                                **html_file(data_dir() / "results.html")}),
        ("GET", r"/api/opps-sql", lambda m, b: service.opps_sql()),
        ("GET", r"/api/people", lambda m, b: service.people_accounts()),
        ("GET", r"/api/people/sql", lambda m, b: service.people_sql()),
        ("POST", r"/api/people/load", lambda m, b: service.people_load(result_file(b["file"]))),
        ("GET", rf"/api/people/{ACC}", lambda m, b: service.people_account(m[1])),
        ("POST", r"/api/people/org", lambda m, b: service.org_set(str(b["account_id"]), b.get("person_id"), b["action"],
                                                                 b.get("manager_id"))),
        ("POST", r"/api/people/linkedin", lambda m, b: service.linkedin_set(str(b["person_id"]), b["status"], b.get("url"))),
        ("GET", rf"/api/campaigns/{CID}/board", lambda m, b: service.board(m[1])),
        ("POST", rf"/api/campaigns/{CID}/board/card", lambda m, b: service.board_card(m[1], str(b["email"]))),
        ("POST", rf"/api/campaigns/{CID}/board/move", lambda m, b: service.board_move(m[1], b["emails"], str(b["stage"]))),
        ("POST", rf"/api/campaigns/{CID}/board/stages", lambda m, b: service.board_stages(m[1], b["stages"])),
    ]


def make_handler(state, port):
    table = [(method, re.compile(pattern + r"$"), fn) for method, pattern, fn in routes(state)]
    hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
    origins = {f"http://{h}" for h in hosts}

    class Handler(BaseHTTPRequestHandler):
        server_version = "SnowballCampaigns"

        def log_message(self, fmt, *args):
            pass  # no request log: nothing needs it and it keeps campaign ids out of the terminal

        def _send(self, code, body, ctype="application/json"):
            data = body if isinstance(body, bytes) else json.dumps(body, default=str).encode()
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("X-Frame-Options", "DENY")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Content-Security-Policy",
                             "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'; "
                             "frame-src 'self' about:; connect-src 'self'; frame-ancestors 'none'")
            self.end_headers()
            self.wfile.write(data)

        def _guard(self, method):
            if self.headers.get("Host") not in hosts:
                return 403, "Bad host"
            if not self.path.startswith("/api/"):
                return None
            token = self.headers.get("X-Session-Token") or ""
            if not hmac.compare_digest(token.encode(), state.token.encode()):
                return 401, "Missing or wrong session token; reopen the app from the link in the terminal"
            if method == "POST":
                if self.headers.get("Origin") not in origins:
                    return 403, "Bad origin"
                if not (self.headers.get("Content-Type") or "").startswith("application/json"):
                    return 415, "JSON only"
            return None

        def _handle(self, method):
            bad = self._guard(method)
            if bad:
                return self._send(bad[0], {"error": bad[1]})
            path = self.path.split("?", 1)[0]
            if method == "GET" and path in FILES:
                name, ctype = FILES[path]
                return self._send(200, (STATIC / name).read_bytes(), ctype)
            for verb, rx, fn in table:
                m = rx.match(path)
                if verb == method and m:
                    break
            else:
                return self._send(404, {"error": "Not found"})
            body = {}
            if method == "POST":
                length = int(self.headers.get("Content-Length") or 0)
                if length > MAX_BODY:
                    return self._send(413, {"error": "Too large"})
                try:
                    body = json.loads(self.rfile.read(length) or b"{}")
                except ValueError:
                    return self._send(400, {"error": "Bad JSON"})
                if not isinstance(body, dict):
                    return self._send(400, {"error": "Bad JSON"})
            try:
                with state.lock:
                    return self._send(200, fn(m, body))
            except KitError as err:
                return self._send(400, {"error": str(err)})
            except KeyError as err:
                return self._send(400, {"error": f"Missing field {err}"})
            except Exception:
                traceback.print_exc(file=sys.stderr)  # local terminal only
                return self._send(500, {"error": "Something went wrong; see the terminal running the app"})

        def do_GET(self):
            self._handle("GET")

        def do_POST(self):
            self._handle("POST")

    return Handler


def build_server(port=0, token=None):
    state = AppState(token or secrets.token_urlsafe(24))
    httpd = ThreadingHTTPServer(("127.0.0.1", port), BaseHTTPRequestHandler)
    real_port = httpd.server_address[1]
    httpd.RequestHandlerClass = make_handler(state, real_port)
    return httpd, state, f"http://127.0.0.1:{real_port}/#t={state.token}"


def serve(port=0, open_browser=True):
    httpd, state, url = build_server(port)
    print(f"Snowball Campaigns is running at\n  {url}\nKeep this window open. Ctrl+C to stop.", flush=True)
    if open_browser:
        webbrowser.open(url)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()
