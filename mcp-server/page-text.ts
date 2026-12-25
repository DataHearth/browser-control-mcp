import type {
  NavigationAction,
  PageState,
  SearchedFrame,
} from "@browser-control-mcp/common";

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

const SKIPPED_FRAMES = {
  denied: "its domain is in the user defined deny list",
  "not-granted":
    "the user did not grant access to its site. Read it with ref to ask for it",
  unreadable: "it could not be read, or did not answer",
};

/**
 * Tells what a search found in each frame, and which ones it skipped
 */
export function describeSearchedFrames(
  frames: SearchedFrame[],
  unsearchedCount = 0
): string[] {
  const nameOf = ({ ref, url }: SearchedFrame) =>
    `[ref=${ref}]${url === undefined ? "" : ` ${quote(url)}`}`;
  const lines = frames.map((frame) => {
    const { elementCount, isTruncated, nextOffset, skipped } = frame;
    if (skipped) {
      return `Iframe not searched: ${nameOf(frame)}: ${SKIPPED_FRAMES[skipped]}`;
    }
    const isCut = isTruncated || nextOffset !== undefined;
    return `Matches in the iframe ${nameOf(frame)}: ${elementCount}${isCut ? ". The search is cut there: search it with ref" : ""}`;
  });
  return unsearchedCount > 0
    ? [
        ...lines,
        `Other iframes not searched, for lack of time or room: ${unsearchedCount}. Find them with role="iframe", then search each with ref`,
      ]
    : lines;
}
