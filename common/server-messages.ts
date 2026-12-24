export interface ServerMessageBase {
  cmd: string;
}

export interface OpenTabServerMessage extends ServerMessageBase {
  cmd: "open-tab";
  url: string;
  newWindow?: boolean;
  // Of the new window, frame included
  width?: number;
  height?: number;
}

export interface CloseTabsServerMessage extends ServerMessageBase {
  cmd: "close-tabs";
  tabIds: number[];
}

export interface GetTabListServerMessage extends ServerMessageBase {
  cmd: "get-tab-list";
}

export interface GetBrowserRecentHistoryServerMessage
  extends ServerMessageBase {
  cmd: "get-browser-recent-history";
  searchQuery?: string;
}

export interface GetTabContentServerMessage extends ServerMessageBase {
  cmd: "get-tab-content";
  tabId: number;
  offset?: number;
}

export interface ReorderTabsServerMessage extends ServerMessageBase {
  cmd: "reorder-tabs";
  tabOrder: number[];
}

export interface FindHighlightServerMessage extends ServerMessageBase {
  cmd: "find-highlight";
  tabId: number;
  queryPhrase: string;
}

export interface GroupTabsServerMessage extends ServerMessageBase {
  cmd: "group-tabs";
  tabIds: number[];
  isCollapsed: boolean;
  groupColor: string;
  groupTitle: string;
}

// In CSS pixels, relative to the visible part of the page
export interface ScreenshotRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CaptureScreenshotServerMessage extends ServerMessageBase {
  cmd: "capture-screenshot";
  tabId: number;
  format?: "jpeg" | "png";
  quality?: number;
  scale?: number;
  region?: ScreenshotRegion;
}

export type NavigationAction = "goto" | "back" | "forward" | "reload";

export interface NavigateTabServerMessage extends ServerMessageBase {
  cmd: "navigate-tab";
  tabId: number;
  action: NavigationAction;
  // Required for "goto", refused for the others
  url?: string;
}

export interface ResizeWindowServerMessage extends ServerMessageBase {
  cmd: "resize-window";
  tabId: number;
  width: number;
  height: number;
}

export interface ReadPageServerMessage extends ServerMessageBase {
  cmd: "read-page";
  tabId: number;
  filter: "interactive" | "all";
  ref?: string;
  // In characters of the tree
  offset?: number;
}

export interface ClickElementServerMessage extends ServerMessageBase {
  cmd: "click-element";
  tabId: number;
  ref: string;
}

export interface TypeTextServerMessage extends ServerMessageBase {
  cmd: "type-text";
  tabId: number;
  ref: string;
  text: string;
  mode: "replace" | "append";
}

export interface SelectOptionsServerMessage extends ServerMessageBase {
  cmd: "select-options";
  tabId: number;
  ref: string;
  // Labels or values
  options: string[];
}

export interface PressKeyServerMessage extends ServerMessageBase {
  cmd: "press-key";
  tabId: number;
  // The focused element when missing
  ref?: string;
  key:
    | "Enter"
    | "Escape"
    | "Space"
    | "ArrowUp"
    | "ArrowDown"
    | "ArrowLeft"
    | "ArrowRight"
    | "Home"
    | "End"
    | "PageUp"
    | "PageDown";
}

export interface ScrollPageServerMessage extends ServerMessageBase {
  cmd: "scroll-page";
  tabId: number;
  // Alone, the element to bring into view. With a direction, the one whose container scrolls
  ref?: string;
  direction?: "up" | "down" | "left" | "right";
  // In CSS pixels
  amount?: number;
}

export type ServerMessage =
  | OpenTabServerMessage
  | CloseTabsServerMessage
  | GetTabListServerMessage
  | GetBrowserRecentHistoryServerMessage
  | GetTabContentServerMessage
  | ReorderTabsServerMessage
  | FindHighlightServerMessage
  | GroupTabsServerMessage
  | CaptureScreenshotServerMessage
  | NavigateTabServerMessage
  | ResizeWindowServerMessage
  | ReadPageServerMessage
  | ClickElementServerMessage
  | TypeTextServerMessage
  | SelectOptionsServerMessage
  | PressKeyServerMessage
  | ScrollPageServerMessage;

export type ServerMessageRequest = ServerMessage & { correlationId: string };
