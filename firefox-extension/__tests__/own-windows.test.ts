import { addOwnTab, removeOwnTab } from "../own-tabs";
import { resizeWindow } from "../own-windows";
import { mockBrowser } from "./setup";

const { tabs, windows } = mockBrowser;
const request = {
  cmd: "resize-window",
  tabId: 1,
  width: 800,
  height: 600,
} as const;

beforeEach(() => {
  jest.clearAllMocks();
  addOwnTab(1);
  addOwnTab(2);
  tabs.get.mockResolvedValue({ id: 1, windowId: 5 });
  tabs.query.mockResolvedValue([{ id: 1 }, { id: 2 }]);
  windows.update.mockResolvedValue({ width: 800, height: 600 });
  windows.get.mockResolvedValue({ width: 800, height: 580 });
});

afterEach(() => [1, 2].forEach(removeOwnTab));

it("resizes a window of own tabs, and gives the size that it got", async () => {
  expect(await resizeWindow(request)).toEqual({ width: 800, height: 580 });
  expect(tabs.query).toHaveBeenCalledWith({ windowId: 5 });
  expect(windows.update).toHaveBeenCalledWith(5, {
    state: "normal",
    width: 800,
    height: 600,
  });
});

it.each([1, 2])(
  "refuses a window where tab %i is one of the user's",
  async (id) => {
    removeOwnTab(id);
    await expect(resizeWindow(request)).rejects.toThrow(/newWindow/);
    expect(windows.update).not.toHaveBeenCalled();
  }
);
