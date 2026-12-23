#!/usr/bin/env bash
# PostToolUse hook for Edit/Write: type-check the packages the changed file
# belongs to and hand the errors back to Claude (exit 2). Nix files are
# formatted.
#
# No TypeScript formatting: upstream follows no formatter, so running one would
# rewrite whole files and bury every change in noise when syncing the fork.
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
*.nix) packages=() ;;
*) exit 0 ;;
esac

# `direnv export` rather than `direnv exec`: exec prints the devshell banner on
# stderr, which would end up in front of the errors handed to Claude.
cd "$root" && eval "$(direnv export bash 2>/dev/null)"

if [ "${#packages[@]}" -eq 0 ]; then
  nixfmt "$f"
  exit
fi

status=0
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
