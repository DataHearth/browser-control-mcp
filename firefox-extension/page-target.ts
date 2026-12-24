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

export function checkUsable(element: Element): void {
  const path = pathOf(element);
  if (path.some((node) => node.hasAttribute("inert"))) {
    throw new Error(
      "That element is inert: the page lets nothing act on it for now, often because a dialog is open. Read the page again."
    );
  }
  const control = controlOf(element);
  const isDisabled = (node: Element) =>
    (DISABLEABLE_TAGS.includes(tagOf(node)) && node.matches(":disabled")) ||
    node.getAttribute("aria-disabled")?.toLowerCase() === "true";
  if (path.some(isDisabled) || (control && isDisabled(control))) {
    throw new Error(
      "That element is disabled. Something else in the page has to be done first, such as filling a required field."
    );
  }
  if (FRAME_TAGS.includes(tagOf(element))) {
    throw new Error(
      "That element holds another page, which these tools cannot act on"
    );
  }
  checkNotFileField(path);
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

function checkNotFileField(path: Element[]): void {
  if (path.some((node) => inputOf(controlOf(node) ?? node)?.type === "file")) {
    throw new Error(
      "That element chooses a file, which only the user can do: ask the user to choose the file in the tab"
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

function getSubmissionUrl(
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
    withFocusEvents(() => element.focus());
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

/* Results */

/**
 * Does something to an element, and describes it as it is then, or was if it left the page
 */
export function describeAction(
  element: Element,
  action: () => string | undefined
): ActionResult {
  const ref = referenceOf(element);
  const line = lineOf(element);
  const note = action();
  return { ref, element: element.isConnected ? lineOf(element) : line, note };
}
