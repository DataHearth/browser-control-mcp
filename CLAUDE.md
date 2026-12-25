# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

The Taskfile holds every command; `task` lists them. The toolchain (`task`, Node.js, `typescript-language-server`, Biome, `treefmt`) comes from the flake devShell, loaded by direnv (`.envrc`).

- `task build` (`build:server`, `build:extension`): installs the dependencies when a lockfile changed, and skips what is up to date
- `task check`: everything CI must pass (`fmt:check`, `typecheck`, `test`, `lint`). esbuild does not check types, so the build passes without `typecheck`
- `task test -- -t "capture-screenshot"`: all the server's tests, then the extension's that match a name
- `task fmt`: treefmt, so Biome (TS/JS/JSON/CSS), Prettier (HTML/Markdown/YAML), shfmt, dockerfmt, nixfmt. `nix flake check` fails when a file is not formatted
- `task dev`: the extension in a throwaway Firefox profile
- `task pack` (`pack:extension`, `pack:dxt`): the unsigned packages
- `task release VERSION=1.6.0`: pushes `main` and a tag, which publishes a release. Never run it, nor `release:tag`, without an explicit request

### Use the MCP server from Claude Code

`.mcp.json` runs the built `mcp-server` as `firefox`: after a change, `task build:server`, then `/mcp reconnect firefox`. It needs `EXTENSION_SECRET=<key from the extension's options page>` in `.env` (gitignored, never read it), where `UPLOAD_FOLDERS` goes too.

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
- `firefox-extension/navigation.ts`, `own-tabs.ts`, `own-windows.ts`: Opening, navigation and resizing, limited to the server's own tabs
- `firefox-extension/url-policy.ts`: URLs that may be loaded, and host permission patterns
- `firefox-extension/page-access.ts`: Checks to pass before a page is read
- `firefox-extension/page-reader.ts`, `page-agent.ts`, `page-tree.ts`: Structure of a page
- `firefox-extension/agent-calls.ts`, `frames.ts`, `frame-search.ts`, `page-frame.ts`: Calls to the agent of a page or of a frame; access to the frames, their search, and what the pages around them hide
- `firefox-extension/page-actions.ts`: Mouse, typing, lists, keys, uploads and scrolling, seen from the background script: checks, then wait for the effect
- `firefox-extension/page-hover.ts`, `hover-styles.ts`, `hover-selectors.ts`: The styles of `:hover` under the pointer: in the page, then from the style sheets of other sites
- `firefox-extension/page-target.ts`, `page-mouse.ts`, `page-click.ts`, `page-selection.ts`, `page-drag.ts`, `page-fields.ts`, `page-keys.ts`, `page-caret.ts`, `page-focus-order.ts`, `page-upload.ts`, `page-scroll.ts`: The same, in the page
- `firefox-extension/page-overrides.ts`, `page-popups.ts`, `new-tabs.ts`: Methods of the page replaced for the time of an action, the tabs that Firefox did not let it open, and their opening from the background script
- `mcp-server/page-batch.ts`: The tools that work in one tab, alone or as the steps of `run-page-actions`
- `mcp-server/page-wait.ts`: The pause, which asks nothing of the extension, so it has no toggle
- `mcp-server/files-to-upload.ts`: Which files may be sent, and their reading
- `mcp-server/recent-screenshots.ts`: The last screenshots, for `upload-page-screenshot`
- `mcp-server/debugging-tools.ts`, `mcp-server/page-text.ts`: The three debugging tools, and the quoting of page text in the answers
- `firefox-extension/debug-captures.ts`, `capture-log.ts`, `capture-consent.ts`: Captures of the console and of the requests: who may have them, when they end, what the toolbar button does
- `firefox-extension/console-capture.ts`, `console-messages.ts`: The console, seen from the background script
- `firefox-extension/console-hook.ts`, `console-agent.ts`, `console-values.ts`: The same, in the page
- `firefox-extension/request-capture.ts`, `request-bodies.ts`: The requests and their bodies
- `firefox-extension/redaction.ts`: Hides secrets in URLs, headers and texts
- `firefox-extension/hidden-marks.ts`: Numbers the long random values that are hidden
- `common/server-messages.ts`: Messages sent from server to extension
- `common/extension-messages.ts`: Messages sent from extension to server

