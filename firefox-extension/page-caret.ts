/**
 * Moves the caret and deletes text as the keyboard does, for the page agent
 */
import {
  checkTypable,
  checkWritable,
  edit,
  editingHostOf,
  edgeOf,
  isTextControl,
  type TextControl,
} from "./page-fields";
import { hasSecretValue } from "./page-tree";

// What an arrow, Home or End does to the selection
export interface CaretMove {
  key: string;
  isExtending: boolean;
  isWide: boolean;
}

interface TextField {
  element: HTMLElement;
  // None in an editor of the page
  control: TextControl | null;
}

/**
 * Finds the field, or the editor of the page, in which the keyboard would act on a text
 */
export function findTextField(element: Element): TextField | undefined {
  if (isTextControl(element)) {
    return { element, control: element };
  }
  const editor = editingHostOf(element);
  return editor ? { element: editor, control: null } : undefined;
}

export function checkDeletion(
  { element, control }: TextField,
  allowSecretFields: boolean
): void {
  checkTypable(element, control, control ? null : element, allowSecretFields);
  checkWritable(element);
}

/**
 * Deletes the selection or, without one, a character or a word next to the caret
 */
export function deleteText(
  field: TextField,
  isForward: boolean,
  isWord: boolean
): string | undefined {
  const { control } = field;
  const before = contentOf(field);
  if (isWord && control?.selectionStart === null) {
    return NO_CARET_NOTE;
  }
  // As in Firefox, a selection goes alone, and the page is not told of a word
  const findsWord =
    isWord &&
    (control
      ? control.selectionStart === control.selectionEnd
      : !!getSelection()?.isCollapsed);
  let caret: number | undefined;
  if (findsWord && control) {
    caret = control.selectionStart as number;
    const other = findWord(control.value, caret, isForward);
    control.setSelectionRange(Math.min(caret, other), Math.max(caret, other));
  } else if (findsWord) {
    getSelection()?.modify(
      "extend",
      isForward ? "forward" : "backward",
      "word"
    );
  }
  const isAllowed = edit(
    isForward ? "forwardDelete" : "delete",
    undefined,
    findsWord ? `deleteWord${isForward ? "Forward" : "Backward"}` : undefined
  );
  if (contentOf(field) !== before) {
    return undefined;
  }
  if (caret !== undefined) {
    control?.setSelectionRange(caret, caret);
  }
  return isAllowed
    ? `Nothing was deleted: the caret is at the ${isForward ? "end" : "start"} of the text.`
    : "The page does the deletion in that field itself, or prevents it, and may not have finished: read the element again to check its text.";
}

const contentOf = ({ element, control }: TextField): string =>
  control ? control.value : element.innerHTML;

const NO_CARET_NOTE =
  "Firefox does not tell where the caret is in a field of that type. There, only Backspace, Delete, End and ctrl+A have an effect.";

export function selectAll({ element, control }: TextField): void {
  if (control) {
    control.select();
  } else {
    getSelection()?.selectAllChildren(element);
  }
}

export function moveCaret(
  { element, control }: TextField,
  move: CaretMove
): string | undefined {
  return control ? moveInControl(control, move) : moveInEditor(element, move);
}

function moveInControl(
  control: TextControl,
  { key, isExtending, isWide }: CaretMove
): string | undefined {
  const { value, selectionStart: start, selectionEnd: end } = control;
  if (key !== "ArrowUp" && key !== "ArrowDown") {
    kept = undefined;
  }
  if (start === null || end === null) {
    if (key !== "End" || isExtending) {
      return NO_CARET_NOTE;
    }
    // This puts the caret after the text, without any event
    if (value !== "") {
      control.value = "";
      control.value = value;
    }
    return undefined;
  }
  const isBackward = control.selectionDirection === "backward";
  const [anchor, caret] = isBackward ? [end, start] : [start, end];
  const isRight = key === "ArrowRight";
  const line = value.slice(lineStart(value, caret), lineEnd(value, caret));
  const direction = directionOf(line);
  const isReversed =
    (direction ?? getComputedStyle(control).direction) === "rtl";
  // With shift, Firefox goes by the order of the text, whatever its direction
  const isForward = isExtending && !isWide ? isRight : isRight !== isReversed;

  const target = () => {
    switch (key) {
      case "ArrowLeft":
      case "ArrowRight":
        if (isWide) {
          return findWord(value, caret, isForward);
        }
        if (start !== end && !isExtending) {
          return isForward ? end : start;
        }
        return findCharacter(value, caret, isForward);
      case "ArrowUp":
        return findLine(value, caret, false);
      case "ArrowDown":
        return findLine(value, caret, true);
      case "Home":
        return isWide ? 0 : lineStart(value, caret);
      default:
        return isWide ? value.length : lineEnd(value, caret);
    }
  };
  const to = target();
  if (isExtending) {
    control.setSelectionRange(
      Math.min(anchor, to),
      Math.max(anchor, to),
      to < anchor ? "backward" : "forward"
    );
  } else {
    control.setSelectionRange(to, to);
  }
  if (hasSecretValue(control)) {
    return undefined;
  }
  const isUnsure = direction === undefined && RTL_LETTER.test(line);
  return (
    describeSelection(control, value.length) +
    (isUnsure && /^Arrow(Left|Right)$/.test(key)
      ? " That text goes in both directions: these keys follow its order, not what is next to the caret on the screen."
      : "")
  );
}

