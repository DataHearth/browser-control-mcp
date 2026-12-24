import type { ResizeWindowServerMessage } from "@browser-control-mcp/common";
import { isOwnTab } from "./own-tabs";

// Window managers apply a size after Firefox reported the one it asked for
const RESIZE_DELAY_MS = 300;

/**
 * Resizes the window of a tab, when it only holds tabs opened by the MCP server
 * @returns A Promise that resolves with the size that the window really got
 */
export async function resizeWindow({
  tabId,
  width,
  height,
}: ResizeWindowServerMessage): Promise<{ width?: number; height?: number }> {
  const { windowId } = await browser.tabs.get(tabId);
  if (windowId === undefined) {
    throw new Error(`Tab ${tabId} does not belong to a window`);
  }
  const tabs = await browser.tabs.query({ windowId });
  if (!tabs.every((tab) => isOwnTab(tab.id))) {
    throw new Error(
      `The window of tab ${tabId} has tabs that the MCP server did not open, so it must not be resized. ` +
        "Open the page in a window of its own, with the newWindow option of open-browser-tab."
    );
  }

  // Without the state, a maximized or fullscreen window does not keep the size
  await browser.windows.update(windowId, { state: "normal", width, height });
  await new Promise((resolve) => setTimeout(resolve, RESIZE_DELAY_MS));
  const resized = await browser.windows.get(windowId);
  return { width: resized.width, height: resized.height };
}
