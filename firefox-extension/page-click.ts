/**
 * Clicks for the page agent: the events of a mouse, whose default actions Firefox does
 */
import type {
  ActionResult,
  ElementOptions,
  TargetInfo,
} from "./page-agent-types";
import {
  checkActivation,
  checkUsable,
  controlOf,
  createHiddenError,
  describeAction,
  describeInvalidField,
  findShown,
  getClickUrl,
  getElement,
  getSubmitButton,
  isButton,
  scrollTo,
  send,
  withFocusEvents,
} from "./page-target";
import {
  focusedElement,
  isLink,
  lineOf,
  MAX_NAME_LENGTH,
  pathOf,
  quote,
  tagOf,
  textOf,
} from "./page-tree";

interface Point {
  x: number;
  y: number;
}

// Where to click to act on an element
interface Spot extends Point {
  // The innermost element at that point
  hit: Element;
  // The element to act on, or its label
  clicked: Element;
}

export function inspectClick({ ref }: ElementOptions): TargetInfo {
  const element = getElement(ref);
  const { hit } = findSpot(element);
  return { element: lineOf(element), targetUrl: getClickUrl(pathOf(hit)) };
}

export function click({
  ref,
  expectedTargetUrl,
}: ElementOptions & { expectedTargetUrl?: string }): ActionResult {
  const element = getElement(ref);
  checkClick(pathOf(findSpot(element).hit), expectedTargetUrl);
  return describeAction(element, () => {
    const { hit } = movePointer(findSpot(element));
    // Something may show, or move away, when the pointer arrives
    const spot = findSpot(element);
    if (spot.hit !== hit) {
      movePointer(spot);
    }
    return clickAt(spot, expectedTargetUrl);
  });
}

const checkClick = (path: Element[], expectedUrl: string | undefined) =>
  checkActivation(path, getClickUrl(path), expectedUrl);

/* Where to click */

function findSpot(element: Element): Spot {
  checkUsable(element);
  // The field itself may be hidden behind its label
  const labels = (element as Partial<HTMLInputElement>).labels ?? [];
  const candidates = [element, ...labels];
  // The point is on another control, which is in the element
  let fallback: Spot | undefined;
  // The same for a label, whose field such a click does not reach
  let otherControl: Element | undefined;
  let obstacle: Element | undefined;
  let hasArea = false;
  for (const mayScroll of [false, true]) {
    obstacle = undefined;
    for (const clicked of candidates) {
      if (mayScroll) {
        scrollTo(clicked, { block: "center", inline: "center" });
      }
      const areas = findShown(clicked)?.areas ?? [];
      hasArea ||= areas.length > 0;
      for (const point of pointsIn(areas)) {
        const hit = elementAt(point);
        if (!hit) {
          continue;
        }
        const path = pathOf(hit);
        // The label may lie over its field
        const reached = path.find(
          (node) => node === clicked || controlOf(node) === element
        );
        if (reached) {
          const spot = { ...point, hit, clicked: reached };
          const inner = findInnerControl(path, reached);
          if (!inner) {
            return spot;
          }
          if (
            tagOf(reached) === "label" &&
            (isLink(inner) || isButton(inner))
          ) {
            otherControl ??= inner;
          } else {
            fallback ??= spot;
          }
        } else {
          obstacle ??= hit;
        }
      }
    }
    if (fallback) {
      return fallback;
    }
  }
  if (otherControl) {
    throw new Error(
      `A click on that label would not reach its field, but another element in it: ${lineOf(otherControl)}. ` +
        "Try press-page-key with Space on the same reference, or ask the user to click it."
    );
  }
  if (obstacle) {
    throw createObstacleError(element, obstacle);
  }
  throw hasArea
    ? new Error(
        "That element is out of the visible part of the page, and scrolling does not bring it there"
      )
    : createHiddenError();
}

// The middle of what is visible first, then other points, since something small may cover it
function* pointsIn(areas: DOMRect[]): Generator<Point, undefined> {
  for (const position of [
    [0.5, 0.5],
    [0.2, 0.5],
    [0.8, 0.5],
    [0.5, 0.2],
    [0.5, 0.8],
    // The box that a label draws in place of its field
    [0.02, 0.5],
    [0.98, 0.5],
  ]) {
    for (const area of areas) {
      const left = Math.max(area.left, 0);
      const top = Math.max(area.top, 0);
      const width = Math.min(area.right, innerWidth) - left;
      const height = Math.min(area.bottom, innerHeight) - top;
      if (width > 0 && height > 0) {
        yield {
          x: Math.floor(left + width * position[0]),
          y: Math.floor(top + height * position[1]),
        };
      }
    }
  }
}

function elementAt({ x, y }: Point): Element | null {
  let element = document.elementFromPoint(x, y);
  while (element?.shadowRoot) {
    const inner = element.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === element) {
      break;
    }
    element = inner;
  }
  return element;
}

// What a click there activates instead of the element to click, or as well
const findInnerControl = (
  path: Element[],
  clicked: Element
): Element | undefined =>
  // A link is followed wherever it is clicked
  isLink(clicked)
    ? undefined
    : path
        .slice(0, Math.max(path.indexOf(clicked), 0))
        .find(
          (node) =>
            isLink(node) || node.matches("button, [role=button], [role=link]")
        );

