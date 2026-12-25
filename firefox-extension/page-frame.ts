/**
 * What the page knows of the frames that it holds, and of the page that holds it, for the page
 * agent
 */
import type {
  FrameInfo,
  FramePlace,
  FrameRight,
  Point,
} from "./page-agent-types";
import { elementAt } from "./page-mouse";
import {
  checkEnabled,
  checkVisible,
  createHiddenError,
  getElement,
  isFrame,
} from "./page-target";
import { checkShown, lineOf, pathOf, referenceOf } from "./page-tree";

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
  return describeFrame(element, frameId);
}

/**
 * Describes the frames that hold a page which the user can see. Most pages have others, of a pixel
 * or so.
 */
export const describeFrames = (
  elements: Element[]
): (FrameInfo & { ref: string })[] =>
  elements.flatMap((element) => {
    const frameId = browser.runtime.getFrameId(element as HTMLIFrameElement);
    // Without the border, that every frame has by default
    const { clientWidth, clientHeight } = element;
    return frameId >= 0 && clientWidth > 2 && clientHeight > 2
      ? { ...describeFrame(element, frameId), ref: referenceOf(element) }
      : [];
  });

function describeFrame(element: Element, frameId: number): FrameInfo {
  knownFrames.set(frameId, new WeakRef(element));
  const { src, data } = element as Partial<
    HTMLIFrameElement & HTMLObjectElement
  >;
  return {
    frameId,
    url: element.hasAttribute("srcdoc") ? undefined : src || data || undefined,
  };
}

/**
 * Finds the frame that is at a point, and that point in the page that it holds
 */
export function frameAt(
  point: Point
): (FrameInfo & { point: Point }) | undefined {
  const frame = isInView(point) ? elementAt(point) : null;
  const frameId =
    frame && isFrame(frame) ? browser.runtime.getFrameId(frame) : -1;
  if (!frame || frameId < 0) {
    return undefined;
  }
  checkStraight(frame);
  const { start, scale } = layOut(frame as HTMLElement);
  const inside = {
    x: (point.x - start.x) / scale.x,
    y: (point.y - start.y) / scale.y,
  };
  const { paddingLeft, paddingRight, paddingTop, paddingBottom } =
    getComputedStyle(frame);
  const width =
    frame.clientWidth - lengthOf(paddingLeft) - lengthOf(paddingRight);
  const height =
    frame.clientHeight - lengthOf(paddingTop) - lengthOf(paddingBottom);
  const isInside =
    inside.x >= 0 && inside.y >= 0 && inside.x < width && inside.y < height;
  return isInside
    ? { ...describeFrame(frame, frameId), point: inside }
    : undefined;
}

// Else, what is at a point of the page would not be what the user sees there
function checkStraight(frame: Element): void {
  if (pathOf(frame).some(isTurned)) {
    throw new Error(
      `The page shows that frame turned or mirrored, so it cannot be told what the user sees at a point of it, and the mouse cannot act there: ${lineOf(frame)}`
    );
  }
}

function isTurned(element: Element): boolean {
  const { offsetPath, rotate, scale, transform } = getComputedStyle(element);
  const isPlain = (value: string | undefined) => !value || value === "none";
  if (!isPlain(rotate) || !isPlain(offsetPath) || scale?.includes("-")) {
    return true;
  }
  if (isPlain(transform)) {
    return false;
  }
  const { a, b, c, d, is2D } = new DOMMatrix(transform);
  return !is2D || b !== 0 || c !== 0 || a <= 0 || d <= 0;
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
  if (points.length > 0) {
    checkStraight(frame);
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
  return { points: placed, forbidden: findForbidden(frame) };
}

function findForbidden(frame: Element): FrameRight[] {
  const { sandbox } = frame as Partial<HTMLIFrameElement>;
  if (!sandbox || !frame.hasAttribute("sandbox")) {
    return [];
  }
  const allows = (right: string) => sandbox.contains(`allow-${right}`);
  // A tab that the extension opens is never isolated itself
  const allowsTabs = allows("popups") && allows("popups-to-escape-sandbox");
  return [
    ...(allowsTabs ? [] : (["popups"] as const)),
    ...(allows("forms") ? [] : (["forms"] as const)),
  ];
}

const isInView = ({ x, y }: Point): boolean =>
  x >= 0 && y >= 0 && x < innerWidth && y < innerHeight;

// A frame can have a border and a padding, and be shown larger or smaller
function placeIn(frame: HTMLElement): (point: Point) => Point {
  const { start, scale } = layOut(frame);
  return ({ x, y }) => ({
    x: start.x + x * scale.x,
    y: start.y + y * scale.y,
  });
}

const lengthOf = (style: string): number => parseFloat(style) || 0;

function layOut(frame: HTMLElement): { start: Point; scale: Point } {
  const { left, top, width, height } = frame.getBoundingClientRect();
  const { paddingLeft, paddingTop } = getComputedStyle(frame);
  const scaleX = width / frame.offsetWidth || 1;
  const scaleY = height / frame.offsetHeight || 1;
  return {
    start: {
      x: left + (frame.clientLeft + lengthOf(paddingLeft)) * scaleX,
      y: top + (frame.clientTop + lengthOf(paddingTop)) * scaleY,
    },
    scale: { x: scaleX, y: scaleY },
  };
}
