import { createAgentCall } from "../agent-calls";
import { readPage } from "../page-reader";
import { mockBrowser, setStorage } from "./setup";

const { permissions, tabs } = mockBrowser;
const request = { cmd: "read-page", tabId: 3, filter: "all" } as const;
const snapshot = { url: "https://example.com:8443/a", tree: "main" };

beforeEach(() => {
  jest.clearAllMocks();
  tabs.get.mockResolvedValue({
    id: 3,
    url: "https://example.com:8443/a",
    favIconUrl: "https://example.com:8443/favicon.ico",
  });
  permissions.contains.mockResolvedValue(true);
  tabs.executeScript.mockImplementation(async (_tabId, { file }) => [
    file ? undefined : { ok: true, value: snapshot },
  ]);
});

it("injects the agent, then calls it for the origin that was checked", async () => {
  const search = { text: "Save", role: "button" };
  const searching = { ...request, ...search, cmd: "search-page" } as const;
  expect(await readPage({ ...searching, offset: 7 })).toEqual({
    ...snapshot,
    isFrame: false,
  });
  expect(permissions.contains).toHaveBeenCalledWith({
    origins: ["https://example.com/*"],
  });
  const [injection, call] = tabs.executeScript.mock.calls;
  expect(injection).toEqual([3, { file: "/dist/page-agent.js" }]);

  const readPageMock = jest.fn();
  (globalThis as any).browserControlPageAgent = { readPage: readPageMock };
  eval(call[1].code);
  delete (globalThis as any).browserControlPageAgent;
  expect(readPageMock).toHaveBeenCalledWith({
    expectedOrigin: "https://example.com:8443",
    filter: "all",
    ref: undefined,
    ...search,
    offset: 7,
    maxLength: 50000,
  });
});

