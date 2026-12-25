import { copyHoverStyles, forgetHoverStyles } from "../hover-styles";
import type { UnreadSheet } from "../page-agent-types";
import { mockBrowser, setStorage } from "./setup";

const TAB_ID = 7;
const PAGE = { tabId: TAB_ID, frameId: 0 };
const SHEET = "https://cdn.test/a.css";
const { permissions, tabs } = mockBrowser;

const sheetOf = (
  url = SHEET,
  { conditions = [] as string[], isInShadowRoot = false } = {}
): UnreadSheet => ({ url, conditions, isInShadowRoot });
const copy = (...sheets: UnreadSheet[]) =>
  copyHoverStyles(PAGE, { attribute: "x", sheets });
const inserted = () =>
  tabs.insertCSS.mock.calls
    .map(([, { code }]) => code.replace(/[\s;]+/g, " ").trim())
    .join("\n");

// The attributes of the documents that the tab shows, one at each question
let shown: string[];
// The texts of the style sheets by address, and those that redirect
let texts: Record<string, string>;
let redirected: string[];
let contentType: string;
const fetchSheet = jest.fn(async (url: string, { redirect }: RequestInit) => {
  if (redirected.includes(url) && redirect === "error") {
    throw new TypeError("NetworkError");
  }
  const text = texts[url];
  return {
    url,
    ok: text !== undefined,
    headers: new Map([["content-type", contentType]]),
    body: (async function* () {
      yield new TextEncoder().encode(text);
    })(),
  };
});

beforeAll(() => {
  // jsdom has none of these
  const { TextDecoder, TextEncoder } = require("util");
  Object.assign(globalThis, { TextDecoder, TextEncoder, fetch: fetchSheet });
  AbortSignal.timeout ??= () => new AbortController().signal;
  Object.assign(CSSStyleSheet.prototype, {
    replaceSync(this: CSSStyleSheet, text: string) {
      const style = document.createElement("style");
      style.textContent = text;
      document.head.append(style);
      Object.defineProperty(this, "cssRules", {
        value: style.sheet?.cssRules,
      });
      style.remove();
    },
  });
});

beforeEach(() => {
  forgetHoverStyles(TAB_ID);
  fetchSheet.mockClear();
  tabs.insertCSS.mockReset();
  permissions.contains.mockReset().mockResolvedValue(true);
  texts = { [SHEET]: ".m:hover ul { display: block }" };
  redirected = [];
  shown = ["x"];
  tabs.removeCSS.mockReset();
  tabs.executeScript.mockImplementation(async () => [
    shown.length > 1 ? shown.shift() : shown[0],
  ]);
  contentType = "text/css; charset=utf-8";
});

