#!/usr/bin/env bash
# PreToolUse hook for Edit/Write: block edits to generated files. Exits 2
# (the block code) with a stderr message pointing at the regen command.
#
# Hook stdin: JSON with .tool_input.file_path (absolute path).

set -uo pipefail

. "$(dirname "$0")/project-root.sh"

f=$(jq -r '.tool_input.file_path // empty')
[ -z "$f" ] && exit 0

root=$(project_root "$f")
[ -z "$root" ] && exit 0

case "${f#"$root/"}" in
node_modules/* | */node_modules/*) reason="installed dependency — change package.json and run 'npm install' instead" ;;
*/dist/*) reason="build output — edit the TypeScript source and run 'npm run build' instead" ;;
package-lock.json | */package-lock.json) reason="npm lockfile — use 'npm install|uninstall' in that package instead" ;;
flake.lock) reason="nix lockfile — use 'nix flake update' instead" ;;
*) exit 0 ;;
esac

echo "Refusing to edit generated file: $f" >&2
echo "Reason: $reason" >&2
exit 2