const describeSelection = (
  { selectionStart, selectionEnd }: TextControl,
  length: number
): string =>
  selectionStart === selectionEnd
    ? `The caret is after ${selectionStart} of the ${length} characters.`
    : `The selection goes from ${selectionStart} to ${selectionEnd}, of ${length} characters.`;

/* Positions in a text */

const RTL_LETTER =
  /(?=\p{L})[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;
// Digits go to the right in every script
const LTR_CHARACTER =
  /(?![\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff\u{10800}-\u{10fff}\u{1e800}-\u{1efff}])\p{L}|\p{Nd}/u;

// Undefined for a text that goes in both, or that has nothing to tell it
function directionOf(text: string): "ltr" | "rtl" | undefined {
  const isRtl = RTL_LETTER.test(text);
  return isRtl === LTR_CHARACTER.test(text) ? undefined : isRtl ? "rtl" : "ltr";
}

const characters = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function findCharacter(
  text: string,
  position: number,
  isForward: boolean
): number {
  const index = isForward ? position : position - 1;
  const segment = characters.segment(text).containing(index);
  if (!segment) {
    return position;
  }
  return isForward ? segment.index + segment.segment.length : segment.index;
}

const words = new Intl.Segmenter(undefined, { granularity: "word" });

// The symbols of a script, such as "^" and "`", are words of their own, as are emojis
const isPunctuationMark = (character: string): boolean =>
  /^[\p{P}\p{Sc}\p{Sm}\p{So}]/u.test(character) &&
  character[0] !== "_" &&
  (character.codePointAt(0) as number) < 0x1_00_00;

/**
 * Finds where ctrl and an arrow stop in Firefox on Linux: at the end of the next word, or at the
 * start of the previous one, with the punctuation after it. Punctuation after a space stops it
 * too, and goes with the word that follows.
 */
function findWord(text: string, position: number, isForward: boolean): number {
  const inCharacters = characters.segment(text);
  const inWords = words.segment(text);
  let edge = position;
  let hasStarted = false;
  let hasSeenWord = false;
  let previous = { isSpace: false, isMark: false };
  for (;;) {
    const next = inCharacters.containing(isForward ? edge : edge - 1);
    if (!next) {
      return edge;
    }
    const isSpace = /^\s/.test(next.segment);
    const isMark = isPunctuationMark(next.segment);
    const isStop =
      isMark !== previous.isMark
        ? previous.isSpace ||
          ((isForward ? previous.isMark : isMark) && hasSeenWord)
        : (isSpace || (!previous.isSpace && !isMark)) &&
          inWords.containing(edge)?.index === edge;
    if (hasStarted && isStop) {
      return edge;
    }
    hasStarted ||= !isSpace;
    hasSeenWord = !isSpace && (hasSeenWord || !isMark);
    previous = { isSpace, isMark };
    edge = isForward ? next.index + next.segment.length : next.index;
  }
}

const lineStart = (text: string, position: number): number =>
  position === 0 ? 0 : text.lastIndexOf("\n", position - 1) + 1;

function lineEnd(text: string, position: number): number {
  const end = text.indexOf("\n", position);
  return end < 0 ? text.length : end;
}

// The column that Up and Down go back to after a shorter line, as long as only they move the caret
let kept: { text: string; position: number; column: number } | undefined;

// Where the lines are broken by the width of the field is not known
function findLine(text: string, position: number, isDown: boolean): number {
  const start = lineStart(text, position);
  if (isDown ? lineEnd(text, position) === text.length : start === 0) {
    return isDown ? text.length : 0;
  }
  const next = isDown
    ? lineEnd(text, position) + 1
    : lineStart(text, start - 1);
  const column =
    kept?.text === text && kept.position === position
      ? kept.column
      : position - start;
  const to = Math.min(next + column, lineEnd(text, next));
  kept = { text, position: to, column };
  return to;
}

/* In an editor of the page */

function moveInEditor(
  editor: HTMLElement,
  { key, isExtending, isWide }: CaretMove
): undefined {
  const selection = getSelection();
  if (!selection) {
    return;
  }
  const isEdge = key === "Home" || key === "End";
  if (isEdge && isWide) {
    const [node, offset] = edgeOf(editor, key === "End");
    if (isExtending) {
      selection.extend(node, offset);
    } else {
      selection.collapse(node, offset);
    }
    return;
  }
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  const isVertical = key === "ArrowUp" || key === "ArrowDown";
  // As in moveInControl()
  const isLogical = isExtending && !isWide;
  const directions: Record<string, string> = {
    ArrowLeft: isLogical ? "backward" : "left",
    ArrowRight: isLogical ? "forward" : "right",
    ArrowUp: "backward",
    ArrowDown: "forward",
    Home: "backward",
    End: "forward",
  };
  selection.modify(
    isExtending ? "extend" : "move",
    directions[key],
    isEdge
      ? "lineboundary"
      : isVertical
        ? "line"
        : isWide
          ? "word"
          : "character"
  );
  // The keyboard does not leave the editor
  if (
    selection.focusNode &&
    !editor.contains(selection.focusNode) &&
    anchorNode &&
    focusNode &&
    editor.contains(focusNode)
  ) {
    selection.setBaseAndExtent(
      anchorNode,
      anchorOffset,
      focusNode,
      focusOffset
    );
  }
}
