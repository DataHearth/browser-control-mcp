/**
 * The tabs opened by the MCP server, or by its actions in one of them. They are the only ones it
 * may navigate, resize or act on: those of the user stay as they left them.
 *
 * Kept in memory only. The background page is persistent, and tab IDs do not survive a
 * restart of the browser.
 */

const ownTabIds = new Set<number>();

export function addOwnTab(tabId: number): void {
  ownTabIds.add(tabId);
}

export function removeOwnTab(tabId: number): void {
  ownTabIds.delete(tabId);
}

export function isOwnTab(tabId: number | undefined): boolean {
  return tabId !== undefined && ownTabIds.has(tabId);
}

export function checkOwnTab(tabId: number, use: "navigated" | "acted on") {
  if (!isOwnTab(tabId)) {
    throw new Error(
      `Tab ${tabId} was not opened by the MCP server, so it must not be ${use}. ` +
        "Open the page in a new tab with open-browser-tab instead."
    );
  }
}
