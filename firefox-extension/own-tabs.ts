/**
 * The tabs opened by the MCP server, the only ones it may navigate or resize: those of the
 * user stay as they left them.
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
