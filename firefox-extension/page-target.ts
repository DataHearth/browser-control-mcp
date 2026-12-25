/**
 * What the actions of the page agent share: finding out whether an element can be acted on, what
 * activating it would load, and giving it the focus and events.
 *
 * Every event may run code of the page, which can change or remove anything: what was checked
 * before an event has to be checked again after it.
 */
import type { ActionResult } from "./page-agent-types";
import {
  clip,
  collapseSpaces,
  flatChildren,
  focusedElement,
  isElement,
  isFileField,
  lineOf,
  linkUrlOf,
  MAX_NAME_LENGTH,
  pathOf,
  quote,
  referenceOf,
  resolveReference,
  tagOf,
} from "./page-tree";

const SUBMIT_TYPES = ["image", "submit"];
const BUTTON_TYPES = ["button", "reset", ...SUBMIT_TYPES];
const FRAME_TAGS = ["embed", "frame", "iframe", "object"];
const DISABLEABLE_TAGS = ["button", "input", "select", "textarea"];
const MAX_AREAS = 10;
const MAX_NODES_FOR_AREAS = 50;

export type FormButton = HTMLButtonElement | HTMLInputElement;

export function getElement(ref: string | undefined): Element {
  if (ref === undefined) {
    throw new Error("The reference of an element is missing");
  }
  return resolveReference(ref);
}

export const isFrame = (element: Element): boolean =>
  FRAME_TAGS.includes(tagOf(element));

export const inputOf = (element: Element): HTMLInputElement | null =>
  tagOf(element) === "input" ? (element as HTMLInputElement) : null;

export const controlOf = (label: Element): HTMLElement | null =>
  tagOf(label) === "label" ? (label as HTMLLabelElement).control : null;

export const isButton = (element: Element): boolean =>
  tagOf(element) === "button" ||
  tagOf(element) === "summary" ||
  BUTTON_TYPES.includes(inputOf(element)?.type ?? "");

const isSubmitButton = (element: Element): element is FormButton =>
  (tagOf(element) === "button" &&
    (element as HTMLButtonElement).type === "submit") ||
  SUBMIT_TYPES.includes(inputOf(element)?.type ?? "");

/* Checks */

/**
 * Checks that the page lets the user act on an element
 * @param isOnlyFocused When nothing is done to it: the arrows go through the disabled items of a
 * menu
 */
export function checkEnabled(element: Element, isOnlyFocused = false): void {
  const path = pathOf(element);
  if (path.some((node) => node.hasAttribute("inert"))) {
    throw new Error(
      "That element is inert: the page lets nothing act on it for now, often because a dialog is open. Read the page again."
    );
  }
  const control = controlOf(element);
  const isDisabled = (node: Element) =>
    (DISABLEABLE_TAGS.includes(tagOf(node)) && node.matches(":disabled")) ||
    (!isOnlyFocused &&
      node.getAttribute("aria-disabled")?.toLowerCase() === "true");
  if (path.some(isDisabled) || (control && isDisabled(control))) {
    throw new Error(
      "That element is disabled. Something else in the page has to be done first, such as filling a required field."
    );
  }
}

export function checkUsable(element: Element, isOnlyFocused = false): void {
  checkEnabled(element, isOnlyFocused);
  if (isFrame(element)) {
    throw new Error(
      `That element holds another page. Read it first, with read-page-elements and this reference, then act on the references that it gives: ${lineOf(element)}`
    );
  }
  checkNotFileField(pathOf(element));
}

export function checkVisible(element: Element): void {
  const isVisible = hasNoBox(element)
    ? getComputedStyle(element).visibility === "visible" && findShown(element)
    : element.checkVisibility({ visibilityProperty: true });
  if (!isVisible) {
    throw createHiddenError();
  }
}

export const createHiddenError = (): Error =>
  new Error(
    "That element is not visible at the moment. Read the page again: something may have to be opened first, or the page may show another element in its place."
  );

export const findFileField = (path: Element[]): Element | undefined =>
  path.map((node) => controlOf(node) ?? node).find(isFileField);

function checkNotFileField(path: Element[]): void {
  const field = findFileField(path);
  if (field) {
    throw new Error(
      `That element chooses a file, which only upload-page-files can do. Give it this reference: ${lineOf(field)}`
    );
  }
}

/* Where an element is */

const hasNoBox = (element: Element): boolean =>
  getComputedStyle(element).display === "contents";

/**
 * Finds what the user sees of an element that has no area of its own, such as a link around a
 * floating image: the first thing in it that has one. Else, it is the element itself.
 */