describe("the rules for :hover of other sites", () => {
  it("are added once to a document", async () => {
    expect(await copy(sheetOf())).toEqual([]);
    expect(inserted()).toBe(".m[x] ul { display: block }");
    expect(tabs.insertCSS).toHaveBeenCalledWith(
      TAB_ID,
      expect.objectContaining({ cssOrigin: "author" })
    );
    expect(fetchSheet).toHaveBeenCalledWith(
      SHEET,
      expect.objectContaining({ credentials: "omit" })
    );

    expect(await copy(sheetOf())).toEqual([]);
    expect(tabs.insertCSS).toHaveBeenCalledTimes(1);
    const sheets = [sheetOf()];
    shown = ["other"];
    await copyHoverStyles(PAGE, { attribute: "other", sheets });
    expect(tabs.insertCSS).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["a { top: 0 } a:hover, a:focus { top: 1px }", "a[x] { top: 1px }"],
    ["a:not(:hover) { top: 0 }", ""],
    [
      "@media print { @supports (top: 0) { a:hover { top: 0px } } b { top: 0 } }",
      "@media print { @supports (top: 0) { a[x] { top: 0px } } }",
    ],
    ["@media print { a { top: 0 } }", ""],
    ["a:hover { background: url(a.png); color: red }", "a[x] { color: red }"],
    ["@keyframes k { from { top: 0 } }", ""],
  ])("are the only ones of %s", async (text, expected) => {
    texts[SHEET] = text;
    await copy(sheetOf());
    expect(inserted()).toBe(expected);
  });

  it("keep the conditions and the order of their sheets", async () => {
    const second = "https://cdn.test/b.css";
    texts[second] = "b:hover { top: 0px }";
    const conditions = ["@layer base", "@media print"];
    await copy(sheetOf(second, { conditions }), sheetOf());
    expect(inserted()).toBe(
      "@layer base { @media print { b[x] { top: 0px } } }.m[x] ul { display: block }"
    );
  });

  it("are not loaded without the user's permission", async () => {
    permissions.contains.mockResolvedValue(false);
    expect(await copy(sheetOf(), sheetOf())).toEqual(["cdn.test"]);
    expect(permissions.contains).toHaveBeenCalledWith({
      origins: ["https://cdn.test/*"],
    });
    expect(fetchSheet).not.toHaveBeenCalled();

    permissions.contains.mockResolvedValue(true);
    expect(await copy(sheetOf())).toEqual([]);
  });

  it.each([
    [
      "on a domain of the deny list",
      "https://denied.test/a.css",
      "denied.test",
    ],
    ["without encryption", "http://cdn.test/a.css", "cdn.test"],
    ["in a shadow root", SHEET, "cdn.test"],
  ])("are not loaded %s", async (where, url, host) => {
    setStorage({ domainDenyList: ["denied.test"] });
    const isInShadowRoot = where === "in a shadow root";
    expect(await copy(sheetOf(url, { isInShadowRoot }))).toEqual([host]);
    expect(fetchSheet).not.toHaveBeenCalled();
  });

  it("are not taken from where a redirect leads, which nothing could check", async () => {
    redirected = [SHEET];
    expect(await copy(sheetOf())).toEqual(["cdn.test"]);
    expect(tabs.insertCSS).not.toHaveBeenCalled();
  });

  it("do not enter the page that took the place of theirs", async () => {
    shown = [""];
    await copy(sheetOf());
    expect(tabs.insertCSS).not.toHaveBeenCalled();
  });

  it("leave the page that took the place of theirs meanwhile", async () => {
    shown = ["x", "other"];
    await copy(sheetOf());
    expect(tabs.insertCSS).toHaveBeenCalledTimes(1);
    expect(tabs.removeCSS.mock.calls).toEqual(tabs.insertCSS.mock.calls);
  });

  it("are told as missing when the sheet is, and not loaded again", async () => {
    texts = {};
    expect(await copy(sheetOf())).toEqual(["cdn.test"]);
    expect(await copy(sheetOf())).toEqual(["cdn.test"]);
    expect(fetchSheet).toHaveBeenCalledTimes(1);
  });

  it("are not taken from what is not a style sheet", async () => {
    contentType = "text/html";
    expect(await copy(sheetOf())).toEqual(["cdn.test"]);
    expect(tabs.insertCSS).not.toHaveBeenCalled();
  });

  it("are told as missing from a sheet that is too large", async () => {
    texts[SHEET] += " ".repeat(5 * 1024 * 1024);
    expect(await copy(sheetOf())).toEqual(["cdn.test"]);
    expect(tabs.insertCSS).not.toHaveBeenCalled();
  });

  it("are told as missing when the sheet imports others", async () => {
    texts[SHEET] = `@import "b.css"; ${texts[SHEET]}`;
    expect(await copy(sheetOf())).toEqual(["cdn.test"]);
    expect(inserted()).toBe(".m[x] ul { display: block }");
    expect(await copy(sheetOf())).toEqual(["cdn.test"]);
    expect(tabs.insertCSS).toHaveBeenCalledTimes(1);
  });
});
