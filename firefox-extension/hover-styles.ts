/**
 * Copies to a page the rules for :hover of its style sheets that come from other sites. Firefox
 * does not let the page agent read them, but an extension may load them again.
 */
import { executeScript, type PageFrame } from "./agent-calls";
import { splitForCopy } from "./hover-selectors";
import type { UnreadSheet, UnreadStyles } from "./page-agent-types";
import { checkUrlToLoad, getHostPattern } from "./url-policy";

const LOAD_TIMEOUT_MS = 5000;
const MAX_SHEETS = 20;
const MAX_SHEET_BYTES = 5 * 1024 * 1024;

interface Copy {
  code: string;
  // Whether nothing of the sheet is missing
  isWhole: boolean;
}

interface Copies {
  attribute: string;
  isWhole: Map<string, boolean>;
}

// What the page of each tab, and of each of its frames, already has. A document has its own
// attribute.
const copiesByTab = new Map<number, Map<number, Copies>>();

export function forgetHoverStyles(tabId: number): void {
  copiesByTab.delete(tabId);
}

/**
 * Adds the rules of the sheets that the user gave access to
 * @returns A Promise that resolves with the hosts of those that could not be read
 */
export async function copyHoverStyles(
  frame: PageFrame,
  { attribute, sheets }: UnreadStyles
): Promise<string[]> {
  const { tabId, frameId } = frame;
  const copiesByFrame = copiesByTab.get(tabId) ?? new Map<number, Copies>();
  copiesByTab.set(tabId, copiesByFrame);
  let known = copiesByFrame.get(frameId);
  if (known?.attribute !== attribute) {
    known = { attribute, isWhole: new Map() };
    copiesByFrame.set(frameId, known);
  }
  const { isWhole } = known;
  const copies = await Promise.all(
    sheets
      .slice(0, MAX_SHEETS)
      .map((sheet) => copySheet(sheet, attribute, isWhole))
  );
  // Together, so that the last sheet of the page still wins
  const code = copies.map(({ code }) => code).join("");
  if (code && (await isShowing(frame, attribute))) {
    const details = {
      code,
      cssOrigin: "author",
      runAt: "document_start",
      ...(frameId !== 0 && { frameId, matchAboutBlank: true }),
    } as const;
    await browser.tabs.insertCSS(tabId, details);
    // insertCSS takes a tab, not a document: another page may have come between the two
    if (!(await isShowing(frame, attribute))) {
      await browser.tabs.removeCSS(tabId, details);
    }
  }
  const hosts = sheets
    .filter((_, index) => !copies[index]?.isWhole)
    .map(({ url }) => new URL(url).host);
  return [...new Set(hosts)].filter((host) => host !== "");
}

// Whether a tab or a frame still shows the document that has this attribute
async function isShowing(
  frame: PageFrame,
  attribute: string
): Promise<boolean> {
  try {
    const [found] = await executeScript(frame, {
      code: `typeof browserControlPageAgent === "undefined" ? "" : browserControlPageAgent.hoverAttribute`,
      runAt: "document_start",
    });
    return found === attribute;
  } catch {
    return false;
  }
}

async function copySheet(
  { url, conditions, isInShadowRoot }: UnreadSheet,
  attribute: string,
  isWhole: Map<string, boolean>
): Promise<Copy> {
  const key = JSON.stringify([url, conditions]);
  const missing = { code: "", isWhole: false };
  // The styles of an extension do not enter shadow roots
  if (isInShadowRoot) {
    return missing;
  }
  try {
    // Each time, since the user may give access in the meantime
    await checkSheetUrl(url);
  } catch {
    return missing;
  }
  const isKnownWhole = isWhole.get(key);
  if (isKnownWhole !== undefined) {
    return { code: "", isWhole: isKnownWhole };
  }
  isWhole.set(key, false);
  try {
    const text = await loadText(url);
    // Constructed style sheets have no imports
    isWhole.set(key, !/@import\b/i.test(text));
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(text);
    const code = conditions.reduceRight(
      (inner, condition) => inner && `${condition} { ${inner} }`,
      copyRules(sheet.cssRules, attribute, false)
    );
    return { code, isWhole: isWhole.get(key) === true };
  } catch {
    return missing;
  }
}

async function checkSheetUrl(url: string): Promise<void> {
  await checkUrlToLoad(url);
  const origins = [getHostPattern(url)];
  if (!(await browser.permissions.contains({ origins }))) {
    throw new Error("The user has not granted access to that site");
  }
}

async function loadText(url: string): Promise<string> {
  const response = await fetch(url, {
    credentials: "omit",
    // fetch() does not tell where a redirect leads before it goes there, so none can be checked
    redirect: "error",
    signal: AbortSignal.timeout(LOAD_TIMEOUT_MS),
  });
  if (!response.ok || !response.body) {
    throw new Error(`No style sheet: status ${response.status}`);
  }
  // As in Firefox, which applies nothing else from another site
  if (!/^text\/css\b/i.test(response.headers.get("content-type") ?? "")) {
    throw new Error("That is not a style sheet");
  }
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_SHEET_BYTES) {
      throw new Error("That style sheet is too large");
    }
    text += decoder.decode(chunk, { stream: true });
  }
  return text;
}

/**
 * Copies the rules that only apply under the pointer: the others would come back after those of
 * the page that replace them
 * @param isUnderPointer Whether a rule around these already waits for the pointer
 */
function copyRules(
  rules: CSSRuleList,
  attribute: string,
  isUnderPointer: boolean
): string {
  return Array.from(rules, (rule) =>
    copyRule(rule, attribute, isUnderPointer)
  ).join("");
}

function copyRule(
  rule: CSSRule,
  attribute: string,
  isUnderPointer: boolean
): string {
  const { selectorText, style, cssRules } = rule as Partial<CSSStyleRule>;
  const copyInner = (isUnder: boolean) =>
    cssRules ? copyRules(cssRules, attribute, isUnder) : "";
  if (selectorText !== undefined && style) {
    const selectors = splitForCopy(selectorText, attribute)
      .filter(({ needsHover }) => needsHover || isUnderPointer)
      .map(({ selector }) => selector);
    const copy =
      selectors.length > 0
        ? `${selectors.join(", ")} { ${copyDeclarations(style)} ${copyInner(true)} }`
        : "";
    const others = isUnderPointer ? "" : copyInner(false);
    return copy + (others && `${selectorText} { ${others} }`);
  }
  if (cssRules) {
    // @media and the like
    const [condition] = rule.cssText.split("{", 1);
    const inner = copyInner(isUnderPointer);
    return inner && `${condition} { ${inner} }`;
  }
  // The declarations after a nested rule
  return isUnderPointer && style ? copyDeclarations(style) : "";
}

// A relative address would lead elsewhere, and may be written with escapes
const ADDRESS = /(url|src|image-set)\(|\\/i;

function copyDeclarations(style: CSSStyleDeclaration): string {
  for (const property of Array.from(style)) {
    if (ADDRESS.test(style.getPropertyValue(property))) {
      style.removeProperty(property);
    }
  }
  // With a variable, a shorthand such as "background" only shows its address as a whole
  return ADDRESS.test(style.cssText) ? "" : `${style.cssText};`;
}