export function findShown(
  element: Element
): { node: Node; areas: DOMRect[] } | undefined {
  const queue: Node[] = [element];
  let budget = MAX_NODES_FOR_AREAS;
  for (let node = queue.shift(); node && budget-- > 0; node = queue.shift()) {
    const areas = Array.from(rectsOf(node))
      .slice(0, MAX_AREAS)
      .filter(({ width, height }) => width > 0 && height > 0);
    if (areas.length > 0) {
      return { node, areas };
    }
    if (isElement(node)) {
      const showsText = hasNoBox(node);
      for (const child of flatChildren(node)) {
        if (
          (isElement(child) ||
            (showsText && child.nodeType === Node.TEXT_NODE)) &&
          queue.length < budget
        ) {
          queue.push(child);
        }
      }
    }
  }
  return undefined;
}

function rectsOf(node: Node): DOMRectList {
  if (isElement(node)) {
    return node.getClientRects();
  }
  const range = document.createRange();
  range.selectNodeContents(node);
  return range.getClientRects();
}

/**
 * Scrolls to an element, or to what the user sees of it: Firefox does not scroll to an element
 * that has no box
 */
export function scrollTo(
  element: Element,
  options: ScrollIntoViewOptions
): void {
  const shown = findShown(element)?.node;
  const box =
    shown && isElement(shown)
      ? shown
      : pathOf(element).find((node) => !hasNoBox(node));
  box?.scrollIntoView({ behavior: "instant", ...options });
}

/* What an activation loads */

/**
 * Gets the URL that a click would load, given everything that the click goes through
 */
export function getClickUrl(path: Element[]): string | undefined {
  const button = getSubmitButton(path);
  // Firefox follows a link even when the click is on a button in it
  return getOnlyUrl([
    ...path.map(getLinkUrl),
    button?.form ? getSubmissionUrl(button.form, button) : undefined,
  ]);
}

/**
 * Gets the submit button that a click activates, by its label included
 */
export const getSubmitButton = (path: Element[]): FormButton | undefined =>
  path.map((node) => controlOf(node) ?? node).find(isSubmitButton);

/**
 * Gets the URL that Enter would load, given everything that the key goes through
 */
export function getEnterUrl(path: Element[]): string | undefined {
  const [target] = path;
  if (isButton(target)) {
    return getClickUrl(path);
  }
  const submission = getImplicitSubmission(target);
  return getOnlyUrl([
    ...path.map(getLinkUrl),
    submission && getSubmissionUrl(submission.form, submission.button),
  ]);
}

function getOnlyUrl(urls: (string | undefined)[]): string | undefined {
  const [url, ...others] = new Set(urls.filter((url) => url !== undefined));
  if (others.length > 0) {
    throw new Error(
      "That element both follows a link and sends a form, or follows several links: it cannot be told where it leads"
    );
  }
  return url;
}

function getLinkUrl(element: Element): string | undefined {
  const url = linkUrlOf(element);
  const isSamePage =
    url?.includes("#") && withoutHash(url) === withoutHash(location.href);
  return url?.startsWith("javascript:") || isSamePage ? undefined : url;
}

const withoutHash = (url: string): string => url.split("#", 1)[0];

/**
 * Gets the URL that a form is sent to, or nothing when it is not sent anywhere
 */
export function getSubmissionUrl(
  form: HTMLFormElement,
  button: FormButton | undefined
): string | undefined {
  const method = button?.hasAttribute("formmethod")
    ? button.formMethod
    : form.method;
  if (method === "dialog") {
    return undefined;
  }
  const url = button?.hasAttribute("formaction")
    ? button.formAction
    : form.action;
  return /^javascript:/i.test(url) ? undefined : url;
}

// Those in which Enter sends the form
const isSubmittingField = (element: Element): boolean => {
  const type = inputOf(element)?.type;
  return (
    type !== undefined &&
    !["color", "file", "hidden", "range", ...BUTTON_TYPES].includes(type)
  );
};

/**
 * Gets the form that Enter in a field sends, and its default button if it has one
 */
export function getImplicitSubmission(
  field: Element
): { form: HTMLFormElement; button?: FormButton } | undefined {
  const form = inputOf(field)?.form;
  if (!form || !isSubmittingField(field)) {
    return undefined;
  }
  // Unlike this, form.elements leaves out the images
  const root = form.getRootNode() as Document | ShadowRoot;
  const button = Array.from(
    root.querySelectorAll<FormButton>("button, input")
  ).find((element) => isSubmitButton(element) && element.form === form);
  if (button) {
    return button.matches(":disabled") ? undefined : { form, button };
  }
  const isBlocking = (element: Element) =>
    isSubmittingField(element) &&
    !["checkbox", "radio"].includes(inputOf(element)?.type ?? "");
  return Array.from(form.elements).filter(isBlocking).length > 1
    ? undefined
    : { form };
}

/**
 * Checks an element right before it gets the event that activates it
 */
