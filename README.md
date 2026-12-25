# Browser Control MCP

[![Firefox Add-on](./.github/addon_badge.svg)](https://addons.mozilla.org/en-US/firefox/addon/browser-control-mcp/)

An MCP server paired with a Firefox browser extension that provides AI assistants with access to tab management, browsing history, and webpage content, and lets them act on pages if you turn it on.

## Features

The MCP server supports the following tools:

- Open or close tabs, and open a page in a window of its own
- Load another page, go back, go forward or reload, only in the tabs it opened
- Resize a window that holds only tabs it opened
- Get the list of opened tabs
- Create tab groups with name and color
- Reorder opened tabs
- Read and search the browser's history
- Read a webpage's text content and links (requires user consent)
- Read a webpage's structure: headings, links, buttons and form fields with their values (requires user consent)
- Find and highlight text in a browser tab (requires user consent)
- Capture a screenshot of a tab's visible area, or of a part of it (requires user consent per tab)
- Click, hover or drag an element or a point, fill in a field, choose the options of a list, press keys and shortcuts, upload files of the folders you chose, and scroll, only in the tabs it opened (off by default, see [Page interaction](#page-interaction), and requires user consent)

## Example use-cases:

### Tab management

- _"Close all non-work-related tabs in my browser."_
- _"Group all development related tabs in my browser into a new group called 'Development'."_
- _"Rearrange tabs in my browser in an order that makes sense."_
- _"Close all tabs in my browser that haven't been accessed within the past 24 hours"_

### Browser history search

- _"Help me find an article in my browser history about the Milford track in NZ."_
- _"Open all the articles about AI that I visited during the last week, up to 10 articles, avoid duplications."_

### Browsing and research

- _"Open hackernews in my browser, then open the top story, read it, also read the comments. Do the comments agree with the story?"_
- _"In my browser, use Google Scholar to search for papers about L-theanine in the last 3 years. Open the 3 most cited papers. Read them and summarize them for me."_
- _"Use Google search in my browser to look for flower shops. Open the 10 most relevant results. Show me a table of each flower shop with location and opening hours."_

## Comparison to web automation MCP servers

The MCP server and Firefox extension combo is designed to be more secure than web automation MCP servers, enabling safer use with the user's personal browser.

- It does not support arbitrary scripting. Page interaction is off until you turn it on, tool by tool, and is limited to a few actions in the tabs that it opened.
- It only navigates the tabs that it opened, including those you asked it to open and those that its own clicks opened, and only resizes windows that hold nothing else. The other tabs can be read with your consent, reordered, grouped or closed, but never sent to another page.
- It only loads `https://` pages, and `http://` pages of your own computer (`localhost`, `*.localhost`, `127.0.0.1` and `[::1]`). The domain deny list applies, after redirects too. The links that it follows and the forms that it sends obey the same rules.
- Reading webpage content requires the user's explicit consent in the browser for each host, on all its ports. This is enforced at the extension's manifest level. The consent covers the text, the links and the values of form fields. The values of fields that the page marks as passwords, one-time codes or payment details are hidden, but a page may not mark them all: add sensitive sites to the deny list, or turn off "Read Page Elements" in the extension's options. With page interaction on, the consent also lets the assistant act on the site in its own tabs, including on the sites that you granted before.
- Screenshots require the user to authorize each individual tab by clicking the extension's toolbar button. The extension relies on the `activeTab` permission for this, so the authorization is enforced by Firefox itself and expires when the tab navigates or closes. The extension never requests broad host permissions for screenshots.
- It uses a local-only connection between the MCP server and extension. Each side proves that it knows the shared secret, without sending it, before any command runs, and every message is signed. Connections from websites are refused. Messages are not encrypted.
- No remote data collection or tracking.
- It provides an extension-side audit log for tool calls and tool enable/disable configuration.
- The extension includes no runtime third-party dependencies.

**Important note**: Browser Control MCP is still experimental. Use at your own risk. You should practice caution as with any other MCP server and authorize/monitor tool calls carefully.

### Page interaction

The tools that act on a page are off by default. To turn them on, open the extension's options page (in `about:addons`) and enable those you need: "Click Page Element", "Hover Page Element", "Drag Page Element", "Type in Page Element", "Select Page Options", "Press Page Key", "Upload Page Files" and "Scroll Page".

- They only work in the tabs that the assistant opened, on the sites that you granted access to.
- They can send forms, so buy, publish or delete something in your name. The assistant is told to ask you first, but nothing enforces it: watch what it does.
- Fields and lists that a page marks as passwords, one-time codes or payment details are refused, except on your own computer (`localhost`).
- "Upload Page Files" only sends files of the folders that you name in `UPLOAD_FOLDERS`, or in the settings of the Claude Desktop extension: none by default. Hidden files and folders, whose name starts with a dot, are refused, as are links that lead out of these folders, and more than 10 MB at once. The site gets the name, size, type and date of a file, not its path. Name folders that hold nothing private: whatever is in them can be sent to any site that you granted access to.
- Pages can tell these actions from yours (`isTrusted` is `false`), and some ignore them. Firefox also usually blocks the new tabs and windows that they open.
- The pointer stays where the assistant left it until its next action with the mouse, and what the page shows there, by script or by style (`:hover`), stays open. For this, the extension marks the elements under the pointer and adapts the `:hover` rules of the page. When a style sheet comes from another site, it loads it once more, without your cookies, and only if you granted access to that site too and no redirect leads to it. A right click opens the page's own menu, never Firefox's.
- Keys never read or change the clipboard, so copy, cut and paste do nothing by themselves. Firefox's own shortcuts, such as `Ctrl+T` or `F5`, only reach the page.
- A dialog opened by the page, such as a confirmation, waits for you: the assistant cannot answer it.

## Installation

### Option 1: Install the Firefox and Claude Desktop extensions

1. Download and open the Firefox extension / add-on, signed by Mozilla: [browser-control-mcp.xpi](https://github.com/DataHearth/browser-control-mcp/releases/latest/download/browser-control-mcp.xpi). It needs Firefox 140 or later and updates itself. Complete the installation based on the instructions in the "Manage extension" page, which will open automatically after installation.
2. Download the Claude Desktop extension: [browser-control-mcp.dxt](https://github.com/DataHearth/browser-control-mcp/releases/latest/download/browser-control-mcp.dxt). Open it or drag it into Claude Desktop's settings window, then make sure to enable it. This will only work with the latest versions of Claude Desktop, which does not update it: download it again for a new version. To let the assistant upload files, choose folders in its "Folders of files to upload" setting (see [Page interaction](#page-interaction)).

If you wish to install the MCP server locally, see the MCP configuration below.

#### Updating

Update the extension and the MCP server together: versions after 1.5.3 do not connect to 1.5.3 or older. Firefox updates the extension on its own, so if the tools report that the extension is not connected, update the MCP server (the Claude Desktop extension, the local build or the Docker image) and restart it.

#### Edge builds

To follow the latest state of `main` instead, install both files from the [edge pre-release](https://github.com/DataHearth/browser-control-mcp/releases/tag/edge): [browser-control-mcp-edge.xpi](https://github.com/DataHearth/browser-control-mcp/releases/download/edge/browser-control-mcp-edge.xpi) and [browser-control-mcp-edge.dxt](https://github.com/DataHearth/browser-control-mcp/releases/download/edge/browser-control-mcp-edge.dxt). An edge extension updates to the next edge build, a standard one to the next release: to switch, install the other file.

The original add-on, by eyalzh, is [available on addons.mozilla.org](https://addons.mozilla.org/en-US/firefox/addon/browser-control-mcp/).

### Option 2: Build from code

To build from code, clone this repository, then run the following commands in the main repository directory to build both the MCP server and the browser extension.

```
npm install
npm run build
```

#### Installing a Firefox Temporary Add-on

To install the extension on Firefox as a Temporary Add-on:

1. Type `about:debugging` in the Firefox URL bar
2. Click on "This Firefox"
3. click on "Load Temporary Add-on..."
4. Select the `manifest.json` file under the `firefox-extension` folder in this project
5. The extension's preferences page will open. Copy the secret key to your clipboard. It will be used to configure the MCP server.

Alternatively, to install a permanent add-on, you can install the [Browser Control MCP on addons.mozilla.org](https://addons.mozilla.org/en-US/firefox/addon/browser-control-mcp/) and then configure the MCP Server as detailed below.

If you prefer not to run the extension on your personal Firefox browser, an alternative is to download a separate Firefox instance (such as Firefox Developer Edition, available at https://www.mozilla.org/en-US/firefox/developer/).

#### MCP Server configuration

After installing the browser extension, add the following configuration to your mcpServers configuration (e.g. `claude_desktop_config.json` for Claude Desktop):

```json
{
  "mcpServers": {
    "browser-control": {
      "command": "node",
      "args": ["/path/to/repo/mcp-server/dist/server.js"],
      "env": {
        "EXTENSION_SECRET": "<secret_on_firefox_extension_options_page>"
      }
    }
  }
}
```

Replace `/path/to/repo` with the correct path.

Set the EXTENSION_SECRET to the value shown on the extension's preferences page in Firefox (you can access it at `about:addons`). The MCP server uses the first free port from 8089 to 8098 to communicate with the extension, which finds it on its own: up to ten MCP clients can share the browser. To force a port, set the EXTENSION_PORT environment variable. If it is outside that range, add it on the preferences page as well.

To let the assistant upload files, set the UPLOAD_FOLDERS environment variable to the absolute paths of the folders that it may take them from, separated by `:` (`;` on Windows), such as `"UPLOAD_FOLDERS": "/home/me/to-upload"`. Without it, no file can be sent (see [Page interaction](#page-interaction)).

It might take a few seconds for the MCP server to connect to the extension, or about half a minute after a failed attempt.

##### Configure the MCP server with Docker

Alternatively, you can use a Docker-based configuration. To do so, build the mcp-server Docker image:

```
docker build -t browser-control-mcp .
```

and use the configuration below. The port must be the same on both sides of the mapping, because the handshake covers it: for another one, such as 8090, use `127.0.0.1:8090:8090` and add `-e EXTENSION_PORT=8090`. To upload files, mount their folder read-only under the same path, with `-v /home/me/to-upload:/home/me/to-upload:ro`, and add `-e UPLOAD_FOLDERS=/home/me/to-upload`.

```json
{
  "mcpServers": {
    "browser-control": {
      "command": "docker",
      "args": [
        "run",
        "--rm",
        "-i",
        "-p",
        "127.0.0.1:8089:8089",
        "-e",
        "EXTENSION_SECRET=<secret_from_extension>",
        "-e",
        "CONTAINERIZED=true",
        "browser-control-mcp"
      ]
    }
  }
}
```