describe("a frame", () => {
  const SITE = "https://pay.test";
  let origin: string | undefined;
  let found: object | undefined;
  // The scripts that ran, as "<frame> <method>"
  let calls: string[];

  beforeEach(() => {
    origin = SITE;
    found = { frameId: 40, url: `${SITE}/form` };
    calls = [];
    tabs.executeScript.mockImplementation(
      async (_tabId, { file, code, frameId = 0 }) => {
        const [, method = file ? "inject" : "origin"] =
          /PageAgent\.(\w+)\(/.exec(code ?? "") ?? [];
        calls.push(`${frameId} ${method}`);
        switch (method) {
          case "origin":
            if (origin === undefined) {
              throw new Error("Missing host permission for the tab or frames");
            }
            return [origin];
          case "findFrame":
            return [{ ok: true, value: found }];
          default:
            return [{ ok: true, value: snapshot }];
        }
      }
    );
  });

  const read = (ref = "abc-1") => readPage({ ...request, ref });

  it("is read by its reference in the page around it", async () => {
    expect((await read()).isFrame).toBe(true);
    expect(calls).toEqual([
      "0 inject",
      "0 findFrame",
      "40 origin",
      "40 inject",
      "40 readPage",
    ]);
    const [, { code, matchAboutBlank }] = tabs.executeScript.mock.lastCall!;
    expect(matchAboutBlank).toBe(true);
    expect(code).toContain(`"expectedOrigin":"${SITE}"`);
    expect(code).not.toContain("abc-1");
  });

  it("is found again by the references that it gave", async () => {
    found = undefined;
    expect((await read(`abc-1@${(40).toString(36)}`)).isFrame).toBe(true);
    expect(calls).toEqual([
      "40 origin",
      "40 inject",
      "40 findFrame",
      "40 readPage",
    ]);
  });

  it("needs the access to its own site, which the user is asked for", async () => {
    permissions.contains.mockImplementation(
      async ({ origins }) => origins[0] !== `${SITE}/*`
    );
    await expect(read()).rejects.toThrow(/not yet granted.*pay\.test/);
    expect(tabs.create).toHaveBeenCalledTimes(1);
    // Firefox says where it is, but the page around does not
    found = { frameId: 40 };
    await expect(read()).rejects.toThrow(/not yet granted.*pay\.test/);
    expect(calls).not.toContain("40 inject");
  });

  it("is not read on a domain of the deny list", async () => {
    setStorage({ domainDenyList: ["pay.test"] });
    await expect(read()).rejects.toThrow(/deny list/);
    expect(calls).not.toContain("40 origin");
    found = { frameId: 40, url: "https://example.com/redirects" };
    await expect(read()).rejects.toThrow(/deny list/);
    expect(calls).not.toContain("40 inject");
    expect(tabs.create).not.toHaveBeenCalled();
  });

  it.each([undefined, "null"])(
    "is not read when its site is %s",
    async (own) => {
      origin = own;
      await expect(read()).rejects.toThrow(/That frame cannot be read/);
      expect(calls).not.toContain("40 inject");
    }
  );
});

it("does not touch a page of the deny list", async () => {
  setStorage({ domainDenyList: ["example.com"] });
  await expect(readPage(request)).rejects.toThrow(/deny list/);
  expect(tabs.executeScript).not.toHaveBeenCalled();
});

it("does not touch a page without the user's permission", async () => {
  permissions.contains.mockResolvedValue(false);
  await expect(readPage(request)).rejects.toThrow(/not yet granted/);
  expect(tabs.executeScript).not.toHaveBeenCalled();
});

it("never asks for the permission of a wildcard", async () => {
  permissions.contains.mockResolvedValue(false);
  tabs.get.mockResolvedValue({ id: 3, url: "https://*.example.com/" });
  await expect(readPage(request)).rejects.toThrow(/must not contain "\*"/);
  expect(permissions.contains).not.toHaveBeenCalled();
  expect(tabs.create).not.toHaveBeenCalled();
});

it.each([
  [{ discarded: true }, /is unloaded/],
  [
    { favIconUrl: "chrome://global/skin/icons/info.svg" },
    /could not be loaded/,
  ],
])("says why the page of a tab with %j cannot be read", async (tab, error) => {
  permissions.contains.mockResolvedValue(false);
  tabs.get.mockResolvedValue({ id: 3, url: "https://example.com/", ...tab });
  await expect(readPage(request)).rejects.toThrow(error);
  expect(tabs.create).not.toHaveBeenCalled();
  expect(tabs.executeScript).not.toHaveBeenCalled();
});

it("does not ask for access to an error page whose icon is not there yet", async () => {
  permissions.contains.mockResolvedValue(false);
  const tab = { id: 3, url: "https://example.com/" };
  const favIconUrl = "chrome://global/skin/icons/info.svg";
  tabs.get
    .mockResolvedValueOnce(tab)
    .mockResolvedValueOnce(tab)
    .mockResolvedValue({ ...tab, favIconUrl });
  await expect(readPage(request)).rejects.toThrow(/could not be loaded/);
  expect(tabs.create).not.toHaveBeenCalled();
});

it("passes on the errors of the agent", async () => {
  tabs.executeScript.mockResolvedValue([{ ok: false, error: "Stale" }]);
  await expect(readPage(request)).rejects.toThrow("Stale");
});

it("explains that the page changed when the agent is gone", async () => {
  tabs.executeScript.mockResolvedValue([undefined]);
  await expect(readPage(request)).rejects.toThrow(/read the page again/);
});

it("gives a call up once its deadline is over", () => {
  const scroll = jest.fn(() => "scrolled");
  (globalThis as any).browserControlPageAgent = { scroll };
  expect(eval(createAgentCall("scroll", {}, Date.now() - 1))).toBeNull();
  expect(scroll).not.toHaveBeenCalled();
  expect(eval(createAgentCall("scroll", {}, Date.now() + 60000))).toBe(
    "scrolled"
  );
  delete (globalThis as any).browserControlPageAgent;
});

it("keeps the argument of a call from being read as code", () => {
  const ref = "\"'`\\\u2028\u2029</script>${alert(1)}\n";
  const code = createAgentCall("readPage", { ref });
  expect(code).not.toMatch(/[\u2028\u2029\n]/);

  const readPageMock = jest.fn();
  (globalThis as any).browserControlPageAgent = { readPage: readPageMock };
  eval(code);
  delete (globalThis as any).browserControlPageAgent;
  expect(readPageMock).toHaveBeenCalledWith({ ref });
});
