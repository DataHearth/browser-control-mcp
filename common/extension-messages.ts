export interface ExtensionMessageBase {
  resource: string;
  correlationId: string;
}

export interface TabContentExtensionMessage extends ExtensionMessageBase {
  resource: "tab-content";
  tabId: number;
  fullText: string;
  isTruncated: boolean;
  totalLength: number;
  links: { url: string; text: string }[];
}

export interface BrowserTab {
  id?: number;
  url?: string;
  title?: string;
  lastAccessed?: number;
}

export interface TabsExtensionMessage extends ExtensionMessageBase {
  resource: "tabs";
  tabs: BrowserTab[];
}

export interface OpenedTabIdExtensionMessage extends ExtensionMessageBase {
  resource: "opened-tab-id";
  tabId: number | undefined;
}

export interface BrowserHistoryItem {
  url?: string;
  title?: string;
  lastVisitTime?: number;
}

export interface BrowserHistoryExtensionMessage extends ExtensionMessageBase {
  resource: "history";

  historyItems: BrowserHistoryItem[];
}

export interface ReorderedTabsExtensionMessage extends ExtensionMessageBase {
  resource: "tabs-reordered";
  tabOrder: number[];
}

export interface FindHighlightExtensionMessage extends ExtensionMessageBase {
  resource: "find-highlight-result";
  noOfResults: number;
}

export interface TabsClosedExtensionMessage extends ExtensionMessageBase {
  resource: "tabs-closed";
}

export interface TabGroupCreatedExtensionMessage extends ExtensionMessageBase {
  resource: "new-tab-group";
  groupId: number;
}

export interface ScreenshotExtensionMessage extends ExtensionMessageBase {
  resource: "screenshot";
  tabId: number;
  // Base64-encoded image, without the data-URL prefix
  imageData: string;
  mimeType: string;
}

// The page of a tab after a navigation, or after an action that may cause one
export interface PageState {
  url?: string;
  title?: string;
  // False when the browser stayed where it was, such as without a history entry
  hasMoved: boolean;
  // False when the page was still loading at the end of the wait
  isComplete: boolean;
  // Firefox shows its own error page instead: no connection, unknown host...
  isErrorPage: boolean;
}

export interface TabNavigatedExtensionMessage
  extends ExtensionMessageBase,
    PageState {
  resource: "tab-navigated";
  tabId: number;
}

export interface WindowResizedExtensionMessage extends ExtensionMessageBase {
  resource: "window-resized";
  // What the window got, which can differ from what was asked
  width?: number;
  height?: number;
}

export interface PageElementsExtensionMessage extends ExtensionMessageBase {
  resource: "page-elements";
  tabId: number;
  // Whether all of this is about a frame of the page
  isFrame?: boolean;
  url: string;
  title: string;
  tree: string;
  isTruncated: boolean;
  // Where the next part of the tree starts, when there is one
  nextOffset?: number;
  elementCount: number;
  // In CSS pixels
  viewport: {
    width: number;
    height: number;
    scrollX: number;
    scrollY: number;
    pageWidth: number;
    pageHeight: number;
  };
  // After a search that reached the end of the page
  frames?: SearchedFrame[];
  // How many others there was no time or room for
  unsearchedFrameCount?: number;
}

// A frame of the page, or of another frame, that a search went through
export interface SearchedFrame {
  ref: string;
  // Written by the page around it when the frame was skipped. Missing on a domain of the deny list
  url?: string;
  tree: string;
  elementCount: number;
  isTruncated?: boolean;
  nextOffset?: number;
  skipped?: "denied" | "not-granted" | "unreadable";
}

export interface OpenedTab {
  tabId: number;
  // Missing while the tab has no page yet, and on a domain of the deny list
  url?: string;
  isDenied: boolean;
  // Whether an earlier action opened it, after its answer
  isLate?: boolean;
}

export interface ActionDoneExtensionMessage extends ExtensionMessageBase {
  resource: "action-done";
  tabId: number;
  // The line of the element in the tree of its page, when the page could still give it
  element?: string;
  note?: string;
  // Missing when the action closed the tab
  page?: PageState;
  // Whether the frame of the element went to another page, but not the tab
  hasFrameMoved?: boolean;
  openedTabs: OpenedTab[];
  // The address that the element leads to, when no tab went anywhere
  unopenedUrl?: string;
}

// The answer to "check-upload" when nothing stands against it
export interface UploadCheckedExtensionMessage extends ExtensionMessageBase {
  resource: "upload-checked";
}

export interface PageScrolledExtensionMessage extends ExtensionMessageBase {
  resource: "page-scrolled";
  tabId: number;
  // Of the page, or of the container that was scrolled, then with its line in the tree
  scrollX: number;
  scrollY: number;
  maxScrollX: number;
  maxScrollY: number;
  element?: string;
}

