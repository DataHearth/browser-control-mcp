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
  // That of a frame gives the page that it holds
  ref?: string;
  // In characters of the tree
  offset?: number;
}

// Only reads the elements that have this text or this role, with what is around them. Not an
// option of "read-page": an extension that does not know it yet would give the whole tree.
export interface SearchPageServerMessage
  extends Omit<ReadPageServerMessage, "cmd"> {
  cmd: "search-page";
  text?: string;
  role?: string;
}

// An element by its reference, or the one at a point of the visible part of the page, in CSS
// pixels
export type MouseTarget = { ref: string } | { x: number; y: number };

export interface ClickElementServerMessage extends ServerMessageBase {
  cmd: "click-element";
  tabId: number;
  target: MouseTarget;
  button: "left" | "right";
  // 2 and 3 for the left button only
  count: 1 | 2 | 3;
}

// Not an option of "click-element": an extension that does not know it yet would make a plain
// click, which follows a link in the same tab
export interface ClickWithModifiersServerMessage
  extends Omit<ClickElementServerMessage, "cmd"> {
  cmd: "click-with-modifiers";
  modifiers: ("ctrl" | "shift" | "alt" | "meta")[];
}

export interface HoverElementServerMessage extends ServerMessageBase {
  cmd: "hover-element";
  tabId: number;
  target: MouseTarget;
}

export interface DragElementServerMessage extends ServerMessageBase {
  cmd: "drag-element";
  tabId: number;
  from: MouseTarget;
  to: MouseTarget;
}

export interface TypeTextServerMessage extends ServerMessageBase {
  cmd: "type-text";
  tabId: number;
  ref: string;
  text: string;
  mode: "replace" | "append";
}

// Writes at the caret, or in place of the selection. Not a mode of "type-text": an extension that
// does not know it yet would replace the whole text.
export interface InsertTextServerMessage extends ServerMessageBase {
  cmd: "insert-text";
  tabId: number;
  ref: string;
  text: string;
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
  // A named key such as "Enter", or one printable character
  key: string;
  modifiers: ("ctrl" | "shift" | "alt" | "meta")[];
  // From 1 to 100
  repeat: number;
}

export interface UploadedFileInfo {
  // Without its folder
  name: string;
  type: string;
  lastModified: number;
}

export interface UploadedFile extends UploadedFileInfo {
  // In base64
  data: string;
}

// Comes without any file before they are read, then before their content, which stays in the
// server when they are refused
export interface CheckUploadServerMessage extends ServerMessageBase {
  cmd: "check-upload";
  tabId: number;
  ref: string;
  files: UploadedFileInfo[];
}

export interface UploadFilesServerMessage extends ServerMessageBase {
  cmd: "upload-files";
  tabId: number;
  ref: string;
  files: UploadedFile[];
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

export type CaptureAction = "start" | "read" | "stop";

export interface ReadTabConsoleServerMessage extends ServerMessageBase {
  cmd: "read-tab-console";
  tabId: number;
  action: CaptureAction;
  // Only with "start". The user is asked to do it in a tab that the server did not open
  reload?: boolean;
  // The others only with "read". "warning" gives the errors too
  level?: "error" | "warning" | "all";
  contains?: string;
  // The nextCursor of an earlier answer: only the entries that came after it
  after?: number;
  limit?: number;
}

export interface ReadTabRequestsServerMessage extends ServerMessageBase {
  cmd: "read-tab-requests";
  tabId: number;
  action: CaptureAction;
  // Only with "start", as is "host"
  reload?: boolean;
  // One of the otherHosts of an earlier answer: opens the dialog that asks the user for access to
  // it, then fails with an error that says so
  host?: string;
  // The others only with "read"
  failedOnly?: boolean;
  // Compared with the masked URL
  urlContains?: string;
  after?: number;
  limit?: number;
  // The details of that request, in a "request-details" answer. Goes without the filters
  requestId?: string;
}

export interface ReadRequestBodyServerMessage extends ServerMessageBase {
  cmd: "read-request-body";
  tabId: number;
  requestId: string;
  part: "request" | "response";
  // In characters
  offset?: number;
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
  | SearchPageServerMessage
  | ClickElementServerMessage
  | ClickWithModifiersServerMessage
  | HoverElementServerMessage
  | DragElementServerMessage
  | TypeTextServerMessage
  | InsertTextServerMessage
  | SelectOptionsServerMessage
  | PressKeyServerMessage
  | CheckUploadServerMessage
  | UploadFilesServerMessage
  | ScrollPageServerMessage
  | ReadTabConsoleServerMessage
  | ReadTabRequestsServerMessage
  | ReadRequestBodyServerMessage;

export type ServerMessageRequest = ServerMessage & { correlationId: string };
