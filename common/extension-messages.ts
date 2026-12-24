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
}

export interface OpenedTab {
  tabId: number;
  // Missing while the tab has no page yet, and on a domain of the deny list
  url?: string;
  isDenied: boolean;
}

export interface ActionDoneExtensionMessage extends ExtensionMessageBase {
  resource: "action-done";
  tabId: number;
  // The line of the element in the tree of its page, when the page could still give it
  element?: string;
  note?: string;
  // Missing when the action closed the tab
  page?: PageState;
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
  | PageScrolledExtensionMessage;

export interface ExtensionError {
  resource: "error";
  correlationId: string;
  errorMessage: string;
}
