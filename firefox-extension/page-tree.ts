/**
 * Describes the page as a text tree whose elements have references, for the page agent.
 *
 * Everything read from the page is untrusted: it only goes into the tree through quote().
 */
import type { ReadPageOptions } from "./page-agent-types";

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const MAX_VISITED_NODES = 100_000;
export const MAX_NAME_LENGTH = 150;
export const MAX_VALUE_LENGTH = 300;
const MAX_URL_LENGTH = 500;
const MAX_TEXT_LINE_LENGTH = 1000;
export const MAX_TITLE_LENGTH = 300;
const MAX_OPTIONS = 50;
export const MAX_OPTION_LENGTH = 80;
const MAX_INDENT_LEVEL = 40;
// For what is computed per element, so that the time stays proportional to the page's size
const MAX_NODES_PER_NAME = 300;
const MAX_NODES_PER_AREA_CHECK = 50;
const MAX_NODES_OF_AREA_CHECKS = 20_000;
const MAX_LABELLING_ELEMENTS = 10;

const INTERACTIVE_ROLES = new Set([
  "button",
  "checkbox",
  "combobox",
  "link",
  "listbox",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "radio",
  "searchbox",
  "slider",
  "spinbutton",
  "switch",
  "tab",
  "textbox",
  "treeitem",
  // Not ARIA roles: elements that have none, or none that says what they are
  "file",
  "summary",
]);

const WAYFINDING_ROLES = new Set([
  "alertdialog",
  "banner",
  "complementary",
  "contentinfo",
  "dialog",
  "form",
  "heading",
  "iframe",
  "main",
  "navigation",
  "region",
  "search",
]);

// These help to find one's way only when they have a name
const GROUPING_ROLES = new Set([
  "group",
  "menu",
  "menubar",
  "radiogroup",
  "tablist",
  "toolbar",
]);

const OTHER_ROLES = new Set([
  "alert",
  "article",
  "cell",
  "columnheader",
  "definition",
  "feed",
  "figure",
  "grid",
  "gridcell",
  "img",
  "list",
  "listitem",
  "log",
  "marquee",
  "math",
  "meter",
  "note",
  "progressbar",
  "row",
  "rowheader",
  "scrollbar",
  "separator",
  "status",
  "table",
  "tabpanel",
  "term",
  "timer",
  "tooltip",
  "tree",
  "treegrid",
]);

const ROLES_NAMED_BY_CONTENT = new Set([
  "button",
  "cell",
  "checkbox",
  "columnheader",
  "gridcell",
  "heading",
  "label",
  "link",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "radio",
  "rowheader",
  "summary",
  "switch",
  "tab",
  "tooltip",
  "treeitem",
]);

const CHECKABLE_ROLES = new Set([
  "checkbox",
  "menuitemcheckbox",
  "menuitemradio",
  "radio",
  "switch",
]);

const TEXT_FIELD_ROLES = new Set(["textbox", "searchbox"]);
const VALUE_ROLES = new Set([
  "combobox",
  "meter",
  "progressbar",
  "slider",
  "spinbutton",
]);

const ROLE_BY_TAG: Record<string, string> = {
  article: "article",
  aside: "complementary",
  audio: "audio",
  button: "button",
  canvas: "canvas",
  details: "group",
  dialog: "dialog",
  embed: "object",
  fieldset: "group",
  figure: "figure",
  form: "form",
  frame: "iframe",
  h1: "heading",
  h2: "heading",
  h3: "heading",
  h4: "heading",
  h5: "heading",
  h6: "heading",
  hr: "separator",
  iframe: "iframe",
  li: "listitem",
  main: "main",
  menu: "list",
  meter: "meter",
  nav: "navigation",
  object: "object",
  ol: "list",
  optgroup: "group",
  option: "option",
  output: "status",
  progress: "progressbar",
  search: "search",
  summary: "summary",
  table: "table",
  td: "cell",
  textarea: "textbox",
  tr: "row",
  ul: "list",
  video: "video",
};

const ROLE_BY_INPUT_TYPE: Record<string, string> = {
  button: "button",
  checkbox: "checkbox",
  file: "file",
  image: "button",
  number: "spinbutton",
  radio: "radio",
  range: "slider",
  reset: "button",
  search: "searchbox",
  submit: "button",
};

const BUTTON_INPUT_TYPES = new Set(["button", "image", "reset", "submit"]);
const LABELABLE_TAGS = new Set([
  "button",
  "input",
  "meter",
  "output",
  "progress",
  "select",
  "textarea",
]);

// What is inside is not page content, or is described by the element's own line
const OPAQUE_TAGS = new Set([
  "audio",
  "canvas",
  "embed",
  "frame",
  "iframe",
  "input",
  "meter",
  "object",
  "progress",
  "select",
  "textarea",
  "video",
]);

export const FRAME_TAGS = new Set(["embed", "frame", "iframe", "object"]);

// Inline, but not a part of the sentence around them
const SEPARATE_TAGS = new Set([...OPAQUE_TAGS, "br", "img", "svg"]);

// The text before, in and after such an element reads as one sentence. What a flex or grid
// container holds is a block for Firefox, spans included.
const isInline = (tag: string, { display }: CSSStyleDeclaration): boolean =>
  (display === "inline" || display === "contents") && !SEPARATE_TAGS.has(tag);

export const isElement = (node: Node): node is Element =>
  node.nodeType === Node.ELEMENT_NODE;

// Only for elements in the page: elsewhere, the root can be anything
const rootOf = (element: Element) =>
  element.getRootNode() as Document | ShadowRoot;

