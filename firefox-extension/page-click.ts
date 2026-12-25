/**
 * Clicks for the page agent, whose default actions Firefox does, and the pointer that only stays
 * on an element
 */
import type {
  ActionResult,
  Modifier,
  MouseButton,
  MouseTarget,
  NewTab,
  TargetInfo,
} from "./page-agent-types";
import {
  createMouseEvent,
  createPointerEvent,
  elementAt,
  isHeld,
  type Located,
  locate,
  moveOnto,
  movePointer,
  press,
  release,
  type Spot,
  startMouseAction,
  withModifiers,
  withPointerCapture,
} from "./page-mouse";
import {
  checkActivation,
  checkUsable,
  describeInvalidField,
  getClickUrl,
  getSubmitButton,
  isLeaving,
  pause,
  send,
  withFocusEvents,
} from "./page-target";
import { placeCaret, selectParagraph, selectWord } from "./page-selection";
import {
  describeOpener,
  followNewTabs,
  opensNewTab,
  targetOf,
} from "./page-popups";
import { isLink, lineOf, pathOf, referenceOf, tagOf } from "./page-tree";

export function inspectClick({
  target,
  button,
}: {
  target: MouseTarget;
  button: MouseButton;
}): TargetInfo {
  const { element, hit, x, y } = locate(target);
  return {
    ref: referenceOf(element),
    element: lineOf(element),
    targetUrl: button === "left" ? getClickUrl(pathOf(hit)) : undefined,
    points: [{ x, y }],
  };
}

export async function click({
  target,
  button,
  count,
  modifiers,
  expectedRef,
  expectedTargetUrl,
}: {
  target: MouseTarget;
  button: MouseButton;
  count: 1 | 2 | 3;
  modifiers: Modifier[];
  expectedRef: string;
  expectedTargetUrl?: string;
}): Promise<ActionResult> {
  const isLeft = button === "left";
  if (!isLeft && count > 1) {
    throw new Error("Only the left button can click several times");
  }
  const { element, hit } = locate(target);
  if (referenceOf(element) !== expectedRef) {
    throw new Error(
      `The page changed in the meantime: another element is there, so nothing was done. It is now ${lineOf(element)}`
    );
  }
  if (isLeft) {
    checkClick(pathOf(hit), expectedTargetUrl);
  }

  const describe = startMouseAction(element);
  followNewTabs();
  const act = async () => {
    const spot = moveOnto(target, element);
    if (!isLeft) {
      return describe(rightClickAt(spot));
    }
    const first = clickAt(spot, expectedTargetUrl, 1);
    const { note, clicked, isAllowed } = await clickAgain(
      spot,
      expectedTargetUrl,
      first,
      count
    );
    return {
      ...describe(note),
      newTab:
        clicked && isAllowed && expectedTargetUrl !== undefined
          ? findNewTab(pathOf(clicked), expectedTargetUrl, modifiers)
          : undefined,
    };
  };
  return withModifiers(modifiers, () => withPointerCapture(act));
}

// Firefox follows a link for a click made by a script, but in the same tab only
function findNewTab(
  path: Element[],
  url: string,
  modifiers: Modifier[]
): NewTab | undefined {
  const link = path.find(isLink);
  if (!link || modifiers.includes("alt")) {
    return undefined;
  }
  const isBackground = modifiers.includes("ctrl") || modifiers.includes("meta");
  const isForced = isBackground || modifiers.includes("shift");
  const target = targetOf(link);
  return isForced || opensNewTab(target)
    ? {
        url,
        isBackground,
        hasName: !isForced && target.toLowerCase() !== "_blank",
        ...describeOpener(link),
      }
    : undefined;
}

export function hover({ target }: { target: MouseTarget }): ActionResult {
  const { element, ...spot } = locate(target);
  const describe = startMouseAction(element);
  try {
    moveOnto(target, element);
    return describe();
  } catch {
    // The pointer is there all the same, on what it made the page show or move
    movePointer(spot);
    const under = elementAt(spot);
    return describe(
      under ? `Under the pointer, there is now ${lineOf(under)}.` : undefined
    );
  }
}

const checkClick = (path: Element[], expectedUrl: string | undefined) =>
  checkActivation(path, getClickUrl(path), expectedUrl);

