/**
 * Presses keys for the page agent. Firefox does nothing for a key event made by a script, except
 * following a link for Enter: the other effects of the keyboard are done here, unless the page
 * prevented the event.
 */
import type {
  ActionResult,
  KeyPress,
  Modifier,
  TargetInfo,
} from "./page-agent-types";
import {
  checkDeletion,
  deleteText,
  findTextField,
  moveCaret,
  selectAll,
} from "./page-caret";
import { clickByKey } from "./page-click";
import { checkNotSecret, checkWritable, FORMATS } from "./page-fields";
import { moveFocus, radioGroupOf } from "./page-focus-order";
import { followNewTabs } from "./page-popups";
import { scrollByKey } from "./page-scroll";
import {
  checkActivation,
  checkUsable,
  checkVisible,
  controlOf,
  describeInvalidField,
  focus,
  getClickUrl,
  getElement,
  getEnterUrl,
  getImplicitSubmission,
  inputOf,
  isButton,
  isLeaving,
  nextTask,
  send,
  startAction,
  withFocusEvents,
} from "./page-target";
import {
  focusedElement,
  isLink,
  lineOf,
  pathOf,
  referenceOf,
  tagOf,
} from "./page-tree";

interface Key {
  // Its name for the tool, or its character
  name: string;
  // As in the events
  key: string;
  code: string;
  keyCode: number;
}

const NAMED_KEY_CODES: Record<string, number> = {
  Backspace: 8,
  Tab: 9,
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
  Insert: 45,
  Delete: 46,
  ...Object.fromEntries(
    Array.from({ length: 12 }, (_, index) => [`F${index + 1}`, 112 + index])
  ),
};

// The keys of a US keyboard whose character is not a letter: without and with Shift, then the
// codes that Firefox gives, some of which are its own
const SYMBOL_KEYS: [characters: string, code: string, keyCode: number][] = [
  ["`~", "Backquote", 192],
  ["1!", "Digit1", 49],
  ["2@", "Digit2", 50],
  ["3#", "Digit3", 51],
  ["4$", "Digit4", 52],
  ["5%", "Digit5", 53],
  ["6^", "Digit6", 54],
  ["7&", "Digit7", 55],
  ["8*", "Digit8", 56],
  ["9(", "Digit9", 57],
  ["0)", "Digit0", 48],
  ["-_", "Minus", 173],
  ["=+", "Equal", 61],
  ["[{", "BracketLeft", 219],
  ["]}", "BracketRight", 221],
  ["\\|", "Backslash", 220],
  [";:", "Semicolon", 59],
  ["'\"", "Quote", 222],
  [",<", "Comma", 188],
  [".>", "Period", 190],
  ["/?", "Slash", 191],
];

const MODIFIER_KEYS: Record<Modifier, Key> = {
  ctrl: modifierKey("Control", 17),
  shift: modifierKey("Shift", 16),
  alt: modifierKey("Alt", 18),
  meta: modifierKey("Meta", 91),
};

function modifierKey(key: string, keyCode: number): Key {
  return { name: key, key, code: `${key}Left`, keyCode };
}

const ARROWS = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];
const CARET_KEYS = [...ARROWS, "Home", "End"];
const SCROLL_KEYS = [...CARET_KEYS, "PageUp", "PageDown", "Space"];

// Where ctrl makes them scroll
const EDGE_KEYS: Record<string, string> = { ArrowUp: "Home", ArrowDown: "End" };

const isOnlyCtrl = (held: Set<Modifier>): boolean =>
  held.size === 1 && held.has("ctrl");

// A key with what is held with it
interface Chord extends Key {
  held: Set<Modifier>;
  // Ctrl, Alt or Meta, which make a shortcut of most keys
  isShortcut: boolean;
}