// The name of an HTML element, "svg" for the root of a drawing, else ""
export function tagOf(element: Element): string {
  const name = element.localName;
  switch (element.namespaceURI) {
    case "http://www.w3.org/1999/xhtml":
      return name;
    case SVG_NAMESPACE:
      return name === "svg" ? "svg" : "";
    default:
      return "";
  }
}

/**
 * Gets the shadow root of an element, closed or not: a click goes through what a closed one holds
 * all the same. Firefox only gives those to extensions.
 */
export const shadowRootOf = (element: Element): ShadowRoot | null =>
  // The copy that the "use" of a drawing shows is not a part of the page
  tagOf(element) === ""
    ? null
    : (
        element as unknown as Record<
          "openOrClosedShadowRoot",
          ShadowRoot | null
        >
      ).openOrClosedShadowRoot;

// assignedSlot hides the slots of closed shadow roots
function slotOf(element: Element): Element | null {
  const root = element.parentElement && shadowRootOf(element.parentElement);
  const isSlotOfElement = (slot: HTMLSlotElement) =>
    slot.assignedNodes().includes(element);
  return root?.mode === "closed"
    ? (Array.from(root.querySelectorAll("slot")).find(isSlotOfElement) ?? null)
    : element.assignedSlot;
}

export const collapseSpaces = (text: string): string =>
  text.replace(/\s+/g, " ").trim();

export const clip = (text: string, limit: number): string =>
  text.length > limit ? `${text.slice(0, limit)}…` : text;