interface Click {
  // Nothing when there was no click
  clicked?: Element;
  // Whether the page let its default action happen
  isAllowed?: boolean;
  note?: string;
}

function clickAt(
  spot: Spot,
  expectedUrl: string | undefined,
  detail: number
): Click {
  const { hit, clicked } = spot;
  checkClick(pathOf(hit), expectedUrl);
  const pressed = press(spot, 0, detail);
  const selectionNote = pressed.isAllowed ? select(spot, detail) : undefined;

  // The page may have moved or replaced something since
  const released = elementAt(spot);
  release(spot, pressed);
  const releasedPath = released ? pathOf(released) : [];
  const target = pathOf(hit).find((node) => releasedPath.includes(node));
  if (!target?.isConnected || !pathOf(target).includes(clicked)) {
    return {
      note: "The page moved, covered or removed that element when the mouse button went down, so there was no click.",
    };
  }

  const path = pathOf(target);
  checkClick(path, expectedUrl);
  const note = describeClick(path) ?? selectionNote;
  const isAllowed = withFocusEvents(() =>
    send(target, createPointerEvent("click", spot, { detail }))
  );
  return {
    clicked: target,
    isAllowed,
    note: isAllowed ? note : selectionNote,
  };
}

function select(spot: Spot, detail: number): string | undefined {
  if (detail === 3) {
    return selectParagraph(spot)
      ? undefined
      : "There is no text to select there.";
  }
  // With the others, Firefox adds to the selection, or selects a cell
  if (!isHeld("ctrl") && !isHeld("meta")) {
    if (detail === 1) {
      placeCaret(spot, isHeld("shift"));
    } else {
      selectWord(spot);
    }
  }
  return undefined;
}

/**
 * Does the other clicks of a double or triple click, unless one made the next another click
 */
async function clickAgain(
  spot: Located,
  expectedUrl: string | undefined,
  first: Click,
  count: number
): Promise<Click> {
  let last = first;
  for (let detail = 2; detail <= count && last.clicked; detail++) {
    const { isAllowed, note } = last;
    const stop = (reason: string) => ({
      ...last,
      note: [
        note,
        `There ${detail === 2 ? "was only one click" : "were only two clicks"}: ${reason}`,
      ]
        .filter(Boolean)
        .join(" "),
    });
    if (expectedUrl !== undefined && isAllowed) {
      return stop("that element loads a page, or sends a form.");
    }
    // Many pages only take a click into account afterwards
    await pause();
    if (isLeaving()) {
      return stop("the last one makes the page go to another one.");
    }
    const hit = elementAt(spot);
    if (!hit || !pathOf(hit).includes(spot.clicked)) {
      return stop("the last one moved, covered or removed that element.");
    }
    try {
      checkUsable(hit);
      last = clickAt({ ...spot, hit }, expectedUrl, detail);
    } catch (error) {
      return stop((error as Error).message);
    }
    if (detail === 2 && last.clicked?.isConnected) {
      send(last.clicked, createMouseEvent("dblclick", spot, { detail }));
    }
  }
  return last;
}

// "contextmenu" comes with the press on Linux and macOS, with the release on Windows
function rightClickAt(spot: Spot): string | undefined {
  const { hit, clicked } = spot;
  const pressed = press(spot, 2, 1);
  const isMenuFree =
    hit.isConnected &&
    send(
      hit,
      createPointerEvent("contextmenu", spot, {
        button: 2,
        buttons: 2,
        detail: 1,
        pressure: 0.5,
      })
    );
  const released = release(spot, pressed);
  if (released && pathOf(released).includes(clicked)) {
    send(
      released,
      createPointerEvent("auxclick", spot, { button: 2, detail: 1 })
    );
  }
  return isMenuFree
    ? "The page does not seem to have a menu of its own there. Firefox's own menu does not open for this click."
    : undefined;
}

function describeClick(path: Element[]): string | undefined {
  if (path.some((node) => tagOf(node) === "select")) {
    return "The list of choices does not open for this click: use select-page-options.";
  }
  const button = getSubmitButton(path);
  return button?.form ? describeInvalidField(button.form, button) : undefined;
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