function chordOf({ key, modifiers }: KeyPress): Chord {
  const held = new Set(modifiers);
  const found = Object.hasOwn(NAMED_KEY_CODES, key)
    ? {
        name: key,
        key: key === "Space" ? " " : key,
        code: key,
        keyCode: NAMED_KEY_CODES[key],
      }
    : characterKey(key, held);
  return {
    ...found,
    held,
    isShortcut: held.has("ctrl") || held.has("alt") || held.has("meta"),
  };
}

// Adds Shift when the character needs it on a US keyboard. Shortcuts are often written with a
// capital that does not mean it, as in ctrl+A.
function characterKey(written: string, held: Set<Modifier>): Key {
  const isLetter = /^[a-z]$/i.test(written);
  const isPlainShortcut = held.size > 0 && !held.has("shift");
  const character =
    isLetter && isPlainShortcut ? written.toLowerCase() : written;
  const symbol = SYMBOL_KEYS.find(([both]) => both.includes(character));
  if (Array.from(character).length !== 1 || /[\p{C}\p{Z}]/u.test(character)) {
    throw new Error(
      "That is neither the name of a key nor a single visible character"
    );
  }
  if (
    isLetter
      ? character !== character.toLowerCase()
      : symbol?.[0][1] === character
  ) {
    held.add("shift");
  }
  const isShifted = held.has("shift");
  if (isLetter) {
    const upper = character.toUpperCase();
    return {
      name: character,
      key: isShifted ? upper : character,
      code: `Key${upper}`,
      keyCode: upper.charCodeAt(0),
    };
  }
  return symbol
    ? {
        name: character,
        key: symbol[0][isShifted ? 1 : 0],
        code: symbol[1],
        keyCode: symbol[2],
      }
    : { name: character, key: character, code: "", keyCode: 0 };
}

/* The target */

export function inspectKey({
  ref,
  press,
}: {
  ref?: string;
  press: KeyPress;
}): TargetInfo {
  const chord = chordOf(press);
  const element = findTarget(ref, chord);
  return {
    ref: referenceOf(element),
    element: lineOf(element),
    targetUrl: getKeyUrl(element, chord),
  };
}

function findTarget(ref: string | undefined, chord: Chord): Element {
  const requested = ref === undefined ? getFocused() : getElement(ref);
  if (!requested) {
    throw new Error("The page has nothing to get the key");
  }
  const element = controlOf(requested) ?? requested;
  // Tab does nothing to the element that it leaves
  if (ref !== undefined || !isTab(chord)) {
    checkUsable(
      element,
      element === getFocused() && !changesTarget(element, chord)
    );
  }
  if (ref !== undefined) {
    checkVisible(element);
  }
  return element;
}

// Nothing when the page has removed all its content
const getFocused = (): Element | null =>
  focusedElement() ?? document.body ?? document.documentElement;

const hasFocus = (): boolean =>
  ![null, document.body, document.documentElement].includes(
    focusedElement() as HTMLElement | null
  );

const isTab = ({ name, isShortcut }: Chord): boolean =>
  name === "Tab" && !isShortcut;

const isDeletion = ({ name, held }: Chord): boolean =>
  ((name === "Backspace" && !(held.has("ctrl") && held.has("shift"))) ||
    (name === "Delete" && !held.has("shift"))) &&
  !held.has("alt") &&
  !held.has("meta");

// Whether the key activates the element that gets it, or changes its value
const changesTarget = (element: Element, chord: Chord): boolean =>
  ["Enter", "Space"].includes(chord.name) ||
  isDeletion(chord) ||
  !!findNextRadio(element, chord) ||
  !!findChange(element, chord);

/* What the key loads */

function getKeyUrl(element: Element, chord: Chord): string | undefined {
  const path = pathOf(element);
  if (isEnter(element, chord)) {
    return getEnterUrl(path);
  }
  if (chord.name === "Space" && isActivatedBySpace(element)) {
    return getClickUrl(path);
  }
  const radio = findNextRadio(element, chord);
  return radio && getClickUrl(pathOf(radio));
}

// With another key, Enter opens a link in another tab or window, and many pages have a use of
// their own for ctrl+Enter: they are the only ones to get those
const isEnter = (element: Element, { name, held }: Chord): boolean =>
  name === "Enter" &&
  !held.has("ctrl") &&
  (held.size === 0 || !pathOf(element).some(isLink));

