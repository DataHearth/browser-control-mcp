/**
 * The pointer of the page agent: where to put it to act on an element, and its events. Firefox
 * does the default actions of those it follows for a script, such as those of a click.
 */
import type { ActionResult, MouseTarget } from "./page-agent-types";
import {
  forgetRoots,
  getUnreadStyles,
  pointedElement,
  pointTo,
} from "./page-hover";
import {
  checkUsable,
  controlOf,
  createHiddenError,
  findShown,
  getElement,
  isButton,
  scrollTo,
  send,
  startAction,
  withFocusEvents,
} from "./page-target";
import {
  focusedElement,
  isInteractive,
  isLink,
  lineOf,
  MAX_NAME_LENGTH,
  pathOf,
  quote,
  shadowRootOf,
  tagOf,
  textOf,
} from "./page-tree";

export interface Point {
  x: number;
  y: number;
}

// Where to put the pointer to act on an element
export interface Spot extends Point {
  // The innermost element at that point
  hit: Element;
  // What must get the events: the element to act on, or its label
  clicked: Element;
}

export interface Located extends Spot {
  // What the caller of the tool asked for, or what is at the point that it gave
  element: Element;
}

/* Where to put the pointer */

/**
 * Finds the element to act on, and checks that a mouse can
 */
export function locate(target: MouseTarget, mayScroll = true): Located {
  if ("ref" in target) {
    const element = getElement(target.ref);
    return { ...findSpotAnyway(element, mayScroll), element };
  }
  const { x, y } = target;
  if (!(x >= 0 && y >= 0 && x < innerWidth && y < innerHeight)) {
    throw new Error(
      `The point ${x}, ${y} is out of the visible part of the page, which is ${innerWidth}x${innerHeight} CSS pixels`
    );
  }
  const hit = elementAt(target);
  if (!hit) {
    throw new Error(`The page has nothing at the point ${x}, ${y}`);
  }
  checkUsable(hit);
  const element = pathOf(hit).find(isInteractive) ?? hit;
  return { x, y, hit, clicked: element, element };
}

class ObstacleError extends Error {}

/**
 * Finds a spot even under what is only open for the pointer, such as a menu: it closes when the
 * pointer goes no further than what is around both. The element itself does not get the pointer
 * before it can: its own style for :hover may lift it over what covers it.
 */
function findSpotAnyway(element: Element, mayScroll: boolean): Spot {
  try {
    return findSpot(element, mayScroll);
  } catch (error) {
    const pointed = pointedElement();
    if (!pointed || !(error instanceof ObstacleError)) {
      throw error;
    }
    const pointedPath = pathOf(pointed);
    pointTo(
      pathOf(element).find((node) => pointedPath.includes(node)) ??
        document.documentElement
    );
    try {
      return findSpot(element, mayScroll);
    } catch {
      pointTo(pointed);
      throw error;
    }
  }
}

