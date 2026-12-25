/**
 * Makes the selectors of :hover follow an attribute too, for the page agent and for the
 * background script
 */

// What a ":hover" cannot be in, and what gives its place in a list of selectors. Nothing else
// needs to be understood: "::hover" and ":hover-x" are left to the browser.
const TOKENS =
  /\\[^]|"(?:\\[^]|[^"\\])*"|'(?:\\[^]|[^'\\])*'|:not\(|[(),]|(?<!:):hover(?![-\w\\\u0080-\uffff])/gi;

const either = (attribute: string): string => `:is(:hover, [${attribute}])`;

/**
 * Adapts a selector in its place: it weighs the same, and still follows the real pointer
 * @param isOldMode Whether the page has no doctype: there, a ":hover" on its own only means
 * links, which Firefox forgets once it is in ":is()"
 */
export const followAttribute = (
  selector: string,
  attribute: string,
  isOldMode: boolean
): string =>
  selector.replace(TOKENS, (token, index: number) => {
    if (!/^:hover$/i.test(token)) {
      return token;
    }
    const isAlone =
      /(^|[\s>+~,*])$/.test(selector.slice(0, index)) &&
      /^($|[\s>+~,])/.test(selector.slice(index + token.length));
    return (
      (isOldMode && isAlone ? ":where(:any-link)" : "") + either(attribute)
    );
  });

/**
 * Splits a list of selectors, each adapted for a copy of its rule, which must only apply where
 * the attribute is
 */
export function splitForCopy(
  selectors: string,
  attribute: string
): { selector: string; needsHover: boolean }[] {
  const found: { selector: string; needsHover: boolean }[] = [];
  // Whether the current selector of each open list needs it, and all those before it
  const top = { isNot: false, needsHover: false, didAllNeed: true };
  const lists = [top];
  let selector = "";
  let end = 0;
  const finish = () => {
    found.push({ selector: selector.trim(), needsHover: top.needsHover });
    top.needsHover = false;
    selector = "";
  };
  for (const { 0: match, index } of selectors.matchAll(TOKENS)) {
    const token = match.toLowerCase();
    const list = lists[lists.length - 1];
    selector += selectors.slice(end, index);
    end = index + match.length;
    if (token === "," && list === top) {
      finish();
      continue;
    }
    if (token === ":hover") {
      const isNegated = lists.some(({ isNot }) => isNot);
      list.needsHover ||= !isNegated;
      selector += isNegated ? either(attribute) : `[${attribute}]`;
      continue;
    }
    selector += match;
    if (token.endsWith("(") && !token.startsWith("\\")) {
      lists.push({
        isNot: token === ":not(",
        needsHover: false,
        didAllNeed: true,
      });
    } else if (token === ",") {
      list.didAllNeed &&= list.needsHover;
      list.needsHover = false;
    } else if (token === ")" && list !== top) {
      lists.pop();
      lists[lists.length - 1].needsHover ||= list.didAllNeed && list.needsHover;
    }
  }
  selector += selectors.slice(end);
  finish();
  return found;
}
