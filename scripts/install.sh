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

"$UV" tool install --force --editable "$REPO/vendor/safe-email-send" >/dev/null
"$UV" tool install --force --editable "$REPO" >/dev/null

SKILLS="$HOME/.snowflake/cortex/skills.json"
mkdir -p "$(dirname "$SKILLS")"
[ -f "$SKILLS" ] && cp "$SKILLS" "$SKILLS.bak"
/usr/bin/python3 - "$SKILLS" "$REPO/skills" "$REPO/vendor/safe-email-send/skills" <<'PY'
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