// Page text cannot end the string or the line, nor hide characters or their order, nor contain
// what a reference looks like, even for a reader that does not parse the quotes. ZWNJ and ZWJ
// stay readable: some scripts and emojis need them. The result is still a JSON string.
export function quote(text: string): string {
  return JSON.stringify(text)
    .replace(/(?![\u200c\u200d])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (character) =>
      Array.from({ length: character.length }, (_, index) =>
        unicodeEscape(character.charCodeAt(index))
      ).join("")
    )
    .replace(/\[(?=\s*ref\s*=)/gi, unicodeEscape("[".charCodeAt(0)));
}

const unicodeEscape = (codeUnit: number): string =>
  `\\u${codeUnit.toString(16).padStart(4, "0")}`;

/* References */

const documentToken = crypto
  .getRandomValues(new Uint32Array(1))[0]
  .toString(36);
// Tells the background script where to find the element: see frameIdOf() in frames.ts
const ownFrameId = browser.runtime.getFrameId(window);
const frameSuffix = ownFrameId === 0 ? "" : `@${ownFrameId.toString(36)}`;
const numberByElement = new WeakMap<Element, number>();
const elementByNumber = new Map<number, WeakRef<Element>>();
const collectedElements = new FinalizationRegistry<number>((number) =>
  elementByNumber.delete(number)
);
let lastNumber = 0;

export function referenceOf(element: Element): string {
  let number = numberByElement.get(element);
  if (number === undefined) {
    number = ++lastNumber;
    numberByElement.set(element, number);
    elementByNumber.set(number, new WeakRef(element));
    collectedElements.register(element, number);
  }
  return `${documentToken}-${number}${frameSuffix}`;
}

export function resolveReference(ref: string): Element {
  const [, token, number, suffix] =
    /^([a-z0-9]+)-([1-9]\d*)(|@[a-z0-9]+)$/.exec(ref) ?? [];
  const element =
    token === documentToken && suffix === frameSuffix
      ? elementByNumber.get(Number(number))?.deref()
      : undefined;
  if (!element || !element.isConnected || element.ownerDocument !== document) {
    throw new Error(
      `Stale reference ${quote(clip(ref, 40))}: that element is no longer in the page, or belongs to another page. Read the page again.`
    );
  }
  return element;
}

/* Secret fields */

const formerPasswordFields = new WeakSet<Element>();
const watchedRoots = new WeakSet<Node>();
const typeChanges = new MutationObserver(rememberPasswordFields);

function rememberPasswordFields(records: MutationRecord[]): void {
  for (const { target, oldValue } of records) {
    if (oldValue?.toLowerCase() === "password") {
      formerPasswordFields.add(target as Element);
    }
  }
}

// "Show password" buttons change the field's type. A MutationObserver does not see into shadow
// roots: each is watched from the moment it is found.
export function watchPasswordFields(root: Document | ShadowRoot): void {
  const roots = [root];
  for (let next = roots.pop(); next; next = roots.pop()) {
    if (watchedRoots.has(next)) {
      continue;
    }
    watchedRoots.add(next);
    typeChanges.observe(next, {
      subtree: true,
      attributeFilter: ["type"],
      attributeOldValue: true,
    });
    for (const element of next.querySelectorAll("*")) {
      const shadowRoot = shadowRootOf(element);
      if (shadowRoot) {
        roots.push(shadowRoot);
      }
      isPasswordField(element);
    }
  }
}

function isPasswordField(element: Element): boolean {
  if (
    tagOf(element) === "input" &&
    (element as HTMLInputElement).type === "password"
  ) {
    formerPasswordFields.add(element);
  }
  return formerPasswordFields.has(element);
}

export function hasSecretValue(element: Element): boolean {
  // Changes made since the observer was last called
  rememberPasswordFields(typeChanges.takeRecords());
  if (isPasswordField(element)) {
    return true;
  }
  const isSecretToken = (token: string) =>
    /^(current-password|new-password|one-time-code|cc-.*)$/.test(token);
  const autocomplete = element.getAttribute("autocomplete") ?? "";
  return (
    autocomplete.toLowerCase().split(/\s+/).some(isSecretToken) ||
    // A text field that shows dots, like a password field
    !["", "none"].includes(
      getComputedStyle(element).getPropertyValue("-webkit-text-security")
    )
  );
}

/* What is rendered */

// "pass-through": not rendered itself, but what it contains can be. "clipped": the same, but
// only for what escapes its clipping, see Clipping.
type Rendering = "rendered" | "pass-through" | "clipped" | "skipped";

export function renderingOf(
  element: Element,
  style = getComputedStyle(element)
): Rendering {
  if (
    element.getAttribute("aria-hidden") === "true" ||
    style.display === "none"
  ) {
    return "skipped";
  }
  if (style.display === "contents") {
    return style.visibility === "visible" && containsRenderedArea(element)
      ? "rendered"
      : "pass-through";
  }
  // Skipped contents of content-visibility: hidden, or of an ancestor that has no box
  if (!element.checkVisibility()) {
    return "skipped";
  }
  if (style.visibility !== "visible") {
    return "pass-through";
  }

  const area = element.getBoundingClientRect();
  // The overflow of these two applies to the viewport, and they are empty when everything in
  // them is out of the flow.
  if (!isEmpty(area) || ["html", "body"].includes(tagOf(element))) {
    return "rendered";
  }
  if (clipsEverything(style, area)) {
    return "clipped";
  }
  return containsRenderedArea(element) ? "rendered" : "pass-through";
}

const isEmpty = ({ width, height }: DOMRect): boolean =>
  width === 0 || height === 0;

// Overflow does not apply to inline boxes
const clipsEverything = (
  style: CSSStyleDeclaration,
  { width, height }: DOMRect
): boolean =>
  style.display !== "inline" &&
  ((width === 0 && style.overflowX !== "visible") ||
    (height === 0 && style.overflowY !== "visible"));

// What an element without an area hides of its content. A positioned element still shows when
// what it is positioned against is outside: a wrapper around fixed panes often has no height.
interface Clipping {
  holdsAbsolute: boolean;
  holdsFixed: boolean;
}

// The clipping that applies to an element, given the one of its parent's content
const clippingOf = (
  { position }: CSSStyleDeclaration,
  clipping: Clipping | null
): Clipping | null =>
  (position === "fixed" && !clipping?.holdsFixed) ||
  (position === "absolute" && !clipping?.holdsAbsolute)
    ? null
    : clipping;

function clippingOfContent(
  style: CSSStyleDeclaration,
  clipsContent: boolean,
  clipping: Clipping | null
): Clipping | null {
  if (!clipping && !clipsContent) {
    return null;
  }
  const property = (name: string) => style.getPropertyValue(name);
  const holdsFixed =
    !!clipping?.holdsFixed ||
    [
      "transform",
      "translate",
      "rotate",
      "scale",
      "perspective",
      "filter",
      "backdrop-filter",
    ].some((name) => !["", "none"].includes(property(name))) ||
    /paint|layout|strict|content/.test(property("contain")) ||
    /transform|translate|rotate|scale|perspective|filter/.test(
      property("will-change")
    );
  return {
    holdsFixed,
    holdsAbsolute:
      holdsFixed ||
      !!clipping?.holdsAbsolute ||
      !["", "static"].includes(style.position),
  };
}

// Shared by the checks of one reading: empty elements nested in each other repeat them
let areaChecksLeft = 0;

// For an element without an area of its own, such as a link around a floating image
function containsRenderedArea(element: Element): boolean {
  let budget = Math.min(MAX_NODES_PER_AREA_CHECK, areaChecksLeft);
  const stack: { children: Iterator<Node>; clipping: Clipping | null }[] = [
    { children: flatChildren(element), clipping: null },
  ];
  while (stack.length > 0 && budget-- > 0) {
    areaChecksLeft--;
    const parent = stack[stack.length - 1];
    const { value: node, done } = parent.children.next();
    if (done) {
      stack.pop();
    } else if (isElement(node)) {
      const area = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      const clipping = clippingOf(style, parent.clipping);
      if (
        !clipping &&
        !isEmpty(area) &&
        renderingOf(node, style) === "rendered"
      ) {
        return true;
      }
      stack.push({
        children: flatChildren(node),
        clipping: clippingOfContent(
          style,
          clipsEverything(style, area),
          clipping
        ),
      });
    } else if (
      stack.length === 1 &&
      node.nodeType === Node.TEXT_NODE &&
      getComputedStyle(element).display === "contents" &&
      (node as Text).data.trim() !== ""
    ) {
      return true;
    }
  }
  return false;
}

// The children as rendered: those of the shadow root, and in place of a slot, what it shows
export function* flatChildren(element: Element): Generator<Node, undefined> {
  const tag = tagOf(element);
  if (tag === "details" && !element.hasAttribute("open")) {
    const summary = element.querySelector(":scope > summary");
    if (summary) {
      yield summary;
    }
    return;
  }
  if (tag === "slot") {
    const assigned = (element as HTMLSlotElement).assignedNodes();
    if (assigned.length > 0) {
      yield* assigned;
      return;
    }
  }
  const parent = shadowRootOf(element) ?? element;
  for (let child = parent.firstChild; child; child = child.nextSibling) {
    yield child;
  }
}

export const isEditingHost = (element: Element): boolean =>
  ["", "true", "plaintext-only"].includes(
    element.getAttribute("contenteditable")?.toLowerCase() ?? "false"
  );

/* Roles */

function roleOf(element: Element, tag: string): string | null {
  const implicit = implicitRoleOf(element, tag);
  for (const token of (element.getAttribute("role") ?? "")
    .slice(0, 200)
    .toLowerCase()
    .split(/\s+/)) {
    if (
      INTERACTIVE_ROLES.has(token) ||
      WAYFINDING_ROLES.has(token) ||
      GROUPING_ROLES.has(token) ||
      OTHER_ROLES.has(token)
    ) {
      return token;
    }
    if (token === "image") {
      return "img";
    }
    if (["none", "presentation", "generic"].includes(token)) {
      return implicit && INTERACTIVE_ROLES.has(implicit) ? implicit : null;
    }
  }
  return implicit;
}

function implicitRoleOf(element: Element, tag: string): string | null {
  if (tag === "input") {
    return ROLE_BY_INPUT_TYPE[(element as HTMLInputElement).type] ?? "textbox";
  }
  if (isEditingHost(element)) {
    return "textbox";
  }
  switch (tag) {
    case "a":
      return element.hasAttribute("href") ? "link" : null;
    case "":
      return isLink(element) ? "link" : null;
    case "footer":
    case "header":
      if (element.closest("article, aside, main, nav, section")) {
        return null;
      }
      return tag === "header" ? "banner" : "contentinfo";
    case "img":
      return element.getAttribute("alt") === "" ? null : "img";
    case "section":
      return element.hasAttribute("aria-label") ||
        element.hasAttribute("aria-labelledby")
        ? "region"
        : null;
    case "select": {
      const { multiple, size } = element as HTMLSelectElement;
      return multiple || size > 1 ? "listbox" : "combobox";
    }
    case "svg":
      return element.hasAttribute("aria-label") ||
        element.querySelector(":scope > title")
        ? "img"
        : null;
    case "th":
      return element.getAttribute("scope") === "row"
        ? "rowheader"
        : "columnheader";
    default:
      return Object.hasOwn(ROLE_BY_TAG, tag) ? ROLE_BY_TAG[tag] : null;
  }
}

/**
 * Tells whether an element is what the user means to act on, rather than a part or a container
 * of it
 */
export const isInteractive = (element: Element): boolean =>
  tagOf(element) === "label" ||
  INTERACTIVE_ROLES.has(roleOf(element, tagOf(element)) ?? "") ||
  element.hasAttribute("onclick") ||
  Number(element.getAttribute("tabindex") ?? -1) >= 0;

export const isFileField = (element: Element): boolean =>
  tagOf(element) === "input" && (element as HTMLInputElement).type === "file";

/* Names */

interface Name {
  text: string;
  source: "content" | "placeholder" | "other";
}

// The text of an element as a reader gets it: without the values of the fields in it
export function textOf(root: Element, limit: number): string {
  // A hidden element can still name another one
  const skipsHidden = renderingOf(root) !== "skipped";
  let text = "";
  let budget = MAX_NODES_PER_NAME;
  const stack = [
    { children: flatChildren(root), separator: "", title: "", start: 0 },
  ];
  const enter = (element: Element) => {
    const tag = tagOf(element);
    const style = getComputedStyle(element);
    if (
      skipsHidden &&
      (renderingOf(element, style) !== "rendered" ||
        style.contentVisibility === "hidden")
    ) {
      return;
    }
    const separator = isInline(tag, style) ? "" : " ";
    text += separator;
    const replacement =
      element.getAttribute("aria-label")?.trim() ||
      (["img", "svg"].includes(tag) && ownNameOf(element, tag));
    if (replacement) {
      text += collapseAround(replacement, limit) + separator;
    } else if (
      !OPAQUE_TAGS.has(tag) &&
      !["script", "style", "template"].includes(tag) &&
      !isField(element, tag)
    ) {
      stack.push({
        children: flatChildren(element),
        separator,
        title: element.getAttribute("title") ?? "",
        start: text.length,
      });
    }
  };

  while (stack.length > 0 && budget-- > 0 && text.length <= limit * 4) {
    const { children, separator, title, start } = stack[stack.length - 1];
    const { value: node, done } = children.next();
    if (done) {
      stack.pop();
      if (title && text.slice(start).trim() === "") {
        text += collapseAround(title, limit);
      }
      text += separator;
    } else if (node.nodeType === Node.TEXT_NODE) {
      text += collapseAround((node as Text).data, limit);
    } else if (isElement(node)) {
      enter(node);
    }
  }
  const collapsed = collapseSpaces(text);
  return stack.length > 0 && collapsed.length <= limit
    ? `${collapsed}…`
    : clip(collapsed, limit);
}

// Keeps the spaces at both ends: they separate the words of two nodes. What is cut must stay
// longer than the limit without them, for clip() to show the cut.
const collapseAround = (text: string, limit: number): string =>
  text.replace(/\s+/g, " ").slice(0, limit + 3);

// Its text is a value, which can be secret: never a part of a name
function isField(element: Element, tag: string): boolean {
  const role = roleOf(element, tag) ?? "";
  return (
    ["input", "select", "textarea"].includes(tag) ||
    isEditingHost(element) ||
    TEXT_FIELD_ROLES.has(role) ||
    VALUE_ROLES.has(role)
  );
}

class LabelIndex {
  // input.labels searches the whole page for each field
  private byRoot = new Map<Node, Map<string, Element[]>>();

  labelsOf(element: Element): Element[] {
    const root = rootOf(element);
    const id = element.getAttribute("id");
    const labels = (id && this.labelsIn(root).get(id)) || [];
    const parentLabel = element.closest("label");
    return parentLabel &&
      !parentLabel.hasAttribute("for") &&
      labelledControl(parentLabel) === element
      ? [...labels, parentLabel]
      : labels;
  }

  private labelsIn(root: Document | ShadowRoot): Map<string, Element[]> {
    let labels = this.byRoot.get(root);
    if (!labels) {
      labels = new Map();
      this.byRoot.set(root, labels);
      for (const label of root.querySelectorAll("label[for]")) {
        const id = label.getAttribute("for") ?? "";
        const others = labels.get(id);
        if (others) {
          others.push(label);
        } else {
          labels.set(id, [label]);
        }
      }
    }
    return labels;
  }
}

function labelledControl(label: Element): Element | null {
  const id = label.getAttribute("for");
  const control =
    id === null
      ? label.querySelector([...LABELABLE_TAGS].join())
      : rootOf(label).getElementById(id);
  return control && LABELABLE_TAGS.has(tagOf(control)) ? control : null;
}

function nameOf(
  element: Element,
  tag: string,
  isNamedByContent: boolean,
  labels: LabelIndex
): Name | null {
  const attribute = (name: string) =>
    collapseSpaces(
      (element.getAttribute(name) ?? "").slice(0, MAX_NAME_LENGTH * 4)
    );
  const joinTexts = (elements: (Element | null)[]) =>
    elements
      .slice(0, MAX_LABELLING_ELEMENTS)
      .map(
        (other) =>
          other &&
          (other.getAttribute("aria-label")?.trim().slice(0, 1000) ||
            nativeTextOf(other))
      )
      .filter(Boolean)
      .join(" ");

  const root = rootOf(element);
  const candidates: [Name["source"], () => string][] = [
    [
      "other",
      () =>
        joinTexts(
          attribute("aria-labelledby")
            .split(" ")
            .map((id) => (id ? root.getElementById(id) : null))
        ),
    ],
    ["other", () => attribute("aria-label")],
    [
      "other",
      () =>
        LABELABLE_TAGS.has(tag) ? joinTexts(labels.labelsOf(element)) : "",
    ],
    ["other", () => ownNameOf(element, tag)],
    [
      "content",
      () =>
        isNamedByContent && !OPAQUE_TAGS.has(tag) && !isField(element, tag)
          ? textOf(element, MAX_NAME_LENGTH)
          : "",
    ],
    ["other", () => attribute("title")],
    [
      "placeholder",
      () => attribute("placeholder") || attribute("aria-placeholder"),
    ],
  ];
  for (const [source, read] of candidates) {
    const text = clip(collapseSpaces(read()), MAX_NAME_LENGTH);
    if (text) {
      return { text, source };
    }
  }
  return null;
}

function nativeTextOf(element: Element): string {
  const tag = tagOf(element);
  if (tag === "input" || tag === "img") {
    return ownNameOf(element, tag);
  }
  return OPAQUE_TAGS.has(tag) || isField(element, tag)
    ? ""
    : textOf(element, MAX_NAME_LENGTH);
}

const NAMING_CHILD: Record<string, string> = {
  fieldset: "legend",
  figure: "figcaption",
  svg: "title",
  table: "caption",
};

function ownNameOf(element: Element, tag: string): string {
  if (tag === "img") {
    return element.getAttribute("alt") ?? "";
  }
  if (tag === "input") {
    const { type, value } = element as HTMLInputElement;
    if (!BUTTON_INPUT_TYPES.has(type) || hasSecretValue(element)) {
      return "";
    }
    if (type === "image") {
      return element.getAttribute("alt") ?? "";
    }
    return value || { submit: "Submit", reset: "Reset" }[type] || "";
  }
  if (Object.hasOwn(NAMING_CHILD, tag)) {
    const child = element.querySelector(`:scope > ${NAMING_CHILD[tag]}`);
    return child ? textOf(child, MAX_NAME_LENGTH) : "";
  }
  return "";
}

/* States and values */

function statesOf(element: Element, tag: string, role: string): string[] {
  const states: string[] = [];
  const aria = (name: string) =>
    element.getAttribute(`aria-${name}`)?.toLowerCase();

  if (role === "heading") {
    const level = Number(aria("level") ?? /^h([1-6])$/.exec(tag)?.[1]);
    states.push(`level=${Number.isInteger(level) && level > 0 ? level : 2}`);
  }
  if (CHECKABLE_ROLES.has(role)) {
    states.push(checkedState(element, tag, aria("checked")));
  }
  if (element.matches(":disabled") || aria("disabled") === "true") {
    states.push("disabled");
  }
  if (element.matches(":required") || aria("required") === "true") {
    states.push("required");
  }
  if (
    (["input", "textarea"].includes(tag) && element.hasAttribute("readonly")) ||
    aria("readonly") === "true"
  ) {
    states.push("readonly");
  }
  const isExpanded =
    tag === "summary"
      ? String(!!element.closest("details[open]"))
      : aria("expanded");
  if (isExpanded === "true" || isExpanded === "false") {
    states.push(isExpanded === "true" ? "expanded" : "collapsed");
  }
  if (aria("selected") === "true") {
    states.push("selected");
  }
  if (aria("pressed") === "true") {
    states.push("pressed");
  }
  if (!["false", "", undefined].includes(aria("current"))) {
    states.push("current");
  }
  if (!["false", "", undefined].includes(aria("invalid"))) {
    states.push("invalid");
  }
  return states;
}

function checkedState(
  element: Element,
  tag: string,
  ariaChecked: string | undefined
): string {
  const input =
    tag === "input" &&
    ["checkbox", "radio"].includes((element as HTMLInputElement).type)
      ? (element as HTMLInputElement)
      : null;
  const isMixed = input
    ? input.type === "checkbox" && input.indeterminate
    : ariaChecked === "mixed";
  if (isMixed) {
    return "mixed";
  }
  return (input ? input.checked : ariaChecked === "true")
    ? "checked"
    : "unchecked";
}

function valueOf(element: Element, tag: string, role: string): string[] {
  const attribute = (value: string) => [
    `value=${quote(clip(value, MAX_VALUE_LENGTH))}`,
  ];

  if (tag === "select") {
    return optionsOf(element as HTMLSelectElement);
  }
  if (tag === "input") {
    const input = element as HTMLInputElement;
    if (input.type === "file") {
      return [`files=${input.files?.length ?? 0}`];
    }
    if (["checkbox", "radio"].includes(input.type)) {
      return [];
    }
    if (hasSecretValue(input)) {
      return ["value hidden"];
    }
    return BUTTON_INPUT_TYPES.has(input.type) ? [] : attribute(input.value);
  }
  if (!isField(element, tag)) {
    return [];
  }
  if (hasSecretValue(element)) {
    return ["value hidden"];
  }
  if (tag === "textarea") {
    return attribute((element as HTMLTextAreaElement).value);
  }
  if (tag === "progress" || tag === "meter") {
    return attribute(element.getAttribute("value") ?? "");
  }
  const range =
    element.getAttribute("aria-valuetext") ??
    element.getAttribute("aria-valuenow");
  if (range !== null) {
    return attribute(range);
  }
  if (isEditingHost(element) || TEXT_FIELD_ROLES.has(role)) {
    return attribute(textOf(element, MAX_VALUE_LENGTH));
  }
  // Around a field or the list of choices, its text is not the current choice
  const choice =
    role === "combobox" &&
    !element.querySelector(
      "input, textarea, select, [role=textbox], [role=searchbox], [role=listbox], [role=tree], [role=grid], [role=dialog], [role=option]"
    )
      ? textOf(element, MAX_VALUE_LENGTH)
      : "";
  return choice ? attribute(choice) : [];
}

export function optionsOf(select: HTMLSelectElement): string[] {
  const { options, selectedOptions } = select;
  const labels = (list: HTMLCollectionOf<HTMLOptionElement>) =>
    Array.from({ length: Math.min(list.length, MAX_OPTIONS) }, (_, index) =>
      quote(clip(collapseSpaces(list[index].label), MAX_OPTION_LENGTH))
    );
  const selected = labels(selectedOptions);
  const rest = options.length - MAX_OPTIONS;
  return [
    hasSecretValue(select)
      ? "value hidden"
      : `value=${select.multiple ? `[${selected.join(", ")}]` : (selected[0] ?? '""')}`,
    `options=[${labels(options).join(", ")}${rest > 0 ? `, and ${rest} more` : ""}]`,
  ];
}

// Whatever Firefox follows: any element of a formula can be a link
export const isLink = (element: Element): boolean =>
  element.matches(":any-link");

/**
 * Gets the address that Firefox loads for a link: what is shown and what is checked must not
 * differ from it. An address that is not valid is returned as it is.
 */
export function linkUrlOf(element: Element): string | undefined {
  if (!isLink(element)) {
    return undefined;
  }
  if (tagOf(element) !== "") {
    return (element as HTMLAnchorElement).href;
  }
  const href =
    element.namespaceURI === SVG_NAMESPACE
      ? // The attribute can be of another name, and an animation can replace it
        (element as SVGAElement).href.animVal
      : (element.getAttribute("href") ?? "");
  return URL.parse(href, element.baseURI)?.href ?? href;
}

function linkTargetOf(element: Element, tag: string): string[] {
  const [name, url] = ["frame", "iframe"].includes(tag)
    ? ["src", (element as HTMLIFrameElement).src]
    : ["href", linkUrlOf(element)];
  return url ? [`${name}=${quote(clip(url, MAX_URL_LENGTH))}`] : [];
}

export function focusedElement(): Element | null {
  let focused = document.activeElement;
  while (focused) {
    const inner = shadowRootOf(focused)?.activeElement;
    if (!inner) {
      break;
    }
    focused = inner;
  }
  return focused;
}

/* The tree */

interface Search {
  matches(role: string | undefined, texts: string[]): boolean;
}

// Without case nor accents, which people leave out
const simplify = (text: string): string =>
  collapseSpaces(text.normalize("NFD").replace(/\p{M}/gu, "")).toLowerCase();

/**
 * Creates the search of a role, of a text or of both, if any was asked for
 */
export function createSearch({
  text,
  role: wantedRole,
}: Pick<ReadPageOptions, "text" | "role">): Search | undefined {
  if (text === undefined && wantedRole === undefined) {
    return undefined;
  }
  const wantedText = simplify(text ?? "");
  return {
    matches: (role, texts) =>
      (wantedRole === undefined || role === wantedRole.toLowerCase()) &&
      (wantedText === "" ||
        texts.some((text) => simplify(text).includes(wantedText))),
  };
}

// The line of an element that a search left out, until something in it matches
interface Heading {
  depth: number;
  content: string;
  isWritten: boolean;
  above: Heading | null;
}

interface Frame {
  children: Iterator<Node, undefined>;
  depth: number;
  heading: Heading | null;
  showsText: boolean;
  isTextWritten: boolean;
  // Ends the line of text being gathered
  isBlock: boolean;
  isInControl: boolean;
  isInert: boolean;
  hasPointer: boolean;
  clipping: Clipping | null;
}

export class TreeWriter {
  isTruncated = false;
  // Where the next part starts, when this one was cut by its length
  nextOffset?: number;
  elementCount = 0;
  // Those that a search goes on with
  readonly frames: Element[] = [];

  private lines: string[] = [];
  private length = 0;
  // In the whole tree, line breaks included
  private position = 0;
  private pendingText = "";
  private labels = new LabelIndex();
  private focused = focusedElement();

  constructor(
    private filter: ReadPageOptions["filter"],
    private maxLength: number,
    private offset: number,
    private search?: Search
  ) {}

  get tree(): string {
    return this.lines.join("\n");
  }

  write(root: Element, isRequested: boolean): void {
    const parent = root.parentNode;
    const stack: Frame[] = [
      {
        children: [root][Symbol.iterator]() as Iterator<Node, undefined>,
        depth: 0,
        heading: null,
        showsText: false,
        isTextWritten: false,
        isBlock: true,
        isInControl: false,
        isInert: !!root.closest("[inert]"),
        hasPointer:
          !!parent &&
          isElement(parent) &&
          getComputedStyle(parent).cursor === "pointer",
        clipping: null,
      },
    ];
    let visited = 0;
    while (stack.length > 0 && !this.isTruncated) {
      const frame = stack[stack.length - 1];
      const { value: node, done } = frame.children.next();
      if (done) {
        stack.pop();
        if (frame.isBlock) {
          this.flushText(frame);
        }
      } else if (++visited > MAX_VISITED_NODES) {
        this.isTruncated = true;
      } else if (isElement(node)) {
        const child = this.visit(node, frame, isRequested && node === root);
        if (child) {
          stack.push(child);
        }
      } else if (frame.showsText && node.nodeType === Node.TEXT_NODE) {
        this.pendingText += (node as Text).data;
      }
    }
  }

  // Writes the element's line, if it has one, and returns how to go on with its children
  private visit(
    element: Element,
    parent: Frame,
    isRequested: boolean
  ): Frame | null {
    const style = getComputedStyle(element);
    const ownRendering = renderingOf(element, style);
    if (ownRendering === "skipped" && !isRequested) {
      this.writeHiddenFileFields(element, parent);
      return null;
    }
    const clipping = clippingOf(style, parent.clipping);
    const rendering = clipping ? "clipped" : ownRendering;
    const tag = tagOf(element);
    const shadowRoot = shadowRootOf(element);
    if (shadowRoot) {
      watchPasswordFields(shadowRoot);
    }

    if (this.search && FRAME_TAGS.has(tag) && rendering === "rendered") {
      this.frames.push(element);
    }

    const hasPointer = style.cursor === "pointer";
    const isInert = parent.isInert || element.hasAttribute("inert");
    const isBlock = !isInline(tag, style);
    let role = roleOf(element, tag);
    const isControl =
      (role !== null && INTERACTIVE_ROLES.has(role)) ||
      (["audio", "video"].includes(tag) && element.hasAttribute("controls"));
    const isClickable =
      !isControl &&
      !parent.isInControl &&
      !["html", "body", "label"].includes(tag) &&
      (element.hasAttribute("onclick") ||
        (role === null &&
          Number(element.getAttribute("tabindex") ?? -1) >= 0) ||
        (hasPointer && !parent.hasPointer));
    // The label is what the user sees and clicks when the field itself is not rendered
    const control = tag === "label" ? labelledControl(element) : null;
    const hiddenControl =
      control && renderingOf(control) !== "rendered" ? control : null;
    if (hiddenControl) {
      role = "label";
    }

    let name: Name | null = null;
    // Pages hide these behind a button, which only opens Firefox's own dialog
    const isHiddenFileField = rendering !== "rendered" && isFileField(element);
    let isWritten = isRequested;
    if (rendering === "rendered" || isRequested || isHiddenFileField) {
      const isCandidate =
        isRequested ||
        isControl ||
        isClickable ||
        hiddenControl !== null ||
        (role !== null &&
          (this.filter === "all" ||
            WAYFINDING_ROLES.has(role) ||
            GROUPING_ROLES.has(role)));
      if (isCandidate) {
        name = nameOf(
          element,
          tag,
          isClickable || ROLES_NAMED_BY_CONTENT.has(role ?? ""),
          this.labels
        );
        if (!name && hiddenControl) {
          name = nameOf(
            hiddenControl,
            tagOf(hiddenControl),
            false,
            this.labels
          );
        }
        isWritten =
          this.filter === "all" ||
          isRequested ||
          name !== null ||
          !GROUPING_ROLES.has(role ?? "") ||
          isClickable;
      }
    }

    if (isBlock || isWritten) {
      this.flushText(parent);
    }
    const values = isWritten ? valueOf(element, tag, role ?? "") : [];
    let { heading } = parent;
    if (isWritten) {
      const placeholder = element.getAttribute("placeholder")?.trim();
      heading = {
        depth: parent.depth,
        isWritten: false,
        above: parent.heading,
        content: [
          role ?? "generic",
          ...(name ? [quote(name.text)] : []),
          `[ref=${referenceOf(element)}]`,
          ...(isClickable ? ["clickable"] : []),
          ...(element === this.focused ? ["focused"] : []),
          ...(isInert ? ["inert"] : []),
          ...(isHiddenFileField ? ["not rendered"] : []),
          ...statesOf(element, tag, role ?? ""),
          ...(hiddenControl ? describeHiddenControl(hiddenControl) : []),
          ...(tag === "input" && role === "textbox"
            ? inputTypeOf(element as HTMLInputElement)
            : []),
          ...(placeholder && name?.source !== "placeholder"
            ? [`placeholder=${quote(clip(placeholder, MAX_NAME_LENGTH))}`]
            : []),
          ...values,
          ...linkTargetOf(element, tag),
        ].join(" "),
      };
      const isMatch =
        this.search?.matches(role ?? "generic", [
          name?.text ?? "",
          placeholder ?? "",
          // Without what the tree adds to them
          ...values
            .filter((value) => value !== "value hidden")
            .map((value) => value.replace(/^\w+=/, "")),
        ]) ?? true;
      if (isMatch && !this.writeHeading(heading, true)) {
        return null;
      }
    }

    if (
      OPAQUE_TAGS.has(tag) ||
      style.contentVisibility === "hidden" ||
      (isField(element, tag) && hasSecretValue(element))
    ) {
      return null;
    }
    const isTextWritten =
      parent.isTextWritten ||
      (isWritten &&
        ((name?.source === "content" && !name.text.endsWith("…")) ||
          ((TEXT_FIELD_ROLES.has(role ?? "") ||
            (role === "combobox" && values.length > 0)) &&
            !values.some((value) => value.endsWith('…"')))));
    return {
      children: flatChildren(element),
      depth: parent.depth + (isWritten ? 1 : 0),
      heading,
      showsText:
        this.filter === "all" && rendering === "rendered" && !isTextWritten,
      isTextWritten,
      isBlock: isBlock || isWritten,
      isInControl: parent.isInControl || isControl,
      isInert,
      hasPointer,
      clipping: clippingOfContent(style, ownRendering === "clipped", clipping),
    };
  }

  private writeHiddenFileFields(root: Element, parent: Frame): void {
    for (const field of [root, ...root.querySelectorAll("input")]) {
      if (isFileField(field) && !this.isTruncated) {
        this.visit(field, parent, true);
      }
    }
  }

  private flushText({ depth, heading }: Frame): void {
    const text = collapseSpaces(this.pendingText);
    this.pendingText = "";
    if (
      text === "" ||
      !(this.search?.matches(undefined, [text]) ?? true) ||
      !this.writeHeading(heading)
    ) {
      return;
    }
    for (let start = 0; start < text.length; start += MAX_TEXT_LINE_LENGTH) {
      const part = text.slice(start, start + MAX_TEXT_LINE_LENGTH);
      const matchCount = this.search && start === 0 ? 1 : 0;
      if (!this.writeLine(depth, `text ${quote(part)}`, matchCount)) {
        return;
      }
    }
  }

  // Writes a line that may have waited for a match, after those of what is around it
  private writeHeading(heading: Heading | null, isMatch = false): boolean {
    if (!heading || heading.isWritten) {
      return true;
    }
    heading.isWritten = true;
    return (
      this.writeHeading(heading.above) &&
      this.writeLine(heading.depth, heading.content, isMatch ? 1 : 0)
    );
  }

  private writeLine(depth: number, content: string, elementCount = 0): boolean {
    if (this.isTruncated) {
      return false;
    }
    const line = "  ".repeat(Math.min(depth, MAX_INDENT_LEVEL)) + content;
    const start = this.position;
    this.position += line.length + 1;
    if (start < this.offset) {
      return true;
    }
    const length = this.length + line.length + (this.lines.length > 0 ? 1 : 0);
    // The first line is always written: reading on from nextOffset must get further
    if (length > this.maxLength && this.lines.length > 0) {
      this.isTruncated = true;
      this.nextOffset = start;
      return false;
    }
    this.lines.push(line);
    this.length = length;
    this.elementCount += elementCount;
    return true;
  }
}

function describeHiddenControl(control: Element): string[] {
  const tag = tagOf(control);
  const role = roleOf(control, tag) ?? tag;
  return [`controls=${role}`, ...statesOf(control, tag, role)];
}

const inputTypeOf = ({ type }: HTMLInputElement): string[] =>
  type === "text" ? [] : [`type=${type}`];

// What an event on an element goes through, from that element to the root of the page
export function pathOf(element: Element): Element[] {
  const path: Element[] = [];
  let node: Node | null = element;
  while (node) {
    if (isElement(node)) {
      path.push(node);
      node = slotOf(node) ?? node.parentNode;
    } else {
      node = node instanceof ShadowRoot ? node.host : null;
    }
  }
  return path;
}

export const isHiddenByAncestor = (element: Element): boolean =>
  pathOf(element).some(
    (node) =>
      node.getAttribute("aria-hidden") === "true" ||
      getComputedStyle(node).display === "none"
  );

export function checkShown(element: Element): void {
  if (
    isHiddenByAncestor(element) ||
    ["clipped", "skipped"].includes(renderingOf(element))
  ) {
    throw new Error("That element is no longer visible. Read the page again.");
  }
}

/**
 * Starts the count of what the checks of one call to the agent may cost
 */
export function startReading(): void {
  areaChecksLeft = MAX_NODES_OF_AREA_CHECKS;
}

/**
 * Writes the line that an element of the page has in the tree, even when it is hidden
 */
export function lineOf(element: Element): string {
  // The first line is always written, whatever the limit
  const writer = new TreeWriter("interactive", 1, 0);
  writer.write(element, true);
  return writer.tree;
}