const isActivatedBySpace = (element: Element): boolean =>
  isButton(element) ||
  ["checkbox", "radio"].includes(inputOf(element)?.type ?? "");

/* The press */

export async function pressKey({
  ref,
  press,
  allowSecretFields,
  expectedTargetUrl,
}: {
  ref?: string;
  press: KeyPress;
  allowSecretFields: boolean;
  expectedTargetUrl?: string;
}): Promise<ActionResult> {
  const chord = chordOf(press);
  const keyboard = new Keyboard(chord, allowSecretFields, expectedTargetUrl);
  const first = findTarget(ref, chord);
  keyboard.check(first);
  let describe = startAction(first);
  if (ref !== undefined) {
    focus(first as HTMLElement);
  }

  const notes: string[] = [];
  followNewTabs();
  keyboard.holdModifiers();
  try {
    for (let count = 1; ; count++) {
      const pressed = count === 1 ? first : getFocused();
      const hadFocus = hasFocus();
      let isLast = count >= press.repeat;
      let effect: Effect | undefined;
      try {
        effect = pressed ? keyboard.press(pressed) : undefined;
      } catch (error) {
        if (count === 1) {
          throw error;
        }
        notes.push(
          `Stopped after ${count - 1} of ${press.repeat} times. ${(error as Error).message}`
        );
        break;
      }
      if (effect?.focused) {
        describe = startAction(effect.focused);
      }
      if (!isLast) {
        // Lists that move their focus put it off to the end of the event
        await nextTask();
        const reason =
          effect?.isFinal || isLeaving()
            ? ""
            : hadFocus && !hasFocus()
              ? " Nothing has the focus any more."
              : undefined;
        if (reason !== undefined) {
          notes.push(
            `Stopped after ${count} of ${press.repeat} times.${reason}`
          );
          isLast = true;
        }
      }
      if (isLast) {
        notes.unshift(...(effect?.note ? [effect.note] : []));
        break;
      }
    }
  } finally {
    keyboard.releaseModifiers();
  }
  return describe(notes.join(" ") || undefined);
}

interface Effect {
  note?: string;
  // What the key gave the focus to
  focused?: Element;
  // Whether the page goes to another one, or the focus leaves it
  isFinal?: boolean;
}

class Keyboard {
  private held = new Set<Modifier>();

  constructor(
    private chord: Chord,
    private allowSecretFields: boolean,
    private expectedUrl: string | undefined
  ) {}

  holdModifiers(): void {
    for (const modifier of this.chord.held) {
      this.held.add(modifier);
      this.sendToFocused("keydown", MODIFIER_KEYS[modifier]);
    }
  }

  releaseModifiers(): void {
    for (const modifier of [...this.chord.held].reverse()) {
      this.held.delete(modifier);
      this.sendToFocused("keyup", MODIFIER_KEYS[modifier]);
    }
  }

  /**
   * Checks what the key would do to an element, before the page gets it
   */
  check(element: Element): void {
    if (isTab(this.chord)) {
      return;
    }
    checkActivation(
      pathOf(element),
      getKeyUrl(element, this.chord),
      this.expectedUrl
    );
    const field = findTextField(element);
    if (field && isDeletion(this.chord)) {
      checkDeletion(field, this.allowSecretFields);
    } else if (findChange(element, this.chord)) {
      checkNotSecret(element, this.allowSecretFields);
      checkWritable(element);
    }
  }

