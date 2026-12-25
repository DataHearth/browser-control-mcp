import type { NavigationAction, PageState } from "@browser-control-mcp/common";

const MAX_QUOTE_LENGTH = 2000;

// Text of a page, as a JSON string that cannot break the line, hide characters, nor contain what
// a reference looks like. The page agent quotes the same way: see firefox-extension/page-tree.ts.
export function quote(text: string, maxLength = MAX_QUOTE_LENGTH): string {
  const clipped =
    text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
  return JSON.stringify(clipped).replace(
    /(?![\u200c\u200d])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|\[(?=\s*ref\s*=)/giu,
    (character) =>
      Array.from(
        { length: character.length },
        (_, index) =>
          `\\u${character.charCodeAt(index).toString(16).padStart(4, "0")}`
      ).join("")
  );
}

export function describePage({
  url = "",
  title = "",
}: Pick<PageState, "url" | "title">): string {
  return `URL: ${quote(url)}, title: ${quote(title)}`;
}

export function describeNavigation(
  action: NavigationAction,
  tabId: number,
  { hasMoved, isComplete, isErrorPage }: PageState
): string {
  if (!isComplete) {
    return `Tab ${tabId} is still loading after 20 seconds: its page may be incomplete, or still the previous one.`;
  }
  if (!hasMoved && (action === "back" || action === "forward")) {
    return `Tab ${tabId} did not move: its history has no page to go ${action} to.`;
  }
  if (isErrorPage) {
    return `The page could not be loaded: tab ${tabId} shows an error page of Firefox.`;
  }
  return hasMoved
    ? `Tab ${tabId} finished loading.`
    : `Tab ${tabId} did not move: the address gave no page to show (such as a download), or the page prevented it.`;
}
