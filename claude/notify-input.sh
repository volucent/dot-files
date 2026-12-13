#!/usr/bin/env bash
# Claude Code Stop hook. Pass message text as data, never as AppleScript.
input=$(cat)
session=$(jq -r '.session_id // empty' <<< "$input")
cwd=$(jq -r '.cwd // empty' <<< "$input")
preview=$(jq -r '(.last_assistant_message // "") | split("\n")[0][:80] // ""' <<< "$input")
body=$(bash "$(dirname "$0")/session-name.sh" "$session")
if [ -n "$cwd" ]; then
  parent=$(dirname "$cwd")
  body="$body  ${parent##*/}/${cwd##*/}"
fi
if [ -n "$preview" ]; then
  body+=$'\n'"$preview"
fi

if [ "$(uname -s)" = Darwin ]; then
  osascript - "$body" <<'APPLESCRIPT'
on run argv
  display notification (item 1 of argv) with title "Claude Code"
end run
APPLESCRIPT
elif command -v notify-send >/dev/null; then
  notify-send -u normal -h int:transient:1 "Claude Code" "$body"
else
  printf '\a' >&2
fi