### Authentication

The extension generates a random secret key that must be configured in the MCP server's environment as `EXTENSION_SECRET`. It is never sent. All signatures are HMAC-SHA256 over a JSON array that starts with the protocol name:

1. The server sends a `challenge` with its nonce
2. The extension answers `authenticate`, with its own nonce and a signature over the port and both nonces
3. The server answers `ready`, with its signature over the same values

Then every message, errors included, is signed with its direction, both nonces and a sequence number; an invalid one closes the connection. The port keeps a program on another port from relaying the handshake, so a Docker mapping must use the same port on both sides. A server serves one extension at a time and refuses the `Origin` of websites.

The protocol constants are declared twice, in `mcp-server/browser-api.ts` and `firefox-extension/client.ts`. A change to the protocol must raise its version in both, and users must then update the extension and the server together.

### URL policy and host permissions

`url-policy.ts` holds both rules. `checkUrlToLoad()` guards every URL that the server asks to load, or that an action would follow: `https:`, or `http:` for loopback hosts, without credentials, nor `*` in the host name, nor a host of the deny list. `getHostPattern()` builds the match pattern of a host permission, for the check and for the options page's dialog: without the port, because Firefox grants a pattern with a port but matches no page with it.

`checkTabAccess()` in `page-access.ts` comes before any reading of a page: deny list, then error page or unloaded tab, then the user's permission.

### Own tabs

`own-tabs.ts` keeps in memory the tabs that `open-browser-tab` created, for every connected server. Only those may be navigated or acted on, and a window may be resized only when it holds nothing else: the tabs of the user stay as they are.

A tab opened by an action is adopted when it is created during the wait of that action with the acted-on tab as `openerTabId`. The others may be the user's: a window opened with size features has no opener, so it is never adopted.

### Page agent

`page-agent.ts` is a bundle of its own (`dist/page-agent.js`), which `page-reader.ts` injects on demand in the isolated world of content scripts, then calls with JSON arguments. Injecting it again keeps the references.

- Everything it reads is untrusted: page text only enters the tree or an answer through `quote()`, so that it cannot forge a line or a reference
- A reference is `<token>-<n>`, with a random token per document. `resolveReference()` gives its element back, or an error when it is gone
- It checks `expectedOrigin` itself, since the tab may navigate after the permission check
- Go through shadow roots with `shadowRootOf()` and `pathOf()`, never `element.shadowRoot` or `assignedSlot`: these hide the closed ones, whose links and forms a click follows all the same
- `hasSecretValue()` decides which values are hidden. It only knows what the page marks (type, `autocomplete`, masked text): the texts shown to the user must not promise more
- A tree longer than one answer goes on with `offset`
- `text` and `role` search what the tree shows, never an address nor a hidden value: a match must not reveal what the tree hides
- jsdom has no layout: check a change to what is rendered, or to what an action does, in a real Firefox

### Frames

Each frame has its own agent, called through `callPageAgent(frame, …)`. A reference made in a frame ends with `@<frame ID in base 36>`, so that every tool finds the frame without another argument.

- A frame needs the access to its own site. The page around it only gives a declared address, which may redirect: `checkFrameAccess()` checks both that one, to ask the user, and the origin read in the frame
- `self.origin` is "null" in a sandboxed frame, `location.origin` in one without an address: use `pageOrigin()`
- An isolated frame (`sandbox`) without an address is read only when the page around it wrote its content (`about:srcdoc`): it then goes by the access to that page, its `site`, while its `origin` stays "about:srcdoc" for `expectedOrigin`. A `data:` frame stays closed: nothing tells who wrote it. Only `browser.scripting` reaches these frames, hence the permission, for which Firefox shows no dialog
- What a script must not do in a frame, an action must not do for it: `findForbidden()` tells what `sandbox` forbids. A tab of ours is never isolated, so it also takes `allow-popups-to-escape-sandbox`
- A page can hide or cover a frame, and the frame cannot tell. Before any action in one but scrolling, `findObstacle()` asks every page around it, up to the tab's. As in the page of a tab, only the mouse needs what it points at to be uncovered
- Secret fields are only allowed when both the tab and the frame are on loopback hosts
- `browser.tabs.onUpdated` says nothing of the loads of a frame: `describeAgain()` finds out by calling the agent again, and `hasFrameMoved` tells the server
- Coordinates are always those of the page of the tab. `findPointed()` follows them through the frames, with the access to each, down to the page that has the element: the action then runs there, as with a reference. A point never scrolls anything
- A search goes on in the frames that the user sees (`frame-search.ts`), nested ones included, and never opens the permission dialog: it tells which ones it skipped, and why. Its time limit must stay below `PAGE_RESPONSE_TIMEOUT_MS` in `mcp-server/browser-api.ts`

