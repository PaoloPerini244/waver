#!/usr/bin/env bash
# Avisa que falló un workflow programado: abre un issue (o comenta el que sigue abierto), y
# GitHub le manda el mail al dueño del repo. Necesita GH_TOKEN con permiso issues: write.
#
# Uso: scripts/alert-issue.sh "<título>"
set -euo pipefail

title="$1"
run="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"
body="Falló la corrida $run ($(date -u +%Y-%m-%dT%H:%MZ))."

number=$(gh issue list --state open --search "\"$title\" in:title" --json number,title \
  --jq "map(select(.title == \"$title\"))[0].number // empty")
if [ -n "$number" ]; then
  gh issue comment "$number" --body "$body"
else
  gh issue create --title "$title" --body "$body"
fi
