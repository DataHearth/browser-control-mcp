/**
 * Moves the focus as the Tab key does, for the page agent: no script can ask Firefox for it
 */
import { inputOf, withFocusEvents } from "./page-target";
import {
  flatChildren,
  focusedElement,
  isEditingHost,
  isElement,
  isLink,
  shadowRootOf,
  tagOf,
} from "./page-tree";

// Embedded pages are left out: these tools cannot act on them
const NEVER_STOPS = ["embed", "frame", "iframe", "object"];

/**
 * Gives the focus to what comes next, or before
 * @returns The element that got it, or undefined at the end of the page, which then has none
 */
export function moveFocus(isBackward: boolean): Element | undefined {
  const start = focusedElement();
  const isInPage =
    start && start !== document.body && start !== document.documentElement;
  const stops = findStops([document.documentElement], isInPage ? start : null);
  if (isBackward) {
    stops.reverse();
  }
  for (const stop of stops.slice(isInPage ? stops.indexOf(start) + 1 : 0)) {
    // Firefox refuses what a modal dialog covers, for one
    withFocusEvents(() =>
      (stop as HTMLElement).focus({ focusVisible: true } as FocusOptions)
    );
    // The page may have moved it further
    const focused = focusedElement();
    if (focused && focused !== start) {
      if (focused === stop && inputOf(stop)) {
        // Without effect on the types that hold no text
        (stop as HTMLInputElement).select();
      }
      return focused;
    }
  }
  if (isInPage) {
    withFocusEvents(() => (start as HTMLElement).blur());
  }
  return undefined;
}

/**
 * Lists the stops of the Tab key among these nodes and what they contain. A shadow root and the
 * content of a slot have an order of their own, which takes the place of their host.
 */
function findStops(nodes: Iterable<Node>, start: Element | null): Element[] {
  const groups: { index: number; stops: Element[] }[] = [];
  const add = (node: Node) => {
    if (!isElement(node) || node.hasAttribute("inert")) {
      return;
    }
    const index = tabIndexOf(node);
    const shadowRoot = shadowRootOf(node);
    const hasOwnOrder = !!shadowRoot || tagOf(node) === "slot";
    if (hasOwnOrder && node.hasAttribute("tabindex") && index < 0) {
      return;
    }
    // Where to start from, even when Tab does not stop there
    const isStop = node === start || (index >= 0 && isReachable(node));
    if (isStop && !shadowRoot?.delegatesFocus) {
      groups.push({ index: Math.max(index, 0), stops: [node] });
    }
    if (hasOwnOrder) {
      groups.push({
        index: Math.max(index, 0),
        stops: findStops(flatChildren(node), start),
      });
    } else {
      for (const child of flatChildren(node)) {
        add(child);
      }
    }
  };
  for (const node of nodes) {
    add(node);
  }
  const ranks = (index: number) => index || Infinity;
  return groups
    .sort((a, b) => (a.index === b.index ? 0 : ranks(a.index) - ranks(b.index)))
    .flatMap(({ stops }) => stops);
}

// The property is 0 for links without an address, and -1 for what Firefox stops at because of
// what it is: editors and the boxes that scroll
function tabIndexOf(element: Element): number {
  const { tabIndex = -1 } = element as Partial<HTMLElement>;
  if (element.hasAttribute("tabindex")) {
    return tabIndex;
  }
  const isPlainAnchor = element.localName === "a" && !isLink(element);
  return (tabIndex >= 0 && !isPlainAnchor) ||
    isEditingHost(element) ||
    isScrollBox(element)
    ? 0
    : -1;
}

function isScrollBox(element: Element): boolean {
  const { scrollHeight, clientHeight, scrollWidth, clientWidth } = element;
  if (
    (scrollHeight <= clientHeight && scrollWidth <= clientWidth) ||
    element === document.body ||
    element === document.documentElement
  ) {
    return false;
  }
  const { overflowX, overflowY } = getComputedStyle(element);
  return /auto|scroll/.test(`${overflowX} ${overflowY}`);
}

const isReachable = (element: Element): boolean =>
  !NEVER_STOPS.includes(tagOf(element)) &&
  !element.matches(":disabled") &&
  // The part of an image that is a link has no box
  (tagOf(element) === "area" ||
    element.checkVisibility({ visibilityProperty: true })) &&
  !isSkippedRadio(element);

// Tab stops once in a group: on the chosen button, or on the first one
function isSkippedRadio(element: Element): boolean {
  const group = radioGroupOf(element);
  return (
    group.length > 0 &&
    element !== (group.find(({ checked }) => checked) ?? group[0])
  );
}

/**
 * Lists the buttons of a group of radio buttons. Empty for anything else.
 */
export function radioGroupOf(element: Element): HTMLInputElement[] {
  const radio = inputOf(element);
  if (radio?.type !== "radio") {
    return [];
  }
  const { name, form } = radio;
  const root = radio.getRootNode() as Document | ShadowRoot;
  return name === ""
    ? [radio]
    : Array.from(
        root.querySelectorAll<HTMLInputElement>("input[type=radio]")
      ).filter((other) => other.name === name && other.form === form);
}