### Page actions

The eight tools have `enabledByDefault: false` and `actsOnPages: true`, which changes the text of the permission dialog. Before an action, in this order: toggle, own tab, `checkTabAccess()`, then in the page `expectedOrigin`, the reference, and whether a user could act on the element (visible, enabled, not covered).

- A mouse action takes a reference or a point, in CSS pixels of the visible part of the page. `locate()` applies the same checks to both, and `expectedRef` makes sure that a click gets what was inspected
- Before a click, Enter or Space, `inspectTarget()` gives the URL that it would load, for `checkUrlToLoad()`. The action gets it back as `expectedTargetUrl` and refuses when the page changed it. `linkUrlOf()` decides what a link is and where it leads: it must agree with Firefox (`:any-link`, MathML, animated SVG addresses), or the check is bypassed
- Events run code of the page: check again after each one what the next step relies on
- Events made by a script have few default actions: `page-keys.ts` does those of the keyboard itself, checked against real keys in Firefox. It never touches the clipboard
- Firefox selects nothing for the events of a script: `page-selection.ts` places the caret, extends the selection with shift, then selects a word and a paragraph, checked against a real mouse
- `run-page-actions` runs in the server, one message per step, so that no check of the extension can be skipped. Register a tool with `pageTools.register()` to allow it there, never `upload-page-files` nor `upload-page-screenshot`: an approval of the batch must not cover the sending of files. A result that the assistant must read before it goes on sets `needsLook`
- `page-drag.ts` sends the events of HTML drag and drop, or those of a mouse when nothing is draggable. The page gets no data that the isolated world puts in a `DataTransfer`: fill it through `wrappedJSObject`
- For a script, Firefox opens no tab: neither with ctrl, meta or shift, nor for `_blank` or a new name, and `window.open()` returns `null`. `findNewTab()` and `page-popups.ts` tell what was to be loaded, and `openForPage()` opens it after `checkUrlToLoad()`, one per action, never when a tab was opened or the page moved
- What an extension loads has the `SameSite=Strict` cookies of its site, which a pop-up of the page would not. So `openForPage()` opens `/robots.txt` of the page's own site first, whose content script then follows a link or sends a form: the request was compared with the one of a real click. Never load the address directly, even one of the same site: it may redirect, and Firefox then gives the `Strict` cookies to any site that the user granted. When the start fails, or for an isolated page (`self.origin` is "null"), the address goes to the assistant. What remains: the server can redirect `/robots.txt` itself, as it can any address given to `open-browser-tab`
- `page-popups.ts` follows the page for five seconds, as the activation of Firefox lasts. After `takeBlockedTab()`, what it finds comes by a message, which `handleBlockedTab()` only takes from the frame of the last action, and the next answer tells it. The data of a form may hold what the user typed: it is never logged, nor sent to the server, which gets the address of a `GET` form without its query. A form counts only when Firefox gathers its data (`formdata`) for a submission of its own, and one for a tab with a name is never sent again: Firefox may have sent it to a tab that exists. A link with a name is only opened when no other tab started to load
- Do not give the page a window of ours in place of `null`: it would no longer tell the user that the pop-up is blocked
- An older extension ignores the fields that it does not know: an option that changes what an action does is a command of its own (`insert-text`, `click-with-modifiers`, `search-page`), which it refuses
- `isTrusted` stays `false`. Only remote debugging could change it, which opens the browser to any local program: do not work around it
- `waitForNavigation()` listens before the action starts. The element is then described again (`describeElement()`), since frameworks update the page after the events
- The preparation shares one deadline, the effect has another: their sum must stay below `ACTION_RESPONSE_TIMEOUT_MS` in `mcp-server/browser-api.ts`, or an action happens after the server gave up
- Firefox only applies `:hover` to the real pointer. Each move of ours puts an attribute, random per document, on the path of the element, and `page-hover.ts` rewrites `:hover` in the rules as `:is(:hover, [attribute])`: same weight, same place. Never add nor remove a rule of the page, and change nothing before the first move
- The content script cannot read most style sheets of other sites. If the user granted the host, `hover-styles.ts` loads the sheet and only adds its rules that need the pointer: a copy comes last in the cascade, so a rule that also applies elsewhere would win there. No redirect is followed, since `fetch()` cannot check one before it goes there, and `insertCSS()` takes a tab, not a document: check that the page is the same, before and after
- When something covers the element to act on, `findSpotAnyway()` only takes the pointer back to what is around both. Never give the pointer to the element first: its own `:hover` could lift it over a cover that stops the user
- Firefox has no command that deletes a word: for ctrl+Backspace and ctrl+Delete, `edit()` changes `inputType` on the events of its own command, and on no other
- Typed text is never logged, and secret fields and lists are refused outside loopback hosts

