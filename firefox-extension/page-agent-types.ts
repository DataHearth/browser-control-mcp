export interface ReadPageOptions {
  expectedOrigin: string;
  filter: "interactive" | "all";
  ref?: string;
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
}

export interface ElementOptions {
  expectedOrigin: string;
  // Required by the agent for click, typeText, selectOptions and describeElement
  ref?: string;
}

export interface TargetInfo {
  // Its line as in the tree, without indentation
  element: string;
  // What activating it would load. Missing for a button without a form, "javascript:" and a
  // hash of the same page.
  targetUrl?: string;
}

export interface ActionResult {
  ref: string;
  // Its line as in the tree, without indentation. The scripts of the page may still have to
  // update it: see describeElement().
  element: string;
  // A remark in plain English, written by the agent
  note?: string;
}

export type PageKey =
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

export interface PageAgent {
  readPage(options: ReadPageOptions): PageAgentResult<PageSnapshot>;
  // For a click, or for that key
  inspectTarget(
    options: ElementOptions & { key?: PageKey }
  ): PageAgentResult<TargetInfo>;
  click(
    options: ElementOptions & { expectedTargetUrl?: string }
  ): PageAgentResult<ActionResult>;
  typeText(
    options: ElementOptions & {
      text: string;
      mode: "replace" | "append";
      allowSecretFields: boolean;
    }
  ): PageAgentResult<ActionResult>;
  selectOptions(
    options: ElementOptions & {
      options: string[];
      allowSecretFields: boolean;
    }
  ): PageAgentResult<ActionResult>;
  pressKey(
    options: ElementOptions & { key: PageKey; expectedTargetUrl?: string }
  ): PageAgentResult<ActionResult>;
  // Without any effect. An error when the element is no longer in the page.
  describeElement(
    options: ElementOptions
  ): PageAgentResult<Pick<ActionResult, "element">>;
  scroll(
    options: ElementOptions & {
      direction?: "up" | "down" | "left" | "right";
      amount?: number;
    }
  ): PageAgentResult<ScrollResult>;
}
