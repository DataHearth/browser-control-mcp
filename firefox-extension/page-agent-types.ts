export interface ReadPageOptions {
  expectedOrigin: string;
  filter: "interactive" | "all";
  ref?: string;
  // Only what matches, and what is around it
  text?: string;
  role?: string;
  // Leaves out the beginning of the tree: the nextOffset of the previous part
  offset?: number;
  maxLength: number;
}

export interface PageSnapshot {
  url: string;
  title: string;
  tree: string;
  isTruncated: boolean;
  // Missing when nothing follows, or when the page has too many nodes to go on
  nextOffset?: number;
  elementCount: number;
  viewport: {
    width: number;
    height: number;
    scrollX: number;
    scrollY: number;
    pageWidth: number;
    pageHeight: number;
  };
  // Those that the user sees, after a search that reached the end of the page
  frames?: (FrameInfo & { ref: string })[];
}

export interface ElementOptions {
  expectedOrigin: string;
  // Required by the agent for typeText, selectOptions and describeElement
  ref?: string;
}

// An element, or whatever is at a point: in CSS pixels from the top left corner of the visible
// part of the page
export type MouseTarget = { ref: string } | { x: number; y: number };

export type MouseButton = "left" | "right";

export type Modifier = "ctrl" | "shift" | "alt" | "meta";

export interface KeyPress {
  // A named key, or one printable character
  key: string;
  modifiers: Modifier[];
  // From 1 to 100
  repeat: number;
}

export interface UploadedFile {
  // Without its folder
  name: string;
  type: string;
  lastModified: number;
  // In base64
  data: string;
}

export interface TargetInfo {
  // The element found, for expectedRef
  ref: string;
  // Its line as in the tree, without indentation
  element: string;
  // What activating it would load. Missing for a button without a form, "javascript:" and a
  // hash of the same page.
  targetUrl?: string;
  // Where the pointer would act
  points?: Point[];
}

export interface Point {
  x: number;
  y: number;
}

// A frame that a page holds, as that page declares it
export interface FrameInfo {
  frameId: number;
  // Not always the one that it shows now
  url?: string;
}

// Where points of a frame are in the page that holds it
export type FramePlace =
  | {
      points: Point[];
      // What the page that holds an isolated frame does not let it do
      forbidden: FrameRight[];
    }
  | { obstacle: string };

export type FrameRight = "popups" | "forms";

// A style sheet whose rules Firefox does not give to scripts: it comes from another site
export interface UnreadSheet {
  url: string;
  // Those of the link or of the imports that load it, such as "@media print"
  conditions: string[];
  isInShadowRoot: boolean;
}

export interface UnreadStyles {
  // What the elements under the pointer have in this document
  attribute: string;
  sheets: UnreadSheet[];
}

export interface ActionResult {
  ref: string;
  // Its line as in the tree, without indentation. The scripts of the page may still have to
  // update it: see describeElement().
  element: string;
  // A remark in plain English, written by the agent
  note?: string;
  // After an action of the mouse
  unreadStyles?: UnreadStyles;
  newTab?: NewTab;
}

// What a real click would have opened, but not one made here
export interface NewTab {
  url: string;
  isBackground: boolean;
  // The page that opens it
  from: string;
  // Whether that page belongs to no site for Firefox, which then gives it no right on its own
  isIsolated: boolean;
  hidesReferrer: boolean;
  isForm?: boolean;
  // Whether it goes to a tab by its name. The page cannot tell whether there is one already.
  hasName?: boolean;
  // What to send there. It can hold what the user typed: never log it, nor give it to the server.
  form?: SentForm;
}

export interface SentForm {
  enctype: string;
  fields: [name: string, value: string][];
  hasFiles: boolean;
}

// From the page agent, for a tab that the page opens after the answer to the action
export interface BlockedTabMessage {
  type: "blocked-tab";
  newTab: NewTab;
}

export interface ElementState {
  // Missing when the element is no longer in the page
  element?: string;
  // What Firefox kept the page from opening since the action
  blockedTab?: NewTab;
}

// Of the page, or of the container that was scrolled, then with its line
export interface ScrollResult {
  scrollX: number;
  scrollY: number;
  maxScrollX: number;
  maxScrollY: number;
  element?: string;
}

// Errors cross executeScript as data
export type PageAgentResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

// executeScript waits for the promises, which give the page's own timers a turn between two
// events. In a tab in the background, Firefox makes each of these waits last a second: a drag
// has four.
export interface PageAgent {
  readPage(options: ReadPageOptions): PageAgentResult<PageSnapshot>;
  // Nothing for an element that is not a frame
  findFrame(options: ElementOptions): PageAgentResult<FrameInfo | undefined>;
  // Nothing when the point is on no frame, or on its border
  frameAt(
    options: { expectedOrigin: string } & Point
  ): PageAgentResult<(FrameInfo & { point: Point }) | undefined>;
  // The page that holds this one, 0 for the page of the tab
  findParent(options: {
    expectedOrigin: string;
  }): PageAgentResult<{ frameId: number }>;
  // Whether the user could act there, in a frame that findFrame() gave
  placeFrame(options: {
    expectedOrigin: string;
    frameId: number;
    points: Point[];
  }): PageAgentResult<FramePlace>;
  // For a click, for the pointer alone, or for that key
  inspectTarget(
    options: { expectedOrigin: string } & (
      | { target: MouseTarget; button: MouseButton }
      | { pointedTargets: MouseTarget[] }
      | { ref?: string; press: KeyPress }
    )
  ): PageAgentResult<TargetInfo>;
  // expectedRef and expectedTargetUrl come from inspectTarget()
  click(options: {
    expectedOrigin: string;
    target: MouseTarget;
    button: MouseButton;
    // 2 and 3 for the left button only
    count: 1 | 2 | 3;
    modifiers: Modifier[];
    expectedRef: string;
    expectedTargetUrl?: string;
  }): Promise<PageAgentResult<ActionResult>>;
  hover(options: {
    expectedOrigin: string;
    target: MouseTarget;
  }): PageAgentResult<ActionResult>;
  // The result describes the source
  drag(options: {
    expectedOrigin: string;
    from: MouseTarget;
    to: MouseTarget;
  }): Promise<PageAgentResult<ActionResult>>;
  typeText(
    options: ElementOptions & {
      text: string;
      mode: "replace" | "append" | "insert";
      allowSecretFields: boolean;
    }
  ): PageAgentResult<ActionResult>;
  selectOptions(
    options: ElementOptions & {
      options: string[];
      allowSecretFields: boolean;
    }
  ): PageAgentResult<ActionResult>;
  // The result describes the element that got the key, or the one that Tab or an arrow gave the
  // focus to
  pressKey(
    options: ElementOptions & {
      press: KeyPress;
      allowSecretFields: boolean;
      expectedTargetUrl?: string;
    }
  ): Promise<PageAgentResult<ActionResult>>;
  // Whether the element takes these files, before their content is sent. Without any effect.
  checkUpload(options: {
    expectedOrigin: string;
    ref: string;
    files: Omit<UploadedFile, "data">[];
  }): PageAgentResult<TargetInfo>;
  upload(options: {
    expectedOrigin: string;
    ref: string;
    files: UploadedFile[];
  }): Promise<PageAgentResult<ActionResult>>;
  // Without any effect on the page
  describeElement(options: ElementOptions): PageAgentResult<ElementState>;
  scroll(
    options: ElementOptions & {
      direction?: "up" | "down" | "left" | "right";
      amount?: number;
    }
  ): PageAgentResult<ScrollResult>;
}
