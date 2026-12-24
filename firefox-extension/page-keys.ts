/**
 * Presses keys for the page agent. Firefox does nothing for a key event made by a script, except
 * following a link: what Enter and Space do otherwise is done here.
 */
import { clickByKey } from "./page-click";
import type {
  ActionResult,
  ElementOptions,
  PageKey,
  TargetInfo,
} from "./page-agent-types";
import {
  checkActivation,
  checkUsable,
  checkVisible,
  controlOf,
  describeAction,
  describeInvalidField,
  focus,
  getClickUrl,
  getElement,
  getEnterUrl,
  getImplicitSubmission,
  inputOf,
  isButton,
  send,
  withFocusEvents,
} from "./page-target";
import { focusedElement, isLink, lineOf, pathOf, tagOf } from "./page-tree";

const KEY_CODES: Record<PageKey, number> = {
  Enter: 13,
  Escape: 27,
  Space: 32,
  PageUp: 33,
  PageDown: 34,
  End: 35,
  Home: 36,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
};

export function inspectKey({
  ref,
  key,
}: ElementOptions & { key: PageKey }): TargetInfo {
  const element = findTarget(ref);
  return { element: lineOf(element), targetUrl: getKeyUrl(element, key) };
}

export function pressKey({
  ref,
  key,
  expectedTargetUrl,
}: ElementOptions & {
  key: PageKey;
  expectedTargetUrl?: string;
}): ActionResult {
  const element = findTarget(ref);
  return describeAction(element, () => {
    if (ref !== undefined) {
      focus(element as HTMLElement);
    }
    return sendKey(element, key, expectedTargetUrl);
  });
}

function findTarget(ref: string | undefined): Element {
  const requested = ref === undefined ? getFocused() : getElement(ref);
  if (!requested) {
    throw new Error("The page has nothing to get the key");
  }
  const element = controlOf(requested) ?? requested;
  checkUsable(element);
  if (ref !== undefined) {
    checkVisible(element);
  }
  return element;
}

// Nothing when the page has removed all its content
const getFocused = (): Element | null =>
  focusedElement() ?? document.body ?? document.documentElement;

function getKeyUrl(element: Element, key: PageKey): string | undefined {
  const path = pathOf(element);
  if (key === "Enter") {
    return getEnterUrl(path);
  }
  return key === "Space" && isActivatedBySpace(element)
    ? getClickUrl(path)
    : undefined;
}

const isActivatedBySpace = (element: Element): boolean =>
  isButton(element) ||
  ["checkbox", "radio"].includes(inputOf(element)?.type ?? "");

// Each event goes to the element that has the focus then: the page may move it in between
function sendKey(
  pressed: Element,
  key: PageKey,
  expectedUrl: string | undefined
): string | undefined {
  const check = (element: Element) =>
    checkActivation(pathOf(element), getKeyUrl(element, key), expectedUrl);
  check(pressed);
  const isPressed = sendKeyEvent(pressed, "keydown", key);

  let note: string | undefined;
  const target = getFocused();
  if (target && target !== pressed) {
    note = `The page moved the focus to ${lineOf(target)} when the key went down, and the key did nothing there.`;
  } else if (target && isPressed && (key === "Enter" || key === "Space")) {
    // Firefox follows a link by itself, during this event
    check(target);
    if (sendKeyEvent(target, "keypress", key) && key === "Enter") {
      note = doEnter(target, expectedUrl);
    }
  }

  const released = getFocused();
  if (
    released &&
    sendKeyEvent(released, "keyup", key) &&
    key === "Space" &&
    isPressed &&
    released === pressed &&
    released.isConnected &&
    isActivatedBySpace(released)
  ) {
    note = clickByKey(released, expectedUrl);
  }
  return note;
}

function sendKeyEvent(element: Element, type: string, key: PageKey): boolean {
  const keyCode = KEY_CODES[key];
  const init: KeyboardEventInit & { which: number } = {
    bubbles: true,
    cancelable: true,
    composed: true,
    view: window,
    key: key === "Space" ? " " : key,
    code: key,
    keyCode,
    charCode: type === "keypress" ? keyCode : 0,
    which: keyCode,
  };
  return withFocusEvents(() => send(element, new KeyboardEvent(type, init)));
}

function doEnter(
  element: Element,
  expectedUrl: string | undefined
): string | undefined {
  if (!element.isConnected || pathOf(element).some(isLink)) {
    return undefined;
  }
  if (isButton(element)) {
    return clickByKey(element, expectedUrl);
  }
  if (
    tagOf(element) === "textarea" ||
    (element as HTMLElement).isContentEditable
  ) {
    return "Only the page's scripts got the key: no line break was added. type-in-page-element takes line breaks.";
  }
  const submission = getImplicitSubmission(element);
  if (!submission) {
    return undefined;
  }
  const { form, button } = submission;
  if (button) {
    return clickByKey(button, expectedUrl);
  }
  checkActivation(pathOf(element), getEnterUrl(pathOf(element)), expectedUrl);
  const note = describeInvalidField(form, undefined);
  form.requestSubmit();
  return note;
}
