/**
 * What the page knows of the frames that it holds, and of the page that holds it, for the page
 * agent
 */
import type { FrameInfo, FramePlace, Point } from "./page-agent-types";
import { elementAt } from "./page-mouse";
import {
  checkEnabled,
  checkVisible,
  createHiddenError,
  getElement,
  isFrame,
} from "./page-target";
import { checkShown, lineOf, pathOf } from "./page-tree";

// Those that were asked for: closed shadow roots hide them from any later search
const knownFrames = new Map<number, WeakRef<Element>>();

export function findFrame({ ref }: { ref?: string }): FrameInfo | undefined {
  const element = getElement(ref);
  const frameId = isFrame(element) ? browser.runtime.getFrameId(element) : -1;
  // Also an "object" that shows something else than a page
  if (frameId < 0) {
    return undefined;
  }
  checkShown(element);
  knownFrames.set(frameId, new WeakRef(element));
  const { src, data } = element as Partial<
    HTMLIFrameElement & HTMLObjectElement
  >;
  return {
    frameId,
    url: element.hasAttribute("srcdoc") ? undefined : src || data || undefined,
  };
}

export const findParent = (): { frameId: number } => ({
  frameId: browser.runtime.getFrameId(window.parent),
});

export function placeFrame({
  frameId,
  points,
}: {
  frameId: number;
  points: Point[];
}): FramePlace {
  const frame = knownFrames.get(frameId)?.deref();
  if (!frame?.isConnected || browser.runtime.getFrameId(frame) !== frameId) {
    throw new Error(
      "The page no longer has that frame, so nothing was done. Read the page again."
    );
  }
  checkEnabled(frame);
  checkVisible(frame);
  const { width, height } = frame.getBoundingClientRect();
  if (
    width === 0 ||
    height === 0 ||
    !frame.checkVisibility({ opacityProperty: true })
  ) {
    throw createHiddenError();
  }
  const toPage = placeIn(frame as HTMLElement);
  const placed = points.map(toPage);
  for (const point of placed) {
    const hit = isInView(point) ? elementAt(point) : null;
    if (!hit) {
      return {
        obstacle:
          "That element is in a frame, and out of the visible part of the page around it. Scroll that page first.",
      };
    }
    if (!pathOf(hit).includes(frame)) {
      return {
        obstacle: `That element is in a frame, which is covered there by an element of the page around it: ${lineOf(hit)}. Close it first, or scroll that page.`,
      };
    }
  }
  return { points: placed };
}

const isInView = ({ x, y }: Point): boolean =>
  x >= 0 && y >= 0 && x < innerWidth && y < innerHeight;

// A frame can have a border and a padding, and be shown larger or smaller
function placeIn(frame: HTMLElement): (point: Point) => Point {
  const { left, top, width, height } = frame.getBoundingClientRect();
  const { paddingLeft, paddingTop } = getComputedStyle(frame);
  const scaleX = width / frame.offsetWidth || 1;
  const scaleY = height / frame.offsetHeight || 1;
  const startX = frame.clientLeft + (parseFloat(paddingLeft) || 0);
  const startY = frame.clientTop + (parseFloat(paddingTop) || 0);
  return ({ x, y }) => ({
    x: left + (startX + x) * scaleX,
    y: top + (startY + y) * scaleY,
  });
}