// The answer to "start" and "stop"
export interface CaptureStateExtensionMessage extends ExtensionMessageBase {
  resource: "capture-state";
  tabId: number;
  capture: "console" | "requests";
  // "already-started" keeps what was captured so far, "not-started" answers a needless "stop"
  state: "started" | "already-started" | "stopped" | "not-started";
  // The page after the reload that was asked for, with a masked URL
  page?: PageState;
  // The reload that was asked for is up to the user, whose tab it is
  needsUserReload: boolean;
}

// What the captures return is masked by the extension, but still written by pages: every string
// below is untrusted, unless its comment says otherwise

export interface CapturedEntries {
  tabId: number;
  // Of the page that the tab shows now, masked
  url: string;
  // To pass as "after" to get only what comes next
  nextCursor: number;
  // Whether more entries than those returned are there already, after nextCursor
  hasMore: boolean;
  // Entries after the asked cursor that were not kept: too many of them, too fast, or for a site
  // that the user does not allow any more
  droppedCount: number;
}

export interface ConsoleEntry {
  number: number;
  // In milliseconds since the epoch
  time: number;
  // Not from the page
  kind:
    | "console"
    | "uncaught-error"
    | "unhandled-rejection"
    | "resource-error"
    | "csp-violation";
  // Not from the page. The method of the console, for that kind only
  method?: string;
  // Not from the page
  level: "error" | "warning" | "info" | "log" | "debug";
  text: string;
  // Whether the text was cut
  isTruncated: boolean;
  // Address, line and column, when they are known
  source?: string;
  // One call a line
  stack?: string;
}

export interface ConsoleEntriesExtensionMessage
  extends ExtensionMessageBase,
    CapturedEntries {
  resource: "console-entries";
  entries: ConsoleEntry[];
}

export interface CapturedRequest {
  // Missing while the request is under way: it gets one when it ends, and those under way are
  // returned again each time, after the others
  number?: number;
  // Not from the page, as are the state, the type and the error
  id: string;
  // In milliseconds since the epoch
  time: number;
  method: string;
  url: string;
  type: string;
  state: "pending" | "done" | "redirected" | "failed";
  status?: number;
  // With the state "redirected"
  redirectUrl?: string;
  isFromCache: boolean;
  // Of the body as it was sent, in bytes, when the server announced it
  size?: number;
  durationMs?: number;
  error?: string;
  // The page or the frame that made the request
  initiator?: string;
  isFromFrame: boolean;
}

export interface TabRequestsExtensionMessage
  extends ExtensionMessageBase,
    CapturedEntries {
  resource: "tab-requests";
  requests: CapturedRequest[];
  // Requests under way that match but are not returned, for want of room
  unlistedPendingCount: number;
  // Since the start of the capture, requests to domains of the deny list
  deniedCount: number;
  // Sites that the page contacted, such as "https://api.example.com", whose requests are not seen:
  // the user did not grant access to them
  otherHosts: string[];
}

export interface CapturedHeader {
  name: string;
  // "(hidden)" unless the header is known to be harmless
  value: string;
}

export interface RequestDetailsExtensionMessage extends ExtensionMessageBase {
  resource: "request-details";
  tabId: number;
  request: CapturedRequest;
  requestHeaders: CapturedHeader[];
  responseHeaders: CapturedHeader[];
  // In milliseconds since the start of the request, when they were reached
  timing: { sentMs?: number; answeredMs?: number; endedMs?: number };
  // The bodies that read-request-body can return
  hasRequestBody: boolean;
  hasResponseBody: boolean;
}

export interface RequestBodyExtensionMessage extends ExtensionMessageBase {
  resource: "request-body";
  tabId: number;
  requestId: string;
  part: "request" | "response";
  contentType?: string;
  text: string;
  // In characters, of what was kept
  totalLength: number;
  // Where the next part of the text starts, when there is one
  nextOffset?: number;
  // Whether the end of the body was not kept: it is larger than the limit, or still coming
  isTruncated: boolean;
}

export type ExtensionMessage =
  | TabContentExtensionMessage
  | TabsExtensionMessage
  | OpenedTabIdExtensionMessage
  | BrowserHistoryExtensionMessage
  | ReorderedTabsExtensionMessage
  | FindHighlightExtensionMessage
  | TabsClosedExtensionMessage
  | TabGroupCreatedExtensionMessage
  | ScreenshotExtensionMessage
  | TabNavigatedExtensionMessage
  | WindowResizedExtensionMessage
  | PageElementsExtensionMessage
  | ActionDoneExtensionMessage
  | UploadCheckedExtensionMessage
  | PageScrolledExtensionMessage
  | CaptureStateExtensionMessage
  | ConsoleEntriesExtensionMessage
  | TabRequestsExtensionMessage
  | RequestDetailsExtensionMessage
  | RequestBodyExtensionMessage;

export interface ExtensionError {
  resource: "error";
  correlationId: string;
  errorMessage: string;
}
