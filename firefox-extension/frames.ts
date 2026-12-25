/**
 * The frames of a page, each a page of its own that can be of another site. They are read and
 * acted on as the page of a tab is: with the access of the user to their own site.
 */
import {
  callPageAgent,
  executeFunction,
  getValue,
  injectPageAgent,
  type PageFrame,
} from "./agent-calls";
import { checkSiteAccess, checkTabAccess } from "./page-access";
import type { FrameRight, Point } from "./page-agent-types";
import { pageOrigin, WRITTEN_BY_PARENT } from "./page-origin";
import { getWebOrigin } from "./url-policy";

// A frame, or the page of a tab, once its access was checked
export interface ReachedPage extends PageFrame {
  // What the page says of itself, for its agent to check
  origin: string;
  // The one whose access was checked: another one only when the page around wrote an isolated frame
  site: string;
}

/**
 * Gets the frame that a reference comes from: see referenceOf() in page-tree.ts
 */
export const frameIdOf = (ref: string | undefined): number =>
  parseInt(/@([a-z0-9]{1,11})$/.exec(ref ?? "")?.[1] ?? "0", 36);

export async function reachPage(frame: PageFrame): Promise<ReachedPage> {
  const { origin } = new URL(await checkTabAccess(frame.tabId));
  return frame.frameId === 0
    ? { ...frame, origin, site: origin }
    : checkFrameAccess(frame);
}

/**
 * Checks that the content of a frame may be read, as checkTabAccess() does for a tab
 * @param url The address that the page around it gives for it, when it is known
 * @param mayAsk Whether to ask the user for the access when it is missing
 */
export async function checkFrameAccess(
  frame: PageFrame,
  url?: string,
  mayAsk = true
): Promise<ReachedPage> {
  // Firefox tells nothing of a frame that the user gave no access to, not even its site
  const declared = getWebOrigin(url);
  if (declared) {
    await checkSiteAccess(declared, mayAsk);
  }
  const origin = await executeFunction(frame, pageOrigin, [], true).catch(
    () => undefined
  );
  if (origin === WRITTEN_BY_PARENT) {
    const parentId = await executeFunction(
      frame,
      () => browser.runtime.getFrameId(window.parent),
      [],
      true
    );
    const { site } = await reachPage({ ...frame, frameId: parentId });
    return { ...frame, origin, site };
  }
  if (origin === undefined || !getWebOrigin(origin)) {
    throw new Error(
      "That frame cannot be read: it is gone, it shows another site than the address that the page gives for it, or its content belongs to no site. If it redirects to another site, load its address in a tab with open-browser-tab and read it there: the user is then asked for the access to that site, which also holds for the frame."
    );
  }
  await checkSiteAccess(origin, mayAsk);
  return { ...frame, origin, site: origin };
}

/**
 * Finds what page a point of the page of a tab is in, through the frames that the user sees there
 * @param deadline The time after which nobody waits for it any more
 */
export async function findPointed(
  tabPage: ReachedPage,
  tabPoint: Point,
  deadline: number
): Promise<{ page: ReachedPage; point: Point }> {
  let page = tabPage;
  let point = tabPoint;
  for (;;) {
    await injectPageAgent(page);
    if (Date.now() >= deadline) {
      throw new Error("It is too late to act there");
    }
    const options = { expectedOrigin: page.origin, x: point.x, y: point.y };
    const found = getValue(page, await callPageAgent(page, "frameAt", options));
    if (!found) {
      return { page, point };
    }
    const frame = { tabId: page.tabId, frameId: found.frameId };
    page = await checkFrameAccess(frame, found.url);
    point = found.point;
  }
}

/**
 * Checks that the user could act at some points of a frame, given the pages around it: they may
 * hide the frame, or cover it
 * @returns A Promise that resolves with what stands in the way, if anything, and with what these
 * pages do not let the frame do
 */
export async function findObstacle(
  page: ReachedPage,
  points: Point[]
): Promise<{ obstacle?: string; forbidden: FrameRight[] }> {
  const { tabId } = page;
  const forbidden: FrameRight[] = [];
  let inner = page;
  let innerPoints = points;
  while (inner.frameId !== 0) {
    const { frameId } = getValue(
      inner,
      await callPageAgent(inner, "findParent", { expectedOrigin: inner.origin })
    );
    const outer = await reachPage({ tabId, frameId });
    const place = getValue(
      outer,
      await callPageAgent(outer, "placeFrame", {
        expectedOrigin: outer.origin,
        frameId: inner.frameId,
        points: innerPoints,
      })
    );
    if ("obstacle" in place) {
      return { obstacle: place.obstacle, forbidden };
    }
    forbidden.push(...place.forbidden);
    innerPoints = place.points;
    inner = outer;
  }
  return { forbidden };
}
