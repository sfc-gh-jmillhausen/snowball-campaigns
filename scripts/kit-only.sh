#!/bin/sh
# Keep only the kit in this copy: the app's code (web/, sql/) runs in Snowflake, so a Mac that sends
# doesn't need it. Git leaves those folders out from now on, through every daily update. Safe to run
# again. To work on the app itself, use a separate full clone that never runs this.
set -eu
REPO="${1:-$(cd "$(dirname "$0")/.." && pwd)}"
[ -e "$REPO/.git" ] || exit 0
git -C "$REPO" sparse-checkout set --no-cone '/*' '!/web/' '!/sql/'
