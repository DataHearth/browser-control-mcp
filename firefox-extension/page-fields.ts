/**
 * Fills the fields and the lists of choices, for the page agent.
 *
 * Properties are set through the setters of the browser: a framework that defines its own on an
 * element, as React does to track a value, only learns of the change from the events, as when
 * the user types.
 */
import type { ActionResult, ElementOptions } from "./page-agent-types";
import {
  checkUsable,
  checkVisible,
  controlOf,
  describeAction,
  focus,
  getElement,
  inputOf,
  send,
} from "./page-target";
import {
  clip,
  collapseSpaces,
  focusedElement,
  hasSecretValue,
  isElement,
  MAX_OPTION_LENGTH,
  MAX_VALUE_LENGTH,
  optionsOf,
  quote,
  tagOf,
} from "./page-tree";

export type TextControl = HTMLInputElement | HTMLTextAreaElement;

export const FORMATS: Record<string, string> = {
  color: "#rrggbb",
  date: "YYYY-MM-DD",
  "datetime-local": "YYYY-MM-DDTHH:MM",
  month: "YYYY-MM",
  number: "digits, with a point for the decimals",
  range: "digits, with a point for the decimals",
  time: "HH:MM, on 24 hours",
  week: "YYYY-Www",
};

// Each takes Firefox longer than the previous one: this many take 2 s, ten times more, minutes
const MAX_EDITOR_LINES = 2000;

/* Text */

// "insert" writes in place of the selection, or at the caret
type TypingMode = "replace" | "append" | "insert";

// The fields whose text the user types, with or without a format
export const isTextControl = (element: Element): element is TextControl =>
  tagOf(element) === "textarea" ||
  /^(email|number|password|search|tel|text|url)$/.test(
    inputOf(element)?.type ?? ""
  );

export function typeText({
  ref,
  text,
  mode,
  allowSecretFields,
}: ElementOptions & {
  text: string;
  mode: TypingMode;
  allowSecretFields: boolean;
}): ActionResult {
  const requested = getElement(ref);
  const field = controlOf(requested) ?? requested;
  const host = editingHostOf(field);
  const control =
    tagOf(field) === "textarea" || inputOf(field)
      ? (field as TextControl)
      : null;
  const check = () => {
    checkUsable(field);
    checkVisible(field);
    checkTypable(field, control, host, allowSecretFields);
    if (control) {
      checkFormat(control, newText, mode);
    }
    if (mode === "insert") {
      checkCaret(field, control, host);
    }
  };
  const newText = text.replace(/\r\n?/g, "\n");

  check();
  if (!control && newText.split("\n").length > MAX_EDITOR_LINES) {
    throw new Error(
      `That editor takes at most ${MAX_EDITOR_LINES} lines at once. Nothing was typed.`
    );
  }
  return describeAction(requested, () => {
    // Some pages make a field editable, or a password field, when it gets the focus
    focus((host ?? field) as HTMLElement);
    check();
    return control
      ? typeInControl(control, newText, mode)
      : typeInEditor(
          // The page may replace a paragraph whose text goes
          (mode === "insert" ? host : field) as HTMLElement,
          newText,
          mode
        );
  });
}

// The focus alone would put the caret at a place that nobody chose
function checkCaret(
  field: Element,
  control: TextControl | null,
  host: Element | null
): void {
  if (control && control.selectionStart === null) {
    throw new Error(
      'Firefox does not tell where the caret is in a field of that type. Use the mode "replace" or "append".'
    );
  }
  const selection = getSelection();
  const isInField = [selection?.anchorNode, selection?.focusNode].every(
    (node) => field.contains(node ?? null)
  );
  if (focusedElement() !== (host ?? field) || !(control || isInField)) {
    throw new Error(
      "The caret is not in that element, so nothing was typed. First put it there with click-page-element, whose triple click selects a paragraph to replace, or move it with press-page-key."
    );
  }
}