  /**
   * Presses the key once. Each event goes to the element that has the focus then: the page may
   * move it in between.
   */
  press(pressed: Element): Effect {
    const { chord, expectedUrl } = this;
    this.check(pressed);
    const isAllowed = this.send(pressed, "keydown", chord);

    let effect: Effect = {};
    const target = getFocused();
    if (target && target !== pressed) {
      effect.note = `The page moved the focus to ${lineOf(target)} when the key went down, and the key did nothing there.`;
    } else if (target && isAllowed) {
      // The page may have changed the element since
      this.check(target);
      const isTaken = this.sendsKeypress(target)
        ? // Firefox follows a link by itself, during this event
          !this.send(target, "keypress", chord)
        : false;
      if (!isTaken) {
        effect = this.act(target);
      }
    }

    const released = getFocused();
    if (
      released &&
      this.send(released, "keyup", chord) &&
      chord.name === "Space" &&
      isAllowed &&
      released === pressed &&
      released.isConnected &&
      isActivatedBySpace(released)
    ) {
      effect.note = clickByKey(released, expectedUrl);
      effect.isFinal = expectedUrl !== undefined;
    }
    return effect;
  }

  private sendToFocused(type: string, key: Key): void {
    const focused = getFocused();
    if (focused) {
      this.send(focused, type, key);
    }
  }

  private send(element: Element, type: string, key: Key): boolean {
    const isKeypress = type === "keypress";
    // For a character, Firefox gives its own code there
    const keyCode =
      isKeypress && key.name !== "Enter"
        ? (key.key.codePointAt(0) as number)
        : key.keyCode;
    const init: KeyboardEventInit & { which: number } = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      key: key.key,
      code: key.code,
      location: key.code.endsWith("Left") && key.key !== "ArrowLeft" ? 1 : 0,
      keyCode,
      charCode: isKeypress ? keyCode : 0,
      which: keyCode,
      ctrlKey: this.held.has("ctrl"),
      shiftKey: this.held.has("shift"),
      altKey: this.held.has("alt"),
      metaKey: this.held.has("meta"),
    };
    return withFocusEvents(() => send(element, new KeyboardEvent(type, init)));
  }

  // Only for what writes a character
  private sendsKeypress(target: Element): boolean {
    const { name, isShortcut, held } = this.chord;
    if (name === "Enter") {
      const isPlain = held.size === 0;
      const isAllowed =
        held.size === 1 && (held.has("ctrl") || held.has("shift"));
      return isPlain || (isAllowed && !pathOf(target).some(isLink));
    }
    return (
      !isShortcut && (name === "Space" || !Object.hasOwn(NAMED_KEY_CODES, name))
    );
  }

  private act(target: Element): Effect {
    const { chord, expectedUrl } = this;
    const { name, held, isShortcut } = chord;
    const isExtending = held.has("shift");
    if (name === "Enter") {
      return isEnter(target, chord) ? doEnter(target, expectedUrl) : {};
    }
    if (isTab(chord)) {
      return doTab(isExtending);
    }
    if (name === "Escape" && held.size === 0) {
      return doEscape(target);
    }
    const radio = findNextRadio(target, chord);
    if (radio) {
      withFocusEvents(() => radio.focus());
      return { note: clickByKey(radio, expectedUrl), focused: radio };
    }
    const change = findChange(target, chord);
    if (change) {
      change();
      return {};
    }

    const field = findTextField(target);
    if (field) {
      if (isDeletion(chord)) {
        return {
          note: deleteText(field, name === "Delete", held.has("ctrl")),
        };
      }
      if (name === "a" && isShortcut && held.size === 1 && !held.has("alt")) {
        selectAll(field);
        return {};
      }
      if (CARET_KEYS.includes(name) && !held.has("alt") && !held.has("meta")) {
        const isWide = held.has("ctrl");
        return { note: moveCaret(field, { key: name, isExtending, isWide }) };
      }
      if (
        ["PageUp", "PageDown"].includes(name) &&
        held.size === 0 &&
        !inputOf(target)
      ) {
        return {
          note: `${scrollByKey(target, name, false)} The caret stays where it was.`,
        };
      }
      return isShortcut || (chord.key.length > 1 && name !== "Space")
        ? {}
        : {
            note: "Only the page's scripts got the key: nothing was written in the field. type-in-page-element does it.",
          };
    }

    if (Object.hasOwn(FORMATS, inputOf(target)?.type ?? "")) {
      return CARET_KEYS.includes(name)
        ? {
            note: "That field has parts of its own, which these keys do not reach: use type-in-page-element.",
          }
        : {};
    }
    const scrolls =
      name === "Space"
        ? !isActivatedBySpace(target) && !isShortcut
        : held.size === 0
          ? SCROLL_KEYS.includes(name)
          : isOnlyCtrl(held) && CARET_KEYS.includes(name);
    const key = isOnlyCtrl(held) ? (EDGE_KEYS[name] ?? name) : name;
    return scrolls && tagOf(target) !== "select"
      ? { note: scrollByKey(target, key, isExtending) }
      : {};
  }
}

