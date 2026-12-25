import { takeBlockedPopup, watchPopups } from "../page-popups";

// Firefox shows the page its own functions through these
const page = { open: jest.fn((..._: unknown[]): unknown => null) };
const native = page.open;

beforeAll(() => {
  Object.assign(globalThis, { exportFunction: (method: object) => method });
  Object.assign(window, { wrappedJSObject: page });
});

afterEach(() => {
  takeBlockedPopup();
  native.mockReset().mockReturnValue(null);
});

it("tells the last address that Firefox blocked, once", () => {
  watchPopups();
  expect(page.open("/a", "_blank", "noopener")).toBeNull();
  page.open(new URL("https://a.test/b"));
  expect(native).toHaveBeenCalledWith("/a", "_blank", "noopener");
  expect(takeBlockedPopup()).toBe("https://a.test/b");
  expect(takeBlockedPopup()).toBeUndefined();
});

it.each([
  ["/a", `${location.origin}/a`],
  ["", "about:blank"],
  [undefined, "about:blank"],
  [{ toString: () => fail("The code of the page ran") }, "about:blank"],
])("understands %p", (address, url) => {
  watchPopups();
  page.open(address);
  expect(takeBlockedPopup()).toBe(url);
});

it("says nothing of what Firefox opened, and gives it to the page", () => {
  const opened = {};
  native.mockReturnValue(opened);
  watchPopups();
  expect(page.open("/a")).toBe(opened);
  expect(takeBlockedPopup()).toBeUndefined();
});

it("keeps the method that the page put there in the meantime", () => {
  watchPopups();
  const own = jest.fn();
  page.open = own;
  takeBlockedPopup();
  expect(page.open).toBe(own);
  page.open = native;
});

it("gives its method back to the page, whatever it kept", () => {
  watchPopups();
  const kept = page.open;
  expect(kept).not.toBe(native);
  takeBlockedPopup();
  expect(page.open).toBe(native);
  kept("/late");
  expect(takeBlockedPopup()).toBeUndefined();
});
