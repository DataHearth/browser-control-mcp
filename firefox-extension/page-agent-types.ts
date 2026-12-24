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

// Errors cross executeScript as data
export type PageAgentResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

export interface PageAgent {
  readPage(options: ReadPageOptions): PageAgentResult<PageSnapshot>;
}
