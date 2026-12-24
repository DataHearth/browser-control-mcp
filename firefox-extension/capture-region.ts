import type { ScreenshotRegion } from "@browser-control-mcp/common";

/**
 * Converts a region of the visible part of a page to what captureVisibleTab() expects:
 * coordinates relative to the whole page. What is out of view is left out.
 *
 * Reading the scroll position needs no host permission: the "activeTab" grant that allows the
 * capture also allows a script in that tab.
 */
export async function getCaptureRect(
  tabId: number,
  region: ScreenshotRegion
): Promise<ScreenshotRegion> {
  let results: number[][];
  try {
    results = await browser.tabs.executeScript(tabId, {
      code: "[window.innerWidth, window.innerHeight, window.scrollX, window.scrollY]",
      runAt: "document_start",
    });
  } catch (error) {
    throw new Error(
      `Firefox does not tell the scroll position of tab ${tabId}: ${
        error instanceof Error ? error.message : String(error)
      }. Try again without a region.`
    );
  }

  const [viewportWidth, viewportHeight, scrollX, scrollY] = results[0];
  const left = Math.max(region.x, 0);
  const top = Math.max(region.y, 0);
  const width = Math.min(region.x + region.width, viewportWidth) - left;
  const height = Math.min(region.y + region.height, viewportHeight) - top;
  if (width < 1 || height < 1) {
    throw new Error(
      `The region is outside of the visible part of the page, which is ${viewportWidth}x${viewportHeight} CSS pixels`
    );
  }
  return { x: scrollX + left, y: scrollY + top, width, height };
}
