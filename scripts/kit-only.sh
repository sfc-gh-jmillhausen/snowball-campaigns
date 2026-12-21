#!/bin/sh
# Keep only the kit in this copy: the app's code (web/, sql/) runs in Snowflake, so a Mac that sends
# doesn't need it. Git leaves those folders out from now on, through every daily update. Safe to run
# again. To work on the app itself, use a separate full clone that never runs this.
set -eu
REPO="${1:-$(cd "$(dirname "$0")/.." && pwd)}"
[ -e "$REPO/.git" ] || exit 0
# Never trim a copy someone works on the app in: installed app packages, or unsaved changes to web/ or sql/.
if [ -d "$REPO/web/node_modules" ] || [ -n "$(git -C "$REPO" status --porcelain -- web sql)" ]; then
  echo "kit-only: $REPO has app work in web/ or sql/, so it stays a full copy" >&2
  exit 0
fi
git -C "$REPO" sparse-checkout set --no-cone '/*' '!/web/' '!/sql/'
