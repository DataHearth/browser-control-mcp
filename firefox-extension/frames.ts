/**
 * The frames of a page, each a page of its own that can be of another site. They are read and
 * acted on as the page of a tab is: with the access of the user to their own site.
 */
import {
  callPageAgent,
  executeScript,
  getValue,
  type PageFrame,
} from "./agent-calls";
import { checkSiteAccess, checkTabAccess } from "./page-access";
import type { Point } from "./page-agent-types";
import { getWebOrigin } from "./url-policy";

// A frame, or the page of a tab, once its access was checked
export interface ReachedPage extends PageFrame {
  origin: string;
}

/**
 * Gets the frame that references come from: see referenceOf() in page-tree.ts
 */
export function frameIdOf(refs: (string | undefined)[]): number {
  const [frameId = 0, ...others] = new Set(
    refs
      .filter((ref) => ref !== undefined)
      .map((ref) => parseInt(/@([a-z0-9]{1,11})$/.exec(ref)?.[1] ?? "0", 36))
  );
  if (others.length > 0) {
    throw new Error(
      "These elements are in different frames of the page: both ends must be in the same one"
    );
  }
  return frameId;
}

export async function reachPage(frame: PageFrame): Promise<ReachedPage> {
  const { origin } = new URL(await checkTabAccess(frame.tabId));
  return frame.frameId === 0
    ? { ...frame, origin }
    : { ...frame, origin: await checkFrameAccess(frame) };
}

/**
 * Checks that the content of a frame may be read, as checkTabAccess() does for a tab
 * @param url The address that the page around it gives for it, when it is known
 * @returns A Promise that resolves with the origin that was checked
 */
export async function checkFrameAccess(
  frame: PageFrame,
  url?: string
): Promise<string> {
  // Firefox tells nothing of a frame that the user gave no access to, not even its site
  const declared = getWebOrigin(url);
  if (declared) {
    await checkSiteAccess(declared);
  }
  const [origin] = await executeScript(frame, {
    // The same as pageOrigin() in page-agent.ts
    code: `/^https?:$/.test(location.protocol) ? location.origin : self.origin`,
    runAt: "document_start",
  }).catch(() => []);
  if (!getWebOrigin(origin)) {
    throw new Error(
      "That frame cannot be read: it is gone, it shows another site than the address that the page gives for it, or its content belongs to no site. If it redirects to another site, load its address in a tab with open-browser-tab and read it there: the user is then asked for the access to that site, which also holds for the frame."
    );
  }
  await checkSiteAccess(origin);
  return origin;
}

/**
 * Checks that the user could act at some points of a frame, given the pages around it: they may
 * hide the frame, or cover it
 * @returns A Promise that resolves with what stands in the way, if anything
 */
export async function findObstacle(
  page: ReachedPage,
  points: Point[]
): Promise<string | undefined> {
  const { tabId } = page;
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
      return place.obstacle;
    }
    innerPoints = place.points;
    inner = outer;
  }
  return undefined;
}
