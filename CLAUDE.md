# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

The toolchain (Node.js, `typescript-language-server`, Biome, `treefmt`) comes from the flake devShell, loaded by direnv (`.envrc`).

### Installation

```bash
npm install  # Install all dependencies (includes subproject dependencies)
```

### Build

```bash
npm run build  # Build all projects using nx
```

### Individual project builds

```bash
# MCP Server
cd mcp-server && npm run build

# Firefox Extension
cd firefox-extension && npm run build
```

### Test

```bash
cd firefox-extension && npm test
cd firefox-extension && npx jest -t "capture-screenshot"  # Tests matching a name
```

### Type-check

```bash
cd mcp-server && npx tsc --noEmit
cd firefox-extension && npx tsc --noEmit  # esbuild does not check types, so the build passes without this
```

### Format

```bash
nix fmt           # treefmt: Biome (TS/JS/JSON/CSS), Prettier (HTML/Markdown/YAML), shfmt, dockerfmt, nixfmt
nix flake check   # Fails when a file is not formatted
```

### Try the extension in Firefox

```bash
cd firefox-extension && npm run build && npx web-ext run
```

### Start MCP Server

```bash
cd mcp-server && npm start
```

### Use the MCP server from Claude Code

`.mcp.json` runs the built `mcp-server` as `firefox`. It needs `EXTENSION_SECRET=<key from the extension's options page>` in `.env` (gitignored, never read it).

### Package DXT

```bash
cd mcp-server && npm run pack-dxt
```

## Architecture

This is a monorepo with three main components:

1. **mcp-server**: Node.js MCP server that communicates with Claude Desktop and the browser extension via WebSocket
2. **firefox-extension**: Firefox browser extension that executes browser actions
3. **common**: Shared TypeScript interfaces for message passing between server and extension

### Communication Flow

- MCP Server ↔ Claude Desktop: MCP protocol over stdio
- MCP Server ↔ Firefox Extension: WebSocket with authentication via shared secret
- Extension uses Firefox WebExtensions API for browser control

### Key Files

- `mcp-server/server.ts`: Main MCP server with tool definitions
- `mcp-server/browser-api.ts`: WebSocket server the extension connects to
- `firefox-extension/background.ts`: Extension background script
- `firefox-extension/message-handler.ts`: Handles server messages and executes browser actions
- `common/server-messages.ts`: Messages sent from server to extension
- `common/extension-messages.ts`: Messages sent from extension to server

### Authentication

The extension generates a random secret key that must be configured in the MCP server's environment as `EXTENSION_SECRET`.

### Ports

A server takes the first free port of `WS_PORT_RANGE` (8089 to 8098), and the extension connects to every server it finds there, so several clients share the browser. The range is declared twice, in `mcp-server/browser-api.ts` and `firefox-extension/extension-config.ts`: `common` only holds types, the server cannot import values from it. `EXTENSION_PORT` forces a single port; outside the range, it must also be listed on the options page.

### Development Notes

- Uses esbuild for extension bundling
- The options page is styled with Tailwind CSS v4: utilities in `options.html` and `options.ts`, shared components in `options.css`, built to `dist/options.css` by `npm run build`. No inline styles; `options.ts` marks errors with `data-error`. It shows inside `about:addons`: colors derive from the text color to follow the theme, and `browser_style` is off because Firefox's own sheet would override Tailwind's layers
- TypeScript throughout with shared interfaces
- Jest for testing (extension only)
- Nx for monorepo management
- Extension requires user consent for accessing webpage content by default
- `origin` is a fork of `upstream` (`eyalzh/browser-control-mcp`). Upstream uses no formatter, this fork does: when a sync conflicts, take the upstream side, reapply the fork's change, then run `nix fmt`

### CI

- `build.yaml` (reusable) checks the code with plain Node.js and Biome (version from the `$schema` of `biome.json`, to keep equal to the flake's), then packs the extension and the MCP server's DXT. With `sign`, Mozilla signs the extension (unlisted channel, secrets `WEB_EXT_API_KEY` and `WEB_EXT_API_SECRET`)
- `ci.yaml` runs it on every push and pull request. On `main`, it replaces what changed in the single `edge` pre-release and moves the `edge` tag. Nix only runs `nix flake check`, when the flake or a file that only treefmt covers changed
- `release.yml` runs it on a `v1.2.3` tag and publishes both packages in one standard release

Installed extensions update from the `updates.json` of their own channel, so the add-on ID in `firefox-extension/manifest.json` must not change. `firefox-extension/web-ext-config.cjs` lists what stays out of the package.

To release, set the version in the three `package.json`, both `manifest.json` and `mcp-server/server.ts`, land it on `main`, then push the tag on that commit. It must be higher than the last one: edge builds are numbered `<version>.<run>`, above `<version>`.

### Claude Code hooks

`.claude/settings.json` wires two hooks on `Edit`/`Write`:

- `pre-edit.sh` blocks edits to `dist/`, `node_modules/` and lockfiles
- `post-edit.sh` formats the file with treefmt, then type-checks the touched package (both packages for `common/`). The type-check needs `npm install` to have been run in the checkout
