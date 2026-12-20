#!/bin/sh
# One step for the setup skill: uv (if missing), both tools, and the kit's skills in Cortex Code.
# Safe to run again: it reinstalls the tools (so new dependencies arrive) and adds skills only once.
set -eu
REPO="$(cd "$(dirname "$0")/.." && pwd)"
# Only the kit on this Mac: the app's code runs in Snowflake.
sh "$REPO/scripts/kit-only.sh" "$REPO"

if ! command -v uv >/dev/null 2>&1 && [ ! -x "$HOME/.local/bin/uv" ]; then
  curl -LsSf https://astral.sh/uv/install.sh | sh >/dev/null
fi
UV="$(command -v uv || echo "$HOME/.local/bin/uv")"
TOOLS="$("$UV" tool dir)"

# Each tool keeps the Python it already runs on: macOS ties its Keychain items (the Gmail app code) to
# that exact program, so switching would bring back a password prompt. A new install on a Mac without
# Apple's developer tools uses uv's own Python, because /usr/bin/python3 there only offers to install them.
install_tool() {
  py=""
  if [ -f "$TOOLS/$1/pyvenv.cfg" ]; then
    home="$(sed -n 's/^home = //p' "$TOOLS/$1/pyvenv.cfg")"
    [ -x "$home/python3" ] && py="$home/python3"
  fi
  if [ -n "$py" ]; then
    "$UV" tool install --force --python "$py" --editable "$2" >/dev/null
  elif xcode-select -p >/dev/null 2>&1; then
    "$UV" tool install --force --editable "$2" >/dev/null
  else
    "$UV" tool install --force --managed-python --python 3.13 --editable "$2" >/dev/null
  fi
}
install_tool safe-email-send "$REPO/vendor/safe-email-send"
install_tool snowball-campaigns "$REPO"

SKILLS="$HOME/.snowflake/cortex/skills.json"
mkdir -p "$(dirname "$SKILLS")"
[ -f "$SKILLS" ] && cp "$SKILLS" "$SKILLS.bak"
# The kit's own Python, never /usr/bin/python3 (see above).
"$TOOLS/snowball-campaigns/bin/python" - "$SKILLS" "$REPO/skills" "$REPO/vendor/safe-email-send/skills" <<'PY'
import json, os, sys
path, *dirs = sys.argv[1:]
data = json.load(open(path)) if os.path.exists(path) else {}
paths = data.setdefault("paths", [])
for d in dirs:
    if d not in paths:
        paths.append(d)
json.dump(data, open(path, "w"), indent=2)
PY

BIN="$HOME/.local/bin"
echo "{\"installed\": true, \"snowball_campaigns\": \"$("$BIN/snowball-campaigns" --version 2>/dev/null || echo missing)\", \"safe_email_send\": \"$("$BIN/safe-email-send" --version 2>/dev/null || echo missing)\", \"skills\": \"$SKILLS\"}"
