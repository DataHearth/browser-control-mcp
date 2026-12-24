/**
 * Scrolls the page, or a part of it, for the page agent
 */
import type { ElementOptions, ScrollResult } from "./page-agent-types";
import { checkVisible, getElement, scrollTo } from "./page-target";
import { lineOf, pathOf } from "./page-tree";

// Keeps a part of what was visible, to read on
const SCREEN_SHARE = 0.85;

export function scroll({
  ref,
  direction,
  amount,
}: ElementOptions & {
  direction?: "up" | "down" | "left" | "right";
  amount?: number;
}): ScrollResult {
  const requested = ref === undefined ? undefined : getElement(ref);
  if (requested) {
    checkVisible(requested);
    if (!direction) {
      scrollTo(requested, { block: "center", inline: "nearest" });
      const page = getPage();
      return describePosition(findContainer(requested) ?? page, page);
    }
  }

  const isVertical = direction !== "left" && direction !== "right";
  const page = getPage(isVertical);
  const container = (requested && findContainer(requested, isVertical)) ?? page;
  const screen = isVertical ? container.clientHeight : container.clientWidth;
  const distance =
    (amount ?? Math.round(screen * SCREEN_SHARE)) *
    (direction === "up" || direction === "left" ? -1 : 1);
  container.scrollBy({
    behavior: "instant",
    [isVertical ? "top" : "left"]: distance,
  });
  return describePosition(container, page);
}

// The element that scrolls the page: some pages leave it to their body
function getPage(isVertical?: boolean): Element {
  const { body, documentElement, scrollingElement } = document;
  return body &&
    canScroll(body, isVertical) &&
    !canScroll(documentElement, isVertical)
    ? body
    : (scrollingElement ?? documentElement);
}

// The nearest one that the user can scroll, in that direction if there is one. None when it is
// the page itself.
const findContainer = (
  element: Element,
  isVertical?: boolean
): Element | undefined =>
  pathOf(element).find(
    (node) => node !== document.documentElement && canScroll(node, isVertical)
  );

function canScroll(element: Element, isVertical?: boolean): boolean {
  // The page gets the overflow of the body when its root has none
  if (
    element === document.body &&
    getComputedStyle(document.documentElement).overflowX === "visible"
  ) {
    return false;
  }
  const { overflowX, overflowY } = getComputedStyle(element);
  const overflows = (overflow: string, size: number, visibleSize: number) =>
    /auto|scroll/.test(overflow) && size > visibleSize;
  return (
    (isVertical !== false &&
      overflows(overflowY, element.scrollHeight, element.clientHeight)) ||
    (isVertical !== true &&
      overflows(overflowX, element.scrollWidth, element.clientWidth))
  );
}

function describePosition(container: Element, page: Element): ScrollResult {
  const maxScrollX = container.scrollWidth - container.clientWidth;
  const maxScrollY = container.scrollHeight - container.clientHeight;
  // Counted from the right edge, down to a negative number, where the text goes to the left
  const left =
    getComputedStyle(container).direction === "rtl"
      ? container.scrollLeft + maxScrollX
      : container.scrollLeft;
  // Positions have decimals, not sizes: the end can be a little before the maximum
  const position = (value: number, max: number) =>
    max - value < 1 ? max : Math.round(value);
  return {
    scrollX: position(left, maxScrollX),
    scrollY: position(container.scrollTop, maxScrollY),
    maxScrollX,
    maxScrollY,
    ...(container === page ? {} : { element: lineOf(container) }),
  };
}
