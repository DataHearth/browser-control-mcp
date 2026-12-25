import {
  expectLateTab,
  followLateTabs,
  forgetLateTabs,
  openForPage,
  takeLateTabs,
} from "../new-tabs";
import { addOwnTab, isOwnTab, removeOwnTab } from "../own-tabs";
import type { NewTab } from "../page-agent-types";
import { mockBrowser, setStorage } from "./setup";

const { runtime, tabs } = mockBrowser;
// That of the page of jsdom, for the script that starts the load
const { origin } = location;
const page = { tabId: 7, frameId: 0, origin, site: origin };
const START = `${origin}/robots.txt`;
const link: NewTab = {
  url: "https://other.test/a",
  isBackground: false,
  from: `${origin}/shop`,
  isIsolated: false,
  hidesReferrer: false,
};
const form = {
  enctype: "text/plain",
  fields: [["a", "1\n2"]],
  hasFiles: false,
};
const post = { ...link, isForm: true, form } as NewTab;

let started: { href?: string; rel?: string; body?: string; referrer: string }[];
let listeners: { message: Function; created: Function };
const flush = () => jest.advanceTimersByTimeAsync(5000);

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  setStorage({ domainDenyList: ["denied.test"] });
  addOwnTab(7);
  started = [];
  HTMLAnchorElement.prototype.click = function () {
    started.push({ href: this.href, rel: this.rel, referrer: location.href });
  };
  HTMLFormElement.prototype.submit = function () {
    const [field] = this.querySelectorAll("textarea");
    started.push({
      href: this.action,
      body: `${this.method} ${this.enctype} ${field.name}=${field.value}`,
      referrer: location.href,
    });
  };
  tabs.get.mockReset().mockResolvedValue({ windowId: 3 });
  tabs.create.mockReset().mockResolvedValue({ id: 30 });
  tabs.remove.mockReset().mockResolvedValue(undefined);
  tabs.executeScript
    .mockReset()
    .mockImplementation(async (_tabId, { code }) => [await eval(code)]);
  runtime.onMessage.addListener.mockReset();
  tabs.onCreated.addListener.mockReset();
  followLateTabs();
  listeners = {
    message: runtime.onMessage.addListener.mock.calls[0][0],
    created: tabs.onCreated.addListener.mock.calls[0][0],
  };
});

afterEach(() => {
  forgetLateTabs(7);
  [7, 30].forEach(removeOwnTab);
  jest.useRealTimers();
});

const open = async (newTab: NewTab) => {
  const outcome = openForPage(page, newTab);
  await flush();
  return outcome;
};

it("opens it next to the page, as a tab of its own", async () => {
  expect((await open({ ...link, isBackground: true })).tab).toEqual({
    tabId: 30,
    url: link.url,
    isDenied: false,
  });
  expect(tabs.create).toHaveBeenCalledWith({
    url: START,
    active: false,
    openerTabId: 7,
    windowId: 3,
  });
  expect(isOwnTab(30)).toBe(true);
});

it.each([
  [link, { href: link.url, rel: "" }],
  [
    { ...link, hidesReferrer: true },
    { href: link.url, rel: "noreferrer" },
  ],
  [post, { href: link.url, body: "post text/plain a=1\n2" }],
  // Its server may redirect to another site
  [
    { ...link, url: `${origin}/a` },
    { href: `${origin}/a`, rel: "" },
  ],
])("starts the load from the site of the page: %j", async (newTab, wanted) => {
  // Not ready yet
  tabs.executeScript.mockRejectedValueOnce(
    new Error("Missing host permission")
  );
  expect((await open(newTab)).tab?.url).toBe(newTab.url);
  expect(tabs.create).toHaveBeenCalledTimes(1);
  expect(tabs.create.mock.calls[0][0].url).toBe(START);
  expect(started).toEqual([{ ...wanted, referrer: link.from }]);
  for (const [, details] of tabs.executeScript.mock.calls) {
    expect(details).not.toHaveProperty("runAt");
  }
});

it.each([
  ["it redirects", async () => ["https://elsewhere.test"]],
  ["it cannot be reached", async () => Promise.reject(new Error("No"))],
  ["it does not answer", () => new Promise(() => {})],
  ["its answers are lost", async () => [undefined]],
])("opens nothing when that site cannot start it: %s", async (_name, run) => {
  tabs.executeScript.mockImplementation(run as any);
  expect(await open(link)).toEqual({
    note: expect.stringMatching(/nothing was opened/),
    unopenedUrl: link.url,
  });
  expect(tabs.remove).toHaveBeenCalledWith(30);
  expect((await open(post)).unopenedUrl).toBeUndefined();
  expect(tabs.create.mock.calls.map(([{ url }]) => url)).toEqual([
    START,
    START,
  ]);
});