### File upload

A misled assistant must not send private files, so each step comes before the next in `uploadFiles()` of `mcp-server/browser-api.ts`:

1. `check-upload` without files: toggle, own tab, `checkTabAccess()`, target. Before it, an error about a path would tell which files exist
2. `readFilesToUpload()`: only regular files of `UPLOAD_FOLDERS` (or of the arguments, which the DXT fills), compared by real path, without any hidden part, 10 MB in total. It checks where the opened file is, not its name, and its refusal is the same whether the file exists or not
3. `check-upload` with names and types, for `accept` and `multiple`
4. `upload-files` with the content, checked again in the page. The page never gets a path

`upload-page-screenshot` goes through the same steps and the same toggle, with an image of `recent-screenshots.ts` in place of step 2. It only takes the ID of an image that the assistant got: never let it capture one itself, which nobody would have seen before it is sent. Like the files, it stays out of `run-page-actions`.

Only these two tools reach file fields: the other actions, drops included, refuse them.

### Debugging captures

The three tools have `enabledByDefault: false` and `debugsPages: true`, which changes the text of the permission dialog. At start and at each read, in this order: toggle, permission, `checkTabAccess()`, then own tab or consent of the toolbar button, and the origin.

- A capture belongs to a tab and an origin, and only lives in the memory of its object. Every end goes through `endCapture()`: a new reason to end one must call it, and nothing may keep a copy, in a log included
- Mask before anything is stored, not when it is read, through `redaction.ts` only, whose regular expressions must stay linear on hostile input. It does not recognize every secret: the texts shown to the user must say so
- In a text, `maskText()` sets the URLs aside before the other masks, or these take `auth.js:3:33` for a secret. `maskJson()` masks in place: a parsed and rebuilt text would show other numbers than the server sent
- Nothing names a domain of the deny list: `hideDeniedUrls()` for the console, whose agent does not know the list, `showUrl()` for the requests. A change of the list or of the permissions applies to what is already stored
- Only long random values get a number, `(hidden#3)`: on a value that one can guess, such as a password, a mark that repeats would confirm the guess. `HiddenMarks` keeps keyed hashes, never the values, and the hashes stay in the extension. No space in a mark: `hideDeniedUrls()` would take it for the end of the URL
- Every string that a page may have written goes through `quote()` in `debugging-tools.ts`, one line per entry. The comments of `common/extension-messages.ts` tell the few that it did not
- The observed page must not break: nothing of ours may throw into it, nor run its code (getters, proxies, `toString`) to describe a value. `waive()` in `console-values.ts` is only for what cannot be a proxy, and what is not read must not look empty. The page never gets an object of the content script, whose properties it may not read
- `console-hook.ts` runs in the page's world, because the functions of a content script throw once the extension is gone. For the same reason, the captures end before the extension reloads
- A read first asks the agent for what it still holds (`console-flush`): the timers of a tab that is not in front take a second
- Registered content scripts have no tab filter: in the other tabs of the origin, the agent leaves as soon as the background says that its tab is not the one. `handleAgentMessage()` only listens to the main frame of a captured tab, on its origin
- The listeners of `webRequest` only read. The one with `"blocking"`, needed by `filterResponseData()`, exists only for loopback requests of a loopback page while `read-request-body` is on, and passes every byte on before copying it
- Firefox grants `webRequest` and `webRequestBlocking` without a dialog: the description of the toggle is the consent, and must say all that is read
- Consents to a screenshot and to debugging are separate: a click on the button gives what was asked for on that tab, or stops the captures, or withdraws what was given, in this order. The badge stays as long as the consent, and the button's title must say what holds and what a click will do. The default badge, that of every tab without a state of its own, counts the allowed tabs: to clear the one of a tab, give `null`, since an empty text would hide the count
- Check a change to the hook, to the agent or to the filters in a real Firefox: jsdom has neither Xray wrappers nor `webRequest`