export function editingHostOf(element: Element): HTMLElement | null {
  let host: HTMLElement | null = null;
  let node = element as HTMLElement | null;
  while (node?.isContentEditable) {
    host = node;
    node = node.parentElement;
  }
  return host;
}

export function checkTypable(
  field: Element,
  control: TextControl | null,
  host: Element | null,
  allowSecretFields: boolean
): void {
  if (tagOf(field) === "select") {
    throw new Error(
      "That element is a list of choices: use select-page-options"
    );
  }
  if (
    control
      ? /^(button|checkbox|image|radio|reset|submit)$/.test(control.type)
      : !host
  ) {
    throw new Error(
      "That element is not a field to type in. Use click-page-element for a button, a box or a custom list, or read that element to find its field."
    );
  }
  checkNotSecret(field, allowSecretFields);
  if (host) {
    checkNotSecret(host, allowSecretFields);
  }
}

export function checkNotSecret(
  field: Element,
  allowSecretFields: boolean
): void {
  if (!allowSecretFields && hasSecretValue(field)) {
    throw new Error(
      "That field holds a password, a code or payment details, so the MCP server may not fill it: ask the user to fill it in the tab"
    );
  }
}

// Not before the field has the focus: some pages keep it from being filled by the browser until
// then
export function checkWritable(field: Element): void {
  if (
    (field as Partial<TextControl>).readOnly ||
    field.getAttribute("aria-readonly")?.toLowerCase() === "true"
  ) {
    throw new Error(
      "That field is read-only. The page may fill it from something else, such as a button or a calendar next to it."
    );
  }
}

function checkFormat(
  { type, value }: TextControl,
  text: string,
  mode: TypingMode
): void {
  if (type !== "textarea" && text.includes("\n")) {
    throw new Error(
      "That field holds a single line: type a text without line breaks. press-page-key with Enter sends a form."
    );
  }
  // Firefox empties a field that gets a value of another format
  const isAdded = mode === "append" && value !== "";
  if (
    text !== "" &&
    Object.hasOwn(FORMATS, type) &&
    !isWellFormed(type, isAdded ? value + text : text)
  ) {
    throw new Error(
      `That field takes another format: ${FORMATS[type]}. Nothing was typed.` +
        (isAdded
          ? ' It already holds a value, which the mode "replace" removes first.'
          : "")
    );
  }
}

const isWellFormed = (type: string, text: string): boolean =>
  type === "color"
    ? /^#[0-9a-f]{6}$/i.test(text)
    : sanitize(type === "range" ? "number" : type, text) !== "";

// The value that a field of this type holds after getting this one
function sanitize(type: string, value: string): string {
  if (type === "textarea") {
    return value;
  }
  const input = document.createElement("input");
  input.type = type;
  input.value = value;
  return input.value;
}

function typeInControl(
  control: TextControl,
  text: string,
  mode: TypingMode
): string | undefined {
  checkWritable(control);
  const { type, value: before } = control;
  const [start, end] = {
    replace: [0, before.length],
    append: [before.length, before.length],
    insert: [control.selectionStart ?? 0, control.selectionEnd ?? 0],
  }[mode];
  const insertAt = (added: string) =>
    before.slice(0, start) + added + before.slice(end);
  const wanted = insertAt(text);
  // The other types have no typing events: their value comes from a picker or a slider
  const isTyped = !Object.hasOwn(FORMATS, type) || type === "number";
  // The attribute has no effect on the types that take a format
  const limit = Object.hasOwn(FORMATS, type) ? -1 : control.maxLength;
  // As in a browser, a text that is already too long only stops growing
  const room = limit - (before.length - (end - start));
  const added = limit >= 0 ? text.slice(0, Math.max(room, 0)) : text;
  const value = insertAt(added);

  if (mode === "replace") {
    control.select();
  } else if (mode === "append" && control.selectionStart !== null) {
    control.setSelectionRange(before.length, before.length);
  }
  const init: InputEventInit = {
    bubbles: true,
    composed: true,
    view: window,
    ...(text === ""
      ? { inputType: "deleteContentBackward" }
      : { inputType: "insertText", data: text }),
  };
  if (
    !isTyped ||
    send(control, new InputEvent("beforeinput", { ...init, cancelable: true }))
  ) {
    control.value = value;
    if (mode === "insert") {
      const caret = start + added.length;
      control.setSelectionRange(caret, caret);
    }
    send(
      control,
      isTyped
        ? new InputEvent("input", init)
        : new Event("input", { bubbles: true, composed: true })
    );
  }
  if (control.value !== before) {
    send(control, new Event("change", { bubbles: true }));
  }

  if (control.value === sanitize(type === "range" ? "number" : type, wanted)) {
    return undefined;
  }
  if (hasSecretValue(control)) {
    return "The field does not hold the text asked. Its content is hidden.";
  }
  return `The field does not hold the text asked${
    value === wanted
      ? ""
      : `, which is longer than the ${limit} characters it takes`
  }. ${describeContent(control.value)}`;
}

