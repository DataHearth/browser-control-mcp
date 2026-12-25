/**
 * Makes the styles of :hover apply under the pointer of the page agent. Firefox only knows the
 * real one, so the elements get an attribute, and the rules of the page follow it too.
 *
 * Nothing changes in a page before the first move of the pointer.
 */
import { followAttribute } from "./hover-selectors";
import type { UnreadSheet, UnreadStyles } from "./page-agent-types";
import { controlOf } from "./page-target";
import { pathOf, shadowRootOf } from "./page-tree";

// Random, so that no page has it. Not the token of the references, which the page must not learn.
export const ATTRIBUTE = `data-h${crypto.getRandomValues(new Uint32Array(2)).join("")}`;

let pointed: WeakRef<Element> | undefined;
let marked: WeakRef<Element>[] = [];
// Those whose rules were looked at since the start of the current call
const knownRoots = new Set<Node>();
let unreadSheets: UnreadSheet[] = [];

export const pointedElement = (): Element | undefined => pointed?.deref();

/**
 * Forgets which rules were looked at: the page may have added some since the last call
 */
export function forgetRoots(): void {
  knownRoots.clear();
  unreadSheets = [];
}

/**
 * Gives the styles of :hover to an element and to what is around it, and takes them from the
 * others
 */
export function pointTo(element: Element): void {
  pointed = new WeakRef(element);
  // As in Firefox, a label also gives them to its field
  const wanted = new Set(
    outsideEditor(pathOf(element)).flatMap((node) => [
      node,
      controlOf(node) ?? node,
    ])
  );
  for (const node of wanted) {
    followIn(node.getRootNode());
    const shadowRoot = shadowRootOf(node);
    if (shadowRoot) {
      followIn(shadowRoot);
    }
  }
  for (const reference of marked) {
    const node = reference.deref();
    if (node && !wanted.has(node)) {
      node.removeAttribute(ATTRIBUTE);
    }
  }
  for (const node of wanted) {
    // The page may watch the attributes
    if (!node.hasAttribute(ATTRIBUTE)) {
      node.setAttribute(ATTRIBUTE, "");
    }
  }
  marked = Array.from(wanted, (node) => new WeakRef(node));
}

// The page would keep the attribute with the text that it saves
function outsideEditor(path: Element[]): Element[] {
  const isEditable = path.map(
    (node) => (node as HTMLElement).isContentEditable === true
  );
  return path.slice(Math.max(isEditable.lastIndexOf(true), 0));
}

export const withoutAttribute = (html: string): string =>
  html.replaceAll(` ${ATTRIBUTE}=""`, "");

/**
 * Gets the style sheets that Firefox keeps from scripts, for the background script to copy
 * their rules for :hover
 */
export const getUnreadStyles = (): UnreadStyles | undefined =>
  unreadSheets.length > 0
    ? { attribute: ATTRIBUTE, sheets: unreadSheets }
    : undefined;

/* The rules */

type Context = Pick<UnreadSheet, "conditions" | "isInShadowRoot">;

function followIn(node: Node): void {
  if (knownRoots.has(node)) {
    return;
  }
  knownRoots.add(node);
  const root = node as Document | ShadowRoot;
  const context = { conditions: [], isInShadowRoot: root !== document };
  for (const sheet of [...root.styleSheets, ...root.adoptedStyleSheets]) {
    followInSheet(sheet, context);
  }
}

function followInSheet(sheet: CSSStyleSheet, context: Context): void {
  const { mediaText } = sheet.media;
  const conditions = mediaText
    ? [...context.conditions, `@media ${mediaText}`]
    : context.conditions;
  let rules: CSSRuleList;
  try {
    rules = sheet.cssRules;
  } catch (error) {
    // Else, it is still loading
    const isForeign = (error as Error).name === "SecurityError";
    if (isForeign && sheet.href && !sheet.disabled) {
      unreadSheets.push({ ...context, conditions, url: sheet.href });
    }
    return;
  }
  followInRules(rules, { ...context, conditions });
}

function followInRules(rules: CSSRuleList, context: Context): void {
  for (const rule of rules) {
    const { selectorText, cssRules } = rule as Partial<CSSStyleRule>;
    if (selectorText?.includes(":hover") && !selectorText.includes(ATTRIBUTE)) {
      // Firefox leaves the rule as it is when it does not understand the new selector
      (rule as CSSStyleRule).selectorText = followAttribute(
        selectorText,
        ATTRIBUTE,
        document.compatMode === "BackCompat"
      );
    }
    if (cssRules) {
      followInRules(cssRules, context);
    } else if ("styleSheet" in rule) {
      followImport(rule as CSSImportRule, context);
    }
  }
}

function followImport(
  { styleSheet, supportsText, layerName }: CSSImportRule,
  context: Context
): void {
  if (styleSheet) {
    const conditions = [
      ...context.conditions,
      ...(supportsText ? [`@supports (${supportsText})`] : []),
      // Without a name, it is a layer all the same
      ...(layerName === null ? [] : [`@layer ${layerName}`]),
    ];
    followInSheet(styleSheet, { ...context, conditions });
  }
}
