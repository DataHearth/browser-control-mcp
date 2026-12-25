import { readFileSync } from "node:fs";
import path from "node:path";
import { mockBrowser, readStorage, setStorage } from "./setup";

const html = readFileSync(path.join(__dirname, "../options.html"), "utf8");

async function openPage(query: string): Promise<void> {
  history.replaceState(null, "", `/options.html${query}`);
  document.body.innerHTML = /<body[^>]*>(.*)<\/body>/s.exec(html)![1];
  jest.isolateModules(() => require("../options"));
  document.dispatchEvent(new Event("DOMContentLoaded"));
  await jest.advanceTimersByTimeAsync(10);
}

async function openPermissionDialog(): Promise<string> {
  await openPage("?requestUrl=https%3A%2F%2Fexample.com%2Fa");
  const modal = document.getElementById("permission-modal")!;
  expect(modal.classList.contains("hidden")).toBe(false);
  return document.getElementById("permission-text")!.textContent!;
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it("tells what a permission allows, with the tools that act on pages", async () => {
  const readOnly = await openPermissionDialog();
  expect(readOnly).toMatch(/can read their text/);
  expect(readOnly).not.toMatch(/act on/);

  setStorage({ "toolEnabled:scroll-page": true });
  const text = await openPermissionDialog();
  expect(text).toContain(readOnly);
  expect(text).toMatch(/act on these pages, in the tabs it opened/);
  expect(text).toMatch(/turned on: Scroll Page\.$/);
});

it("tells what the debugging tools read, once they are on", async () => {
  expect(await openPermissionDialog()).not.toMatch(/console/);

  setStorage({ "toolEnabled:read-tab-console": true });
  const text = await openPermissionDialog();
  expect(text).toMatch(/console messages and network requests/);
  expect(text).toMatch(/turned on: Read Tab Console\. Not every secret/);
  expect(text).not.toMatch(/act on these pages/);
});

describe("a tool that needs a permission of Firefox", () => {
  const { request } = mockBrowser.permissions;

  async function click(toolId: string): Promise<HTMLInputElement> {
    const checkbox = document.querySelector<HTMLInputElement>(
      `[data-tool-id="${toolId}"]`
    )!;
    checkbox.click();
    await jest.advanceTimersByTimeAsync(10);
    return checkbox;
  }

  beforeEach(async () => {
    request.mockReset();
    await openPage("");
  });

  it.each([
    ["read-tab-requests", ["webRequest"]],
    ["read-request-body", ["webRequest", "webRequestBlocking"]],
  ])("%s asks for it when it is turned on", async (toolId, permissions) => {
    request.mockResolvedValue(true);
    expect((await click(toolId)).checked).toBe(true);
    expect(request).toHaveBeenCalledWith({ permissions });
    expect(await readStorage()).toEqual({ [`toolEnabled:${toolId}`]: true });

    request.mockClear();
    await click(toolId);
    expect(request).not.toHaveBeenCalled();
    expect(await readStorage()).toEqual({ [`toolEnabled:${toolId}`]: false });
  });

  it("stays off when the user refuses", async () => {
    request.mockResolvedValue(false);
    expect((await click("read-tab-requests")).checked).toBe(false);
    expect(await readStorage()).toEqual({});
  });

  it("is the only one to ask", async () => {
    await click("read-tab-console");
    expect(request).not.toHaveBeenCalled();
    expect(await readStorage()).toEqual({
      "toolEnabled:read-tab-console": true,
    });
  });
});