const describeContent = (content: string): string =>
  `Its content, of length ${content.length}, is ${quote(clip(content, MAX_VALUE_LENGTH))}.`;

/**
 * Runs an editing command of the browser. Unlike events made here, its own are trusted, and
 * Firefox sends "beforeinput" for it.
 * @param inputType What its events must say to the page, when a key would have done more than
 * the command
 * @returns Whether the page let Firefox do it. Many editors do it themselves, and later.
 */
export function edit(
  command: string,
  value?: string,
  inputType?: string
): boolean {
  let beforeInput: Event | undefined;
  let input: Event | undefined;
  const follow = (event: Event) => {
    if (!event.isTrusted) {
      return;
    }
    if (event.type === "beforeinput") {
      beforeInput ??= event;
    } else if (beforeInput?.eventPhase === Event.NONE) {
      // Before that, it comes from a command that the page runs in its own listener
      input ??= event;
    }
    if (inputType && (event === beforeInput || event === input)) {
      const { wrappedJSObject: shown = event } = event as {
        wrappedJSObject?: Event;
      };
      Reflect.defineProperty(shown, "inputType", {
        value: inputType,
        configurable: true,
      });
    }
  };
  const types = ["beforeinput", "input"];
  for (const type of types) {
    window.addEventListener(type, follow, true);
  }
  document.execCommand(command, false, value);
  for (const type of types) {
    window.removeEventListener(type, follow, true);
  }
  return !beforeInput?.defaultPrevented;
}

function typeInEditor(
  editor: HTMLElement,
  text: string,
  mode: TypingMode
): string | undefined {
  checkWritable(editor);
  const before = editor.innerText;
  if (mode === "append") {
    getSelection()?.collapse(...edgeOf(editor, true));
  } else if (mode === "replace") {
    getSelection()?.selectAllChildren(editor);
  }
  const hasSelection = getSelection()?.isCollapsed === false;

  let isPrevented = false;
  const execute = (command: string, value?: string) => {
    isPrevented = !edit(command, value) || isPrevented;
  };
  if (text === "" && (mode === "replace" || hasSelection)) {
    execute("delete");
  }
  for (const [index, line] of text.split("\n").entries()) {
    if (index > 0) {
      execute("insertParagraph");
    }
    if (line !== "") {
      execute("insertText", line);
    }
  }

  if (isPrevented) {
    return "The page does the typing in that field itself, and may not have finished: read the element again to check its text.";
  }
  // Editors add spaces and line breaks of their own
  const visible = (content: string) =>
    content.replace(/[\s\u200b\ufeff]+/g, "");
  const after = visible(editor.innerText);
  const typed = visible(text);
  const isDone =
    mode === "insert"
      ? after.includes(typed) &&
        (hasSelection || after.length >= visible(before).length + typed.length)
      : after === visible(mode === "append" ? before + text : text);
  if (isDone) {
    return undefined;
  }
  return hasSecretValue(editor)
    ? "The field does not hold the text asked. Its content is hidden."
    : `The field does not hold the text asked. ${describeContent(editor.innerText)}`;
}

