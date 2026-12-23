# Sourced by the hooks. Prints the checkout that holds $1, or nothing when the
# file is outside this project.
#
# Derived from the file, not from CLAUDE_PROJECT_DIR: a session can edit a jj
# workspace that lives outside the directory it was started in.
project_root() {
  local dir
  dir=$(dirname "$1")
  while [ "$dir" != / ] && [ "$dir" != . ]; do
    if [ -f "$dir/mcp-server/server.ts" ] && [ -d "$dir/firefox-extension" ]; then
      printf '%s\n' "$dir"
      return
    fi
    dir=$(dirname "$dir")
  done
}