export function checkActivation(
  path: Element[],
  url: string | undefined,
  expectedUrl: string | undefined
): void {
  checkNotFileField(path);
  if (url !== expectedUrl) {
    throw new Error(
      "The page changed where that element leads, so it was not activated. Read the page again."
    );
  }
}

/**
 * Tells why Firefox will not send a form, if a field of it is not valid
 */
export function describeInvalidField(
  form: HTMLFormElement,
  button: FormButton | undefined
): string | undefined {
  if (form.noValidate || button?.formNoValidate) {
    return undefined;
  }
  const field = Array.from(form.elements).find(
    (element) => tagOf(element) !== "fieldset" && element.matches(":invalid")
  ) as HTMLInputElement | undefined;
  return (
    field &&
    `Firefox does not send the form, because of this field: ${lineOf(field)}. It says ${quote(
      clip(collapseSpaces(field.validationMessage ?? ""), MAX_NAME_LENGTH)
    )}.`
  );
}

/* Events */

/**
 * Sends an event, and tells whether the page let its default action happen
 */
export const send = (target: Element, event: Event): boolean =>
  target.dispatchEvent(event);

/**
 * Does something that may move the focus. In a tab or a window in the background, Firefox moves
 * it without an event until the user comes back, so this sends the events that pages wait for.
 */
export function withFocusEvents<T>(action: () => T): T {
  const from = focusedElement();
  const result = action();
  const to = focusedElement();
  if (document.hasFocus() || from === to) {
    return result;
  }
  const sendAll = (
    target: Element | null,
    types: string[],
    relatedTarget: Element | null
  ) => {
    if (target?.isConnected && target !== document.body) {
      for (const type of types) {
        send(
          target,
          new FocusEvent(type, {
            bubbles: type.startsWith("focus") && type !== "focus",
            composed: true,
            relatedTarget,
            view: window,
          })
        );
      }
    }
  };
  sendAll(from, ["blur", "focusout"], to);
  sendAll(to, ["focus", "focusin"], from);
  return result;
}

/**
 * Gives the focus to an element, and fails when the page keeps it elsewhere
 */
export function focus(element: HTMLElement): void {
  if (focusedElement() !== element) {
    // Else Firefox scrolls a text field to its caret a moment later, which undoes what a key
    // scrolled in the meantime
    withFocusEvents(() => element.focus({ preventScroll: true }));
    scrollTo(element, { block: "nearest", inline: "nearest" });
  }
  const focused = focusedElement();
  if (!element.isConnected) {
    throw new Error(
      "The page removed that element when it got the focus. Read the page again."
    );
  }
  if (focused !== element) {
    throw new Error(
      "That element does not take the focus" +
        (focused && focused !== document.body
          ? `, which is on ${lineOf(focused)}`
          : "") +
        ". Read the page again: a dialog may be open, or the element that takes the focus may be another one."
    );
  }
}

/* Time */

// Three frames: what a page puts off to the next one is done
const PAUSE_MS = 50;

let isPageLeaving = false;
let endPause: (() => void) | undefined;

/**
 * Tells whether the page is on its way to another one, during watchDeparture()
 */
export const isLeaving = (): boolean => isPageLeaving;

/**
 * Gives a turn to the timers of the page. In a tab in the background, it lasts a second.
 */
export const pause = (): Promise<void> =>
  new Promise((resolve) => {
    if (isPageLeaving) {
      resolve();
      return;
    }
    endPause = resolve;
    setTimeout(resolve, PAUSE_MS);
  });

/**
 * Gives a turn to what the page has put off, but for its timers. Unlike a timer, it does not
 * last longer in a tab in the background.
 */
export const nextTask = (): Promise<void> =>
  new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });

/**
 * Notices, during an action, that the page starts to go away. The pauses end there: executeScript
 * never answers for a promise that is still pending when its page is gone.
 */
export async function watchDeparture<T>(action: () => Promise<T>): Promise<T> {
  const leave = () => {
    isPageLeaving = true;
    endPause?.();
  };
  isPageLeaving = false;
  // Not for longer than the action: such a listener can keep Firefox from caching the page
  window.addEventListener("beforeunload", leave);
  try {
    return await action();
  } finally {
    window.removeEventListener("beforeunload", leave);
  }
}

/* Results */

/**
 * Remembers an element before it is acted on. The result then describes it as it has become, or
 * as it was if it left the page.
 */
export function startAction(element: Element): (note?: string) => ActionResult {
  const ref = referenceOf(element);
  const line = lineOf(element);
  return (note) => ({
    ref,
    element: element.isConnected ? lineOf(element) : line,
    note,
  });
}

export function describeAction(
  element: Element,
  action: () => string | undefined
): ActionResult {
  const describe = startAction(element);
  return describe(action());
}