/**
 * Finds the start or the end of the text of an editor: in its first or last block, not outside
 * of it, where what is typed would be a new one
 */
export function edgeOf(
  editor: HTMLElement,
  isEnd: boolean
): [node: Node, offset: number] {
  const childOf = (node: Node) => (isEnd ? node.lastChild : node.firstChild);
  let edge: Node = editor;
  let child = childOf(edge);
  while (
    child &&
    (!isElement(child) ||
      ((child as HTMLElement).isContentEditable &&
        !["br", "img"].includes(tagOf(child))))
  ) {
    edge = child;
    child = childOf(edge);
  }
  if (!isEnd) {
    return [edge, 0];
  }
  // A line break at the end only gives its height to an empty line
  const isAfterBreak = child && isElement(child) && tagOf(child) === "br";
  const length =
    edge.nodeType === Node.TEXT_NODE
      ? (edge as Text).length
      : edge.childNodes.length;
  return [edge, isAfterBreak ? length - 1 : length];
}

/* Lists of choices */

export function selectOptions({
  ref,
  options: wanted,
  allowSecretFields,
}: ElementOptions & {
  options: string[];
  allowSecretFields: boolean;
}): ActionResult {
  const requested = getElement(ref);
  const element = controlOf(requested) ?? requested;
  checkUsable(element);
  if (tagOf(element) !== "select") {
    throw new Error(
      "That element is not a native list of choices: open it with click-page-element, read the page again, then click the choice"
    );
  }
  checkVisible(element);
  checkNotSecret(element, allowSecretFields);
  const select = element as HTMLSelectElement;
  if (!select.multiple && wanted.length !== 1) {
    throw new Error("That list takes exactly one option");
  }
  const chosen = new Set(wanted.map((name) => findOption(select, name)));

  return describeAction(requested, () => {
    focus(select);
    const isChosen = (option: HTMLOptionElement) => chosen.has(option);
    const isDone = () =>
      Array.from(select.options).every(
        (option) => option.selected === isChosen(option)
      );
    if (isDone()) {
      return hasSecretValue(select)
        ? undefined
        : "The selection was already that one, so nothing changed.";
    }
    if (
      ![...chosen].every(
        (option) =>
          option.form === select.form &&
          select.contains(option) &&
          !option.matches(":disabled")
      )
    ) {
      throw new Error(
        "The page changed that list when it got the focus. Read the page again."
      );
    }
    for (const option of select.options) {
      option.selected = isChosen(option);
    }
    send(select, new Event("input", { bubbles: true, composed: true }));
    send(select, new Event("change", { bubbles: true }));
    return isDone()
      ? undefined
      : "The page changed the selection afterwards: it is not the one asked.";
  });
}

function findOption(
  select: HTMLSelectElement,
  name: string
): HTMLOptionElement {
  const all = Array.from(select.options);
  const label = ({ label }: HTMLOptionElement) => collapseSpaces(label);
  const wanted = collapseSpaces(name);
  const matches = [
    (option: HTMLOptionElement) => label(option) === wanted,
    // As read-page-elements shows a long one
    (option: HTMLOptionElement) =>
      clip(label(option), MAX_OPTION_LENGTH) === wanted,
    (option: HTMLOptionElement) => option.value === name,
  ]
    .map((isMatch) => all.filter(isMatch))
    .find((found) => found.length > 0);
  const asked = quote(clip(name, MAX_OPTION_LENGTH));
  if (!matches) {
    throw new Error(
      `No option ${asked} in that list, so nothing was selected: ${optionsOf(select)[1]}`
    );
  }
  if (matches.length > 1) {
    const values = matches
      .slice(0, 10)
      .map(({ value }) => quote(clip(value, MAX_OPTION_LENGTH)));
    throw new Error(
      `Several options are named ${asked}, so nothing was selected. Give the value of one instead: ${values.join(", ")}`
    );
  }
  if (matches[0].matches(":disabled")) {
    throw new Error(`The option ${asked} is disabled, so nothing was selected`);
  }
  return matches[0];
}
