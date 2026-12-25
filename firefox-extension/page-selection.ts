/**
 * Places the caret and selects what is under the pointer, for the page agent: Firefox only does it
 * for the presses of a real mouse
 */
import { edgeOf, isTextControl } from "./page-fields";
import type { Spot } from "./page-mouse";
import { isElement, isLink, pathOf, tagOf } from "./page-tree";

type Boundary = [node: Node, offset: number];

const findUserSelect = (path: Element[]): string | undefined =>
  path.map(userSelectOf).find((own) => own !== "auto");

function positionAt({ x, y }: Spot, path: Element[]): CaretPosition | null {
  const shadowRoots = path
    .map((element) => element.getRootNode())
    .filter((root) => root instanceof ShadowRoot);
  return document.caretPositionFromPoint(x, y, { shadowRoots });
}

/**
 * Puts the caret there, as the first press does
 * @param isExtending Whether to select up to there instead, as with shift
 */
export function placeCaret(spot: Spot, isExtending: boolean): void {
  const path = pathOf(spot.hit);
  const position = positionAt(spot, path);
  if (
    !position ||
    path.some(keepsSelection) ||
    findUserSelect(path) === "none"
  ) {
    return;
  }
  const { offset, offsetNode } = position;
  if (isTextControl(spot.hit)) {
    // Not in a field whose type has no selection
    if (spot.hit.selectionStart !== null) {
      placeInControl(spot.hit, offset, isExtending);
    }
    return;
  }
  const selection = getSelection();
  if (!isExtending && selectWhole(path)) {
    return;
  }
  const anchor = isExtending ? selection?.anchorNode : null;
  const editor = path
    .filter((node) => (node as HTMLElement).isContentEditable)
    .at(-1);
  if (!anchor) {
    selection?.collapse(offsetNode, offset);
  } else if (editor && !editor.contains(anchor)) {
    // Firefox selects nothing across the edge of an editor
    selection?.collapse(...edgeOf(editor as HTMLElement, false));
  } else {
    selection?.extend(offsetNode, offset);
  }
}

// Some pages only let a text be selected as a whole
function selectWhole(path: Element[]): boolean {
  if (findUserSelect(path) !== "all") {
    return false;
  }
  const whole = path.filter((node) => userSelectOf(node) === "all").at(-1)!;
  getSelection()?.selectAllChildren(whole);
  return true;
}

function placeInControl(
  control: HTMLInputElement | HTMLTextAreaElement,
  offset: number,
  isExtending: boolean
): void {
  const { selectionStart, selectionEnd, selectionDirection } = control;
  const isBackward = selectionDirection === "backward";
  const anchor = isExtending
    ? ((isBackward ? selectionEnd : selectionStart) ?? offset)
    : offset;
  control.setSelectionRange(
    Math.min(anchor, offset),
    Math.max(anchor, offset),
    offset < anchor ? "backward" : "forward"
  );
}

// A button of a toolbar acts on what is selected, and a link can be dragged
const keepsSelection = (element: Element): boolean =>
  isLink(element) ||
  ["button", "select"].includes(tagOf(element)) ||
  (tagOf(element) === "input" && !isTextControl(element));

/**
 * Selects the word there, as the second press does
 */
export function selectWord(spot: Spot): void {
  const path = pathOf(spot.hit);
  const position = positionAt(spot, path);
  if (
    !position ||
    path.some(keepsSelection) ||
    findUserSelect(path) === "none"
  ) {
    return;
  }
  const { offset, offsetNode } = position;
  if (isTextControl(spot.hit)) {
    if (spot.hit.selectionStart !== null) {
      spot.hit.setSelectionRange(...findWord(spot.hit.value, offset));
    }
  } else if (!selectWhole(path) && offsetNode.nodeType === Node.TEXT_NODE) {
    const [start, end] = findWord((offsetNode as Text).data, offset);
    getSelection()?.setBaseAndExtent(offsetNode, start, offsetNode, end);
  }
}