function createObstacleError(element: Element, obstacle: Element): Error {
  const path = pathOf(element);
  if (path.includes(obstacle)) {
    return new Error(
      `That element does not take clicks: one there reaches what is around it, ${lineOf(obstacle)}. Read the page again to find what to click.`
    );
  }
  // All of what covers the element: a whole banner rather than a paragraph in it
  const cover = pathOf(obstacle)
    .filter((node) => !path.includes(node))
    .pop() as Element;
  const text = textOf(cover, MAX_NAME_LENGTH);
  return new Error(
    `That element is covered by another one: ${lineOf(cover)}` +
      (text ? `, whose text starts with ${quote(text)}` : "") +
      ". Close it first, or scroll the page. read-page-elements with that reference lists what it contains."
  );
}

/* The events of the mouse */

let hovered: WeakRef<Element> | undefined;

function clickAt(
  spot: Spot,
  expectedUrl: string | undefined
): string | undefined {
  const { hit, clicked } = spot;
  const path = pathOf(hit);
  checkClick(path, expectedUrl);

  // As for a mouse, only the mouse events and the focus depend on this one
  const sendsMouseEvents = send(
    hit,
    createPointerEvent("pointerdown", spot, { buttons: 1, pressure: 0.5 })
  );
  if (
    sendsMouseEvents &&
    send(hit, createMouseEvent("mousedown", spot, { buttons: 1, detail: 1 }))
  ) {
    focusByClick(path);
  }

  // The page may have moved or replaced something since
  const released = elementAt(spot);
  const releasedPath = released ? pathOf(released) : [];
  if (released) {
    send(released, createPointerEvent("pointerup", spot));
    if (sendsMouseEvents) {
      send(released, createMouseEvent("mouseup", spot, { detail: 1 }));
    }
  }
  const target = pathOf(hit).find((node) => releasedPath.includes(node));
  if (!target?.isConnected || !pathOf(target).includes(clicked)) {
    return "The page moved, covered or removed that element when the mouse button went down, so there was no click.";
  }

  const targetPath = pathOf(target);
  checkClick(targetPath, expectedUrl);
  const note = describeClick(targetPath);
  const isDone = withFocusEvents(() =>
    send(target, createPointerEvent("click", spot, { detail: 1 }))
  );
  return isDone ? note : undefined;
}

function describeClick(path: Element[]): string | undefined {
  if (path.some((node) => tagOf(node) === "select")) {
    return "The list of choices does not open for this click: use select-page-options.";
  }
  const button = getSubmitButton(path);
  return button?.form ? describeInvalidField(button.form, button) : undefined;
}

// Menus may open and close on these
function movePointer(spot: Spot): Spot {
  const { hit } = spot;
  const previous = hovered?.deref();
  const left = previous?.isConnected && previous !== hit ? previous : null;
  hovered = new WeakRef(hit);
  const path = pathOf(hit);
  const leftPath = left ? pathOf(left) : [];
  const isEntered = previous !== hit;

  for (const [prefix, create] of [
    ["pointer", createPointerEvent],
    ["mouse", createMouseEvent],
  ] as const) {
    const base = prefix === "pointer" ? { button: -1 } : {};
    const own = { bubbles: false, cancelable: false, composed: false };
    if (left) {
      const init = { ...base, relatedTarget: hit };
      send(left, create(`${prefix}out`, spot, init));
      for (const node of leftPath.filter((node) => !path.includes(node))) {
        send(node, create(`${prefix}leave`, spot, { ...init, ...own }));
      }
    }
    if (isEntered) {
      const init = { ...base, relatedTarget: left };
      send(hit, create(`${prefix}over`, spot, init));
      for (const node of path
        .filter((node) => !leftPath.includes(node))
        .reverse()) {
        send(node, create(`${prefix}enter`, spot, { ...init, ...own }));
      }
    }
    send(hit, create(`${prefix}move`, spot, base));
  }
  return spot;
}

const createMouseEvent = (
  type: string,
  point: Point,
  init: MouseEventInit = {}
): MouseEvent => new MouseEvent(type, createMouseInit(point, init));

const createPointerEvent = (
  type: string,
  point: Point,
  init: PointerEventInit = {}
): PointerEvent =>
  new PointerEvent(type, {
    pointerId: 0,
    pointerType: "mouse",
    isPrimary: true,
    ...createMouseInit(point, init),
  });

function createMouseInit<T extends MouseEventInit>({ x, y }: Point, init: T) {
  // Where the page is on the screen, which only Firefox tells
  const { mozInnerScreenX = 0, mozInnerScreenY = 0 } = window as {
    mozInnerScreenX?: number;
    mozInnerScreenY?: number;
  };
  return {
    bubbles: true,
    cancelable: true,
    composed: true,
    view: window,
    clientX: x,
    clientY: y,
    screenX: Math.round(mozInnerScreenX + x),
    screenY: Math.round(mozInnerScreenY + y),
    ...init,
  };
}

// The innermost element that takes the focus gets it. Without one, the focused element loses it.
function focusByClick(path: Element[]): void {
  withFocusEvents(() => {
    const before = focusedElement();
    for (const node of path) {
      // Its field gets the focus with the click
      if (tagOf(node) === "label") {
        return;
      }
      (node as HTMLElement).focus?.({ preventScroll: true });
      const focused = focusedElement();
      if (focused === node || focused !== before) {
        return;
      }
      if (node.shadowRoot?.delegatesFocus && node.shadowRoot.activeElement) {
        return;
      }
    }
    (before as HTMLElement | null)?.blur?.();
  });
}

/**
 * Activates an element as a key does: without a mouse
 */
export function clickByKey(
  element: Element,
  expectedUrl: string | undefined
): string | undefined {
  const path = pathOf(element);
  checkClick(path, expectedUrl);
  const note = describeClick(path);
  const isDone = withFocusEvents(() =>
    send(
      element,
      new PointerEvent("click", {
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
        pointerId: -1,
        isPrimary: true,
      })
    )
  );
  return isDone ? note : undefined;
}
