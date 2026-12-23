#!/usr/bin/env bash
# PostToolUse hook for Edit/Write: format the changed file with treefmt, then
# type-check the packages it belongs to and hand the errors back to Claude
# (exit 2).
#
# Hook stdin: JSON with .tool_input.file_path (absolute path).

set -uo pipefail

. "$(dirname "$0")/project-root.sh"

f=$(jq -r '.tool_input.file_path // empty')
[ -z "$f" ] && exit 0

root=$(project_root "$f")
[ -z "$root" ] && exit 0

case "${f#"$root/"}" in
mcp-server/*.ts) packages=(mcp-server) ;;
firefox-extension/*.ts) packages=(firefox-extension) ;;
common/*.ts) packages=(mcp-server firefox-extension) ;;
*) packages=() ;;
esac

# `direnv export` rather than `direnv exec`: exec prints the devshell banner on
# stderr, which would end up in front of the errors handed to Claude.
cd "$root" && eval "$(direnv export bash 2>/dev/null)"

status=0
# Fails on a syntax error, which Claude has to see too.
errors=$(treefmt --quiet --no-cache --on-unmatched=debug "$f" 2>&1) || {
  printf 'treefmt:\n%s\n' "$errors" >&2
  status=2
}
for package in "${packages[@]}"; do
  tsc="$root/$package/node_modules/.bin/tsc"
  if [ ! -x "$tsc" ]; then
    echo "$package not type-checked: dependencies missing, run 'npm install' in $root" >&2
    [ "$status" -eq 0 ] && status=1
    continue
  fi
  errors=$(cd "$root/$package" && "$tsc" --noEmit --pretty false 2>&1) && continue
  printf '%s:\n%s\n' "$package" "$errors" >&2
  status=2
done
exit "$status"