// As Firefox does: the marks between the letters are words of their own
const WORDS = /[\p{L}\p{M}\p{N}_]+|\s+|[^\p{L}\p{M}\p{N}_\s]+/gu;

function findWord(text: string, offset: number): [start: number, end: number] {
  const isSpace = (index: number) => /\s/.test(text.charAt(index));
  const isAfterWord =
    offset > 0 &&
    !isSpace(offset - 1) &&
    (offset >= text.length || isSpace(offset));
  const at = isAfterWord ? offset - 1 : offset;
  for (const { 0: word, index } of text.matchAll(WORDS)) {
    if (at < index + word.length) {
      return [index, index + word.length];
    }
  }
  return [offset, offset];
}

/**
 * Selects the paragraph there, as the third press does
 * @returns Whether there was something to select
 */
export function selectParagraph(spot: Spot): boolean {
  const { hit } = spot;
  const path = pathOf(hit);
  if (findUserSelect(path) === "none") {
    return false;
  }
  const position = positionAt(spot, path);
  if (isTextControl(hit)) {
    return selectInControl(hit, position?.offset ?? 0);
  }
  const selection = getSelection();
  if (selectWhole(path)) {
    return selection?.isCollapsed === false;
  }
  const node = position?.offsetNode;
  if (node?.nodeType !== Node.TEXT_NODE) {
    return false;
  }
  const { offset } = position!;
  selection?.setBaseAndExtent(
    ...findEdge(node as Text, offset, false),
    ...findEdge(node as Text, offset, true)
  );
  return selection?.isCollapsed === false;
}

function selectInControl(
  control: HTMLInputElement | HTMLTextAreaElement,
  offset: number
): boolean {
  const { value } = control;
  if (tagOf(control) === "textarea") {
    const start = lineStart(value, offset);
    const end = lineEnd(value, offset);
    control.setSelectionRange(start, end);
    return end > start;
  }
  control.select();
  return value !== "";
}

const lineStart = (text: string, offset: number): number =>
  offset === 0 ? 0 : text.lastIndexOf("\n", offset - 1) + 1;

function lineEnd(text: string, offset: number): number {
  const end = text.indexOf("\n", offset);
  return end < 0 ? text.length : end;
}

const userSelectOf = (element: Element): string =>
  getComputedStyle(element).userSelect;

/**
 * Finds where the paragraph around a position starts or ends: at a block, at a line break, or at a
 * new line that the style keeps
 */
function findEdge(from: Text, offset: number, isEnd: boolean): Boundary {
  const block = blockOf(from);
  const walker = document.createTreeWalker(
    block,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    (node) =>
      isElement(node) && getComputedStyle(node).display === "none"
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT
  );
  walker.currentNode = from;
  let edge: Boundary = [from, offset];
  let node: Node | null = from;
  while (node) {
    if (isElement(node)) {
      if (tagOf(node) === "br" || (node !== block && !isInline(node))) {
        break;
      }
    } else {
      const text = node as Text;
      if (blockOf(text) !== block) {
        break;
      }
      const { data } = text;
      const start = text === from ? offset : isEnd ? 0 : data.length;
      const limit = isEnd ? data.length : 0;
      const found = keepsNewLines(text)
        ? isEnd
          ? lineEnd(data, start)
          : lineStart(data, start)
        : limit;
      edge = [text, found];
      if (found !== limit) {
        break;
      }
    }
    node = isEnd ? walker.nextNode() : walker.previousNode();
  }
  return edge;
}

// Those that are blocks inside, such as inline-block, are a part of the paragraph around them
const isInline = (element: Element): boolean =>
  /^(inline|contents|ruby)/.test(getComputedStyle(element).display);

function blockOf(node: Node): Node {
  let container = node.parentNode as Node;
  while (isElement(container) && isInline(container) && container.parentNode) {
    container = container.parentNode;
  }
  return container;
}

function keepsNewLines({ parentElement }: Text): boolean {
  return (
    parentElement !== null &&
    /^(pre|break-spaces)/.test(getComputedStyle(parentElement).whiteSpace)
  );
}