function findSpot(element: Element, mayScroll: boolean): Spot {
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
  for (const isScrolled of mayScroll ? [false, true] : [false]) {
    obstacle = undefined;
    for (const clicked of candidates) {
      if (isScrolled) {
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
        "That element is out of the visible part of the page" +
          (mayScroll ? ", and scrolling does not bring it there" : "")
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

export function elementAt({ x, y }: Point): Element | null {
  let element = document.elementFromPoint(x, y);
  for (;;) {
    const inner: Element | null | undefined =
      element && shadowRootOf(element)?.elementFromPoint(x, y);
    if (!inner || inner === element) {
      return element;
    }
    element = inner;
  }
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
    return new ObstacleError(
      `That element does not take clicks: one there reaches what is around it, ${lineOf(obstacle)}. Read the page again to find what to click.`
    );
  }
  // All of what covers the element: a whole banner rather than a paragraph in it
  const cover = pathOf(obstacle)
    .filter((node) => !path.includes(node))
    .pop() as Element;
  const text = textOf(cover, MAX_NAME_LENGTH);
  return new ObstacleError(
    `That element is covered by another one: ${lineOf(cover)}` +
      (text ? `, whose text starts with ${quote(text)}` : "") +
      ". Close it first, or scroll the page. If the pointer opened it, move it elsewhere with hover-page-element. read-page-elements with that reference lists what it contains."
  );
}

/* The capture of the pointer */

// The one of the mouse
const POINTER_ID = 0;

// The element that the page wants to get all the events of the pointer, then the one that knows
let wantedCaptor: Element | undefined;
let captor: Element | undefined;

type CaptureMethod =
  | "setPointerCapture"
  | "releasePointerCapture"
  | "hasPointerCapture";

/**
 * Lets the page capture the pointer during an action, as sliders do. Firefox only knows the real
 * pointer: for this one, its own methods throw or have no effect, and what the page does next
 * in its handler is lost. So the page gets others until the end of the action.
 */
export async function withPointerCapture<T>(
  action: () => Promise<T>
): Promise<T> {
  let isActing = true;
  const native = Element.prototype;
  const replace = <R>(name: CaptureMethod, method: (element: Element) => R) =>
    // The page may keep it, and call it on anything
    function (this: Element, pointerId: number) {
      return isActing && pointerId === POINTER_ID && this instanceof Element
        ? method(this)
        : (native[name] as (pointerId: number) => unknown).call(
            this,
            pointerId
          );
    };
  const restore = replaceInPage({
    setPointerCapture: replace("setPointerCapture", (element) => {
      wantedCaptor = element;
    }),
    releasePointerCapture: replace("releasePointerCapture", (element) => {
      wantedCaptor = wantedCaptor === element ? undefined : wantedCaptor;
    }),
    hasPointerCapture: replace(
      "hasPointerCapture",
      (element) => wantedCaptor === element
    ),
  });
  try {
    return await action();
  } finally {
    isActing = false;
    wantedCaptor = undefined;
    captor = undefined;
    restore();
  }
}

function replaceInPage(
  methods: Record<CaptureMethod, (pointerId: number) => unknown>
): () => void {
  const { exportFunction } = globalThis as {
    exportFunction?: (method: object, target: object) => object;
  };
  const { wrappedJSObject: prototype } = Element.prototype as {
    wrappedJSObject?: Element;
  };
  const undo: (() => void)[] = [];
  if (exportFunction && prototype) {
    for (const [name, method] of Object.entries(methods)) {
      const own = Object.getOwnPropertyDescriptor(prototype, name);
      // Some pages freeze it
      if (own?.configurable) {
        const value = exportFunction(method, prototype);
        Object.defineProperty(prototype, name, { ...own, value });
        undo.push(() => Object.defineProperty(prototype, name, own));
      }
    }
  }
  return () => {
    for (const restore of undo) {
      restore();
    }
  };
}

function followCapture(point: Point): void {
  const wanted = wantedCaptor?.isConnected ? wantedCaptor : undefined;
  if (wanted === captor) {
    return;
  }
  const previous = captor;
  captor = wanted;
  const init = { cancelable: false };
  if (previous?.isConnected) {
    send(previous, createPointerEvent("lostpointercapture", point, init));
  }
  if (wanted) {
    send(wanted, createPointerEvent("gotpointercapture", point, init));
  }
}

/* The events of the mouse */

let hovered: WeakRef<Element> | undefined;
// Where the pointer is, in the page then on the screen
let lastPoint: Point | undefined;
let lastPosition: Point | undefined;

/**
 * Follows what the page did since the last call: new styles, or another element under the pointer
 */
export function followPage(): void {
  forgetRoots();
  if (lastPoint) {
    const pointed = pointedElement();
    const isThere = pointed?.isConnected && pointed.checkVisibility();
    placePointer(lastPoint, isThere ? pointed : elementAt(lastPoint));
  }
}

function placePointer(point: Point, element: Element | null | undefined) {
  lastPoint = point;
  if (element) {
    pointTo(element);
  }
}

/**
 * Remembers an element as startAction() does, for an action that moves the pointer
 */
export function startMouseAction(
  element: Element
): (note?: string) => ActionResult {
  const describe = startAction(element);
  return (note) => ({ ...describe(note), unreadStyles: getUnreadStyles() });
}

// A button of the mouse that is down
export interface Press {
  button: 0 | 2;
  // How many clicks in a row, with this one
  detail: number;
  // As for a mouse, the page that prevents "pointerdown" gets no mouse events until the release
  hasMouseEvents: boolean;
  // Whether the page lets a drag start
  isAllowed: boolean;
}

const maskOf = ({ button }: Pick<Press, "button">): number =>
  button === 0 ? 1 : 2;

export function press(
  spot: Spot,
  button: Press["button"],
  detail: number
): Press {
  const { hit } = spot;
  const init = { button, buttons: maskOf({ button }) };
  const hasMouseEvents = send(
    hit,
    createPointerEvent("pointerdown", spot, { ...init, pressure: 0.5 })
  );
  followCapture(spot);
  const isAllowed =
    hasMouseEvents &&
    send(hit, createMouseEvent("mousedown", spot, { ...init, detail }));
  if (isAllowed) {
    focusByClick(pathOf(hit));
  }
  return { button, detail, hasMouseEvents, isAllowed };
}

/**
 * Releases the button of the mouse
 * @returns What was under the pointer, or had captured it
 */
export function release(
  point: Point,
  { button, detail, hasMouseEvents }: Press
): Element | null {
  followCapture(point);
  const target = captor ?? elementAt(point);
  if (target) {
    send(target, createPointerEvent("pointerup", point, { button }));
    if (hasMouseEvents) {
      send(target, createMouseEvent("mouseup", point, { button, detail }));
    }
  }
  wantedCaptor = undefined;
  followCapture(point);
  placePointer(point, elementAt(point));
  return target;
}

/**
 * Moves the pointer. Menus may open and close on its events.
 */
export function movePointer(point: Point, pressed?: Press): void {
  followCapture(point);
  const hit = captor ?? elementAt(point);
  if (!hit) {
    return;
  }
  const previous = hovered?.deref();
  const left = previous?.isConnected && previous !== hit ? previous : null;
  hovered = new WeakRef(hit);
  // Firefox also does it before the events
  placePointer(point, hit);
  const path = pathOf(hit);
  const leftPath = left ? pathOf(left) : [];
  const isEntered = previous !== hit;
  const buttons = pressed ? maskOf(pressed) : 0;
  const hasMouseEvents = pressed?.hasMouseEvents ?? true;
  const { screenX, screenY } = createMouseInit(point, {});
  // Pages that drag by these only follow them
  const movement = {
    movementX: screenX - (lastPosition?.x ?? screenX),
    movementY: screenY - (lastPosition?.y ?? screenY),
  };
  lastPosition = { x: screenX, y: screenY };

  for (const [prefix, create, base] of [
    [
      "pointer",
      createPointerEvent,
      { button: -1, buttons, pressure: buttons ? 0.5 : 0 },
    ],
    ...(hasMouseEvents
      ? ([["mouse", createMouseEvent, { buttons }]] as const)
      : []),
  ] as const) {
    const own = { bubbles: false, cancelable: false, composed: false };
    if (left) {
      const init = { ...base, relatedTarget: hit };
      send(left, create(`${prefix}out`, point, init));
      for (const node of leftPath.filter((node) => !path.includes(node))) {
        send(node, create(`${prefix}leave`, point, { ...init, ...own }));
      }
    }
    if (isEntered) {
      const init = { ...base, relatedTarget: left };
      send(hit, create(`${prefix}over`, point, init));
      for (const node of path
        .filter((node) => !leftPath.includes(node))
        .reverse()) {
        send(node, create(`${prefix}enter`, point, { ...init, ...own }));
      }
    }
    send(hit, create(`${prefix}move`, point, { ...base, ...movement }));
  }
}

/**
 * Moves the pointer onto an element, and finds it again: something may show, or move away, when
 * the pointer arrives
 */
export function moveOnto(target: MouseTarget, element: Element): Located {
  const before = locate(target);
  movePointer(before);
  const spot = locate(target);
  if (spot.element !== element) {
    throw new Error(
      `Another element came to that point with the pointer, so nothing more was done: ${lineOf(spot.element)}`
    );
  }
  if (spot.hit !== before.hit) {
    movePointer(spot);
  }
  return spot;
}

export const createMouseEvent = (
  type: string,
  point: Point,
  init: MouseEventInit = {}
): MouseEvent => new MouseEvent(type, createMouseInit(point, init));

export const createPointerEvent = (
  type: string,
  point: Point,
  init: PointerEventInit = {}
): PointerEvent =>
  new PointerEvent(type, {
    pointerId: POINTER_ID,
    pointerType: "mouse",
    isPrimary: true,
    ...createMouseInit(point, init),
  });

export function createMouseInit<T extends MouseEventInit>(
  { x, y }: Point,
  init: T
) {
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
      const shadowRoot = shadowRootOf(node);
      if (shadowRoot?.delegatesFocus && shadowRoot.activeElement) {
        return;
      }
    }
    (before as HTMLElement | null)?.blur?.();
  });
}