### Settings storage

`firefox-extension/extension-config.ts` stores each setting under its own key of `browser.storage.local` (`secret`, `ports`, `domainDenyList`, `auditLog`, `toolEnabled:<tool id>`), so that the background and options pages do not overwrite each other's changes. Read and write through its functions: they first migrate the single `config` object used up to 1.5.3, which older versions cannot read back. `enabledByDefault` in `AVAILABLE_TOOLS` applies until the user sets the toggle.

### Ports

A server takes the first free port of `WS_PORT_RANGE` (8089 to 8098), and the extension connects to every server it finds there, so several clients share the browser. The range is declared twice, in `mcp-server/browser-api.ts` and `firefox-extension/extension-config.ts`: `common` only holds types, the server cannot import values from it. `EXTENSION_PORT` forces a single port; outside the range, it must also be listed on the options page.

### Development Notes

- Uses esbuild for extension bundling
- The options page is styled with Tailwind CSS v4: utilities in `options.html` and `options.ts`, shared components in `options.css`, built to `dist/options.css` by `npm run build`. No inline styles; `options.ts` marks errors with `data-error`. It shows inside `about:addons`: colors derive from the text color to follow the theme, and `browser_style` is off because Firefox's own sheet would override Tailwind's layers
- TypeScript throughout with shared interfaces
- Tests: Jest in `firefox-extension/__tests__`, Node's test runner in `mcp-server/tests` (compiled to `test-dist/` by `npm test`, kept out of `dist/` and of the DXT)
- Nx for monorepo management
- Extension requires user consent for accessing webpage content by default
- `origin` is a fork of `upstream` (`eyalzh/browser-control-mcp`). Upstream uses no formatter, this fork does: when a sync conflicts, take the upstream side, reapply the fork's change, then run `nix fmt`

### CI

- `build.yaml` (reusable) checks the code with plain Node.js and Biome (version from the `$schema` of `biome.json`, to keep equal to the flake's), then packs the extension and the MCP server's DXT. With `sign`, Mozilla signs the extension (unlisted channel, secrets `WEB_EXT_API_KEY` and `WEB_EXT_API_SECRET`)
- `ci.yaml` runs it on every push and pull request. On `main`, it replaces what changed in the single `edge` pre-release and moves the `edge` tag. Nix only runs `nix flake check`, when the flake or a file that only treefmt covers changed
- `release.yml` runs it on a `v1.2.3` tag and publishes both packages in one standard release

Installed extensions update from the `updates.json` of their own channel, so the add-on ID in `firefox-extension/manifest.json` must not change. `firefox-extension/web-ext-config.cjs` lists what stays out of the package.

To release, `task release VERSION=x.y.z` sets the version in every file that declares it, commits it on `main`, then pushes `main` and the tag. The version must be higher than the last one: edge builds are numbered `<version>.<run>`, above `<version>`.

### Claude Code hooks

`.claude/settings.json` wires two hooks on `Edit`/`Write`:

- `pre-edit.sh` blocks edits to `dist/`, `node_modules/` and lockfiles
- `post-edit.sh` formats the file with treefmt, then type-checks the touched package (both packages for `common/`). The type-check needs `task install` to have been run in the checkout
