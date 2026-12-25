/**
 * Selects the paragraph under the pointer, for the page agent: Firefox only does it for the third
 * press of a real mouse
 */
import { isTextControl } from "./page-fields";
import type { Spot } from "./page-mouse";
import { isElement, pathOf, tagOf } from "./page-tree";

type Boundary = [node: Node, offset: number];

/**
 * @returns Whether there was something to select
 */
export function selectParagraph({ x, y, hit }: Spot): boolean {
  const path = pathOf(hit);
  const userSelect = path.map(userSelectOf).find((own) => own !== "auto");
  if (userSelect === "none") {
    return false;
  }
  const shadowRoots = path
    .map((element) => element.getRootNode())
    .filter((root) => root instanceof ShadowRoot);
  const position = document.caretPositionFromPoint(x, y, { shadowRoots });
  if (isTextControl(hit)) {
    return selectInControl(hit, position?.offset ?? 0);
  }
  const selection = getSelection();
  if (userSelect === "all") {
    const whole = path.filter((node) => userSelectOf(node) === "all").at(-1)!;
    selection?.selectAllChildren(whole);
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