/* The effects */

function doTab(isBackward: boolean): Effect {
  const focused = moveFocus(isBackward);
  return focused
    ? { focused }
    : {
        note: "Nothing more takes the focus in that direction: it left the page. The next Tab starts again from the other end.",
        isFinal: true,
      };
}

const isModal = (element: Element): element is HTMLDialogElement =>
  tagOf(element) === "dialog" && element.matches(":modal");

/**
 * Closes what Firefox shows above the page: a popover, else the dialog that blocks the rest. Its
 * own Escape closes several at once.
 */
function doEscape(focused: Element): Effect {
  // A dialog that opens closes the popovers, so those that are open are above it
  const popover = Array.from(
    document.querySelectorAll<HTMLElement>("[popover]")
  )
    .filter((node) => node.popover !== "manual")
    .filter((node) => node.matches(":popover-open"))
    .pop();
  const layer =
    popover ??
    pathOf(focused).find(isModal) ??
    Array.from(document.querySelectorAll("dialog")).filter(isModal).pop();
  if (!layer) {
    return {};
  }
  const line = lineOf(layer);
  withFocusEvents(() => {
    if (layer === popover) {
      popover.hidePopover();
    } else if (layer.getAttribute("closedby")?.toLowerCase() !== "none") {
      (layer as HTMLDialogElement & { requestClose(): void }).requestClose();
    }
  });
  const isOpen = layer.isConnected && layer.matches(":popover-open, :modal");
  return {
    note: isOpen ? `The page keeps this open: ${line}` : `It closed ${line}`,
  };
}

function doEnter(element: Element, expectedUrl: string | undefined): Effect {
  const isFinal = expectedUrl !== undefined;
  if (!element.isConnected || pathOf(element).some(isLink)) {
    return { isFinal };
  }
  if (isButton(element)) {
    return { note: clickByKey(element, expectedUrl), isFinal };
  }
  if (
    tagOf(element) === "textarea" ||
    (element as HTMLElement).isContentEditable
  ) {
    return {
      note: "Only the page's scripts got the key: no line break was added. type-in-page-element takes line breaks.",
    };
  }
  const submission = getImplicitSubmission(element);
  if (!submission) {
    return {};
  }
  const { form, button } = submission;
  if (button) {
    return { note: clickByKey(button, expectedUrl), isFinal };
  }
  checkActivation(pathOf(element), getEnterUrl(pathOf(element)), expectedUrl);
  const note = describeInvalidField(form, undefined);
  form.requestSubmit();
  return { note, isFinal };
}

/**
 * Finds the radio button that an arrow chooses
 */
function findNextRadio(
  element: Element,
  { name, held }: Chord
): HTMLInputElement | undefined {
  if (!ARROWS.includes(name) || held.size > 0) {
    return undefined;
  }
  const isBackward = name === "ArrowUp" || name === "ArrowLeft";
  const group = radioGroupOf(element).filter(
    (radio) => radio === element || !radio.matches(":disabled")
  );
  const index = group.indexOf(element as HTMLInputElement);
  const next = group.at((index + (isBackward ? -1 : 1)) % group.length);
  return next === element ? undefined : next;
}

/**
 * Finds what an arrow or the like does to the value of a list of choices, a number or a slider
 */