it("never sends a form twice", async () => {
  const run = tabs.executeScript.getMockImplementation()!;
  tabs.executeScript.mockImplementation(async (tabId, details) => {
    const [answer] = await run(tabId, details);
    if (answer === true) {
      throw new Error("The page is gone");
    }
    return [answer];
  });
  expect((await open(post)).tab?.url).toBe(post.url);
  expect(started).toHaveLength(1);
});

it("keeps what a form sends in its address", async () => {
  const get = { ...link, isForm: true, url: "https://other.test/a?pw=secret" };
  expect((await open(get)).tab?.url).toBe("https://other.test/a");
  expect(started[0].href).toBe(get.url);
  const isolated = await open({ ...get, isIsolated: true });
  expect(JSON.stringify(isolated)).not.toMatch(/secret/);
});

it("starts nothing from another site than the one of the page", async () => {
  const outcome = openForPage({ ...page, site: "https://shop.test" }, link);
  await flush();
  expect((await outcome).unopenedUrl).toBe(link.url);
  expect(started).toEqual([]);
});

it("gives an isolated page none of the rights of its site", async () => {
  const url = `${origin}/a`;
  const isolated = { ...link, url, isIsolated: true };
  expect(await open(isolated)).toEqual({
    note: expect.stringMatching(/nothing was opened/),
    unopenedUrl: url,
  });
  expect((await open({ ...post, isIsolated: true })).tab).toBeUndefined();
  expect(tabs.create).not.toHaveBeenCalled();
});

it.each([
  [{ ...link, url: "about:blank" }, /empty tab.*allow them for this site/],
  [{ ...post, form: { ...post.form!, hasFiles: true } }, /with files/],
  // Firefox may have sent it to a tab that has this name
  [{ ...post, hasName: true }, /a tab that has a name/],
  [{ ...post, url: "https://denied.test/" }, /not done.*deny list/],
  [{ ...link, url: "http://other.test/" }, /not done.*only https/],
])("opens nothing for %j", async (newTab, note) => {
  expect(await open(newTab)).toEqual({ note: expect.stringMatching(note) });
  expect(tabs.create).not.toHaveBeenCalled();
});

describe("a tab that comes after the answer", () => {
  const url = `${origin}/late`;
  const sender = { id: runtime.id, tab: { id: 7, active: true }, frameId: 0 };
  const tell = (change: object = {}, newTab = { ...link, url }) =>
    listeners.message(
      { type: "blocked-tab", newTab },
      { ...sender, ...change }
    );

  it("is opened once, and told once", async () => {
    expectLateTab(7, page);
    tell();
    tell();
    await flush();
    expect(tabs.create).toHaveBeenCalledTimes(1);
    expect((await takeLateTabs(7)).map(({ tab }) => tab?.url)).toEqual([url]);
    expect(await takeLateTabs(7)).toEqual([]);
  });

  it("stays behind when the user is at something else", async () => {
    expectLateTab(7, page);
    tell({ tab: { id: 7, active: false } });
    await flush();
    expect(tabs.create.mock.calls[0][0].active).toBe(false);
  });

  it.each([
    ["from another extension", { id: "other" }],
    ["from another tab", { tab: { id: 8, active: true } }],
    ["from another frame", { frameId: 4 }],
  ])("is refused %s", async (_name, change) => {
    expectLateTab(7, page);
    tell(change);
    await flush();
    expect(tabs.create).not.toHaveBeenCalled();
  });

  it.each<[string, () => void]>([
    ["no action did", () => forgetLateTabs(7)],
    ["it is too late", () => jest.setSystemTime(Date.now() + 6001)],
    ["another action came", () => expectLateTab(7)],
    ["the tab is not ours any more", () => removeOwnTab(7)],
  ])("is refused when nothing expects it: %s", async (_name, change) => {
    expectLateTab(7, page);
    change();
    tell();
    await flush();
    expect(tabs.create).not.toHaveBeenCalled();
  });

  it.each([7, undefined])(
    "is not opened when Firefox did it, from %s",
    async (openerTabId) => {
      expectLateTab(7, page);
      tell();
      listeners.created({ openerTabId });
      await flush();
      expect(tabs.create).not.toHaveBeenCalled();
      expect(await takeLateTabs(7)).toEqual([{}]);
    }
  );
});
