import { createAgentCall, readPage } from "../page-reader";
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
  const search = { ref: "abc-1", text: "Save", role: "button" };
  const searching = { ...request, ...search, cmd: "search-page" } as const;
  expect(await readPage({ ...searching, offset: 7 })).toEqual(snapshot);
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
    ...search,
    offset: 7,
    maxLength: 50000,
  });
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
  await expect(readPage(request)).rejects.toThrow(/try again/);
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