function findChange(
  element: Element,
  { name, held }: Chord
): (() => void) | undefined {
  if (tagOf(element) === "select") {
    const select = element as HTMLSelectElement;
    // In a list that shows several choices, shift and ctrl select more of them
    const isMenu = !select.multiple && select.size <= 1;
    return held.size === 0 || (isMenu && !held.has("alt") && !held.has("meta"))
      ? findChoice(select, name)
      : undefined;
  }
  if (held.size > 0) {
    return undefined;
  }
  const input = inputOf(element);
  if (input?.type === "number" && ["ArrowUp", "ArrowDown"].includes(name)) {
    return () => stepNumber(input, name === "ArrowUp");
  }
  return input?.type === "range" ? findSlide(input, name) : undefined;
}

const sendInput = (element: Element, event?: InputEventInit) => {
  const init = { bubbles: true, composed: true };
  send(
    element,
    event
      ? new InputEvent("input", { ...init, ...event, view: window })
      : new Event("input", init)
  );
  send(element, new Event("change", { bubbles: true }));
};

const CHOICES_PER_PAGE = 20;

function findChoice(
  select: HTMLSelectElement,
  name: string
): (() => void) | undefined {
  const distances: Record<string, number> = {
    ArrowUp: -1,
    ArrowDown: 1,
    ArrowLeft: -1,
    ArrowRight: 1,
    PageUp: -CHOICES_PER_PAGE,
    PageDown: CHOICES_PER_PAGE,
    Home: -Infinity,
    End: Infinity,
  };
  if (!Object.hasOwn(distances, name)) {
    return undefined;
  }
  return () => {
    const choices = Array.from(select.options).filter(
      (option) =>
        option.index === select.selectedIndex ||
        (!option.matches(":disabled") &&
          getComputedStyle(option).display !== "none")
    );
    const current = choices.findIndex(
      ({ index }) => index === select.selectedIndex
    );
    const next =
      choices[
        Math.min(Math.max(current + distances[name], 0), choices.length - 1)
      ];
    if (next && next.index !== select.selectedIndex) {
      select.selectedIndex = next.index;
      sendInput(select);
    }
  };
}

function stepNumber(input: HTMLInputElement, isUp: boolean): void {
  // The page learns the new value before the field has it
  const probe = document.createElement("input");
  probe.type = "number";
  const { min, max, step, defaultValue, value } = input;
  Object.assign(probe, { min, max, step, defaultValue, value });
  try {
    if (isUp) {
      probe.stepUp();
    } else {
      probe.stepDown();
    }
  } catch {
    // step="any", for which Firefox counts 1
    probe.value = String((input.valueAsNumber || 0) + (isUp ? 1 : -1));
  }
  if (probe.value === value) {
    return;
  }
  const init = { inputType: "insertReplacementText", data: probe.value };
  const event = { ...init, bubbles: true, composed: true, view: window };
  send(input, new InputEvent("beforeinput", event));
  input.value = probe.value;
  sendInput(input, init);
}

function findSlide(
  input: HTMLInputElement,
  name: string
): (() => void) | undefined {
  const min = Number(input.min || 0);
  const max = Math.max(Number(input.max || 100), min);
  const range = max - min;
  const step =
    input.step.toLowerCase() === "any"
      ? Math.min(1, range / 10)
      : Number(input.step) || 1;
  const page = Math.max(step, range / 10);
  const isReversed = getComputedStyle(input).direction === "rtl";
  const value = input.valueAsNumber;
  const values: Record<string, number> = {
    ArrowUp: value + step,
    ArrowDown: value - step,
    ArrowRight: value + (isReversed ? -step : step),
    ArrowLeft: value - (isReversed ? -step : step),
    PageUp: value + page,
    PageDown: value - page,
    Home: min,
    End: max,
  };
  if (!Object.hasOwn(values, name)) {
    return undefined;
  }
  return () => {
    const before = input.value;
    input.value = String(Math.min(Math.max(values[name], min), max));
    if (input.value !== before) {
      sendInput(input);
    }
  };
}
