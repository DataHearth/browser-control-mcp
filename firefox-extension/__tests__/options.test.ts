import { readFileSync } from "node:fs";
import path from "node:path";
import { setStorage } from "./setup";

const html = readFileSync(path.join(__dirname, "../options.html"), "utf8");

async function openPermissionDialog(): Promise<string> {
  history.replaceState(null, "", "?requestUrl=https%3A%2F%2Fexample.com%2Fa");
  document.body.innerHTML = /<body[^>]*>(.*)<\/body>/s.exec(html)![1];
  jest.isolateModules(() => require("../options"));
  document.dispatchEvent(new Event("DOMContentLoaded"));
  await jest.advanceTimersByTimeAsync(10);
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
