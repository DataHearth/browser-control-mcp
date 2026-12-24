import { navigateTab, openTab } from "../navigation";
import { addOwnTab, isOwnTab, removeOwnTab } from "../own-tabs";
import { mockBrowser, setStorage } from "./setup";

const TAB_ID = 7;
const { tabs, windows } = mockBrowser;

type Listener = (...args: any[]) => void;

let updateListeners: Set<Listener>;
let removeListeners: Set<Listener>;
let tab: {
  id: number;
  url: string;
  title: string;
  status: string;
  favIconUrl?: string;
};

function emit(change: { status?: string; url?: string }) {
  Object.assign(tab, change);
  updateListeners.forEach((listener) => listener(TAB_ID, change, tab));
}

function emitRemoved(tabId: number) {
  removeListeners.forEach((listener) => listener(tabId));
}

// What Firefox emits for a document that loads
function load(url: string, title: string) {
  emit({ status: "loading" });
  emit({ status: "loading", url });
  tab.title = title;
  emit({ status: "complete" });
}

function expectNoListener() {
  expect(updateListeners.size + removeListeners.size).toBe(0);
  expect(jest.getTimerCount()).toBe(0);
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  updateListeners = new Set();
  removeListeners = new Set();
  for (const [event, listeners] of [
    [tabs.onUpdated, updateListeners],
    [tabs.onRemoved, removeListeners],
  ] as const) {
    event.addListener.mockImplementation((listener) => listeners.add(listener));
    event.removeListener.mockImplementation((listener) =>
      listeners.delete(listener)
    );
  }
  tab = {
    id: TAB_ID,
    url: "https://example.com/",
    title: "Start",
    status: "complete",
    favIconUrl: "https://example.com/favicon.ico",
  };
  tabs.get.mockReset().mockImplementation(async () => ({ ...tab }));
  tabs.update.mockReset().mockResolvedValue(undefined);
  tabs.goBack.mockReset().mockResolvedValue(undefined);
  tabs.goForward.mockReset().mockResolvedValue(undefined);
  tabs.reload.mockReset().mockResolvedValue(undefined);
  addOwnTab(TAB_ID);
});

afterEach(() => {
  removeOwnTab(TAB_ID);
  tabs.onUpdated.addListener.mockReset();
  tabs.onRemoved.addListener.mockReset();
  tabs.get.mockReset();
  tabs.update.mockReset();
  jest.useRealTimers();
});

const goto = (url = "https://example.com/next") =>
  navigateTab({ cmd: "navigate-tab", tabId: TAB_ID, action: "goto", url });
const back = () =>
  navigateTab({ cmd: "navigate-tab", tabId: TAB_ID, action: "back" });

describe("openTab", () => {
  beforeEach(() => {
    tabs.create.mockReset().mockResolvedValue({ id: 20 });
    windows.create.mockReset().mockResolvedValue({ tabs: [{ id: 21 }] });
  });

  afterEach(() => [20, 21].forEach(removeOwnTab));

  it("makes the tab an own tab, until it closes", async () => {
    const request = { cmd: "open-tab", url: "https://example.com/" } as const;
    expect(await openTab(request)).toBe(20);
    expect(isOwnTab(20)).toBe(true);
    expect(windows.create).not.toHaveBeenCalled();
    removeOwnTab(20);
    expect(isOwnTab(20)).toBe(false);
  });

  it("opens a window of the requested size, whose tab is an own tab", async () => {
    const url = "https://example.com/";
    const size = { width: 800, height: 600 };
    expect(
      await openTab({ cmd: "open-tab", url, newWindow: true, ...size })
    ).toBe(21);
    expect(windows.create).toHaveBeenCalledWith({ url, ...size });
    expect(tabs.create).not.toHaveBeenCalled();
    expect(isOwnTab(21)).toBe(true);
  });

  it("applies the URL policy to new windows too", async () => {
    const url = "http://example.com/";
    await expect(
      openTab({ cmd: "open-tab", url, newWindow: true })
    ).rejects.toThrow(/Invalid URL/);
    expect(windows.create).not.toHaveBeenCalled();
  });

  it("refuses a size without a new window", async () => {
    const url = "https://example.com/";
    await expect(openTab({ cmd: "open-tab", url, width: 800 })).rejects.toThrow(
      /newWindow/
    );
    expect(tabs.create).not.toHaveBeenCalled();
  });
});

describe("navigateTab", () => {
  it.each(["goto", "back", "forward", "reload"] as const)(
    "refuses to %s in a tab that the server did not open",
    async (action) => {
      const url = action === "goto" ? "https://example.com/" : undefined;
      await expect(
        navigateTab({ cmd: "navigate-tab", tabId: 1, action, url })
      ).rejects.toThrow(/open-browser-tab/);
      for (const call of ["update", "goBack", "goForward", "reload"] as const) {
        expect(tabs[call]).not.toHaveBeenCalled();
      }
    }
  );

  it("applies the URL policy", async () => {
    setStorage({ domainDenyList: ["denied.com"] });
    await expect(goto("http://example.com")).rejects.toThrow(/Invalid URL/);
    await expect(goto("https://denied.com")).rejects.toThrow(/deny list/);
    expect(tabs.update).not.toHaveBeenCalled();
  });

  it("requires a URL to go to, and refuses it for the other actions", async () => {
    const request = { cmd: "navigate-tab", tabId: TAB_ID } as const;
    await expect(navigateTab({ ...request, action: "goto" })).rejects.toThrow(
      /needs a URL/
    );
    await expect(
      navigateTab({ ...request, action: "reload", url: "https://example.com" })
    ).rejects.toThrow(/takes no URL/);
    expect(tabs.reload).not.toHaveBeenCalled();
  });

  it("listens before it navigates, and gives the final page", async () => {
    tabs.update.mockImplementation(async () => {
      load("https://example.com/redirected", "Redirected");
    });
    const result = goto();
    await jest.advanceTimersByTimeAsync(250);
    expect(await result).toEqual({
      tabId: TAB_ID,
      url: "https://example.com/redirected",
      title: "Redirected",
      hasMoved: true,
      isComplete: true,
      isErrorPage: false,
    });
    expect(tabs.update).toHaveBeenCalledWith(TAB_ID, {
      url: "https://example.com/next",
    });
    expectNoListener();
  });

  it("follows a page that redirects once loaded", async () => {
    const result = goto();
    await jest.advanceTimersByTimeAsync(10);
    load("https://example.com/next", "First");
    await jest.advanceTimersByTimeAsync(100);
    emit({ status: "loading" });
    await jest.advanceTimersByTimeAsync(5000);
    load("https://example.com/second", "Second");
    await jest.advanceTimersByTimeAsync(250);
    expect(await result).toMatchObject({ title: "Second", isComplete: true });
  });

  it("is not misled by the end of the load that it interrupts", async () => {
    const result = goto();
    await jest.advanceTimersByTimeAsync(5);
    emit({ status: "complete" });
    emit({ status: "loading" });
    await jest.advanceTimersByTimeAsync(3000);
    load("https://example.com/next", "Next");
    await jest.advanceTimersByTimeAsync(250);
    expect(await result).toMatchObject({ title: "Next", hasMoved: true });
  });

  it("ends on a navigation within the document, which never loads", async () => {
    tabs.goBack.mockImplementation(async () => {
      emit({ status: "complete", url: "https://example.com/#a" });
    });
    const result = back();
    await jest.advanceTimersByTimeAsync(250);
    expect(await result).toMatchObject({
      url: "https://example.com/#a",
      hasMoved: true,
      isComplete: true,
    });
  });

  it("does not wait for a page to stop updating its URL", async () => {
    const result = goto();
    await jest.advanceTimersByTimeAsync(5);
    load("https://example.com/next", "Player");
    for (let time = 1; time <= 2; time++) {
      await jest.advanceTimersByTimeAsync(125);
      emit({ status: "complete", url: `https://example.com/next?t=${time}` });
    }
    expect(await result).toMatchObject({ title: "Player", isComplete: true });
    expectNoListener();
  });

  it("tells an error page of Firefox from the page that was asked for", async () => {
    const result = goto();
    await jest.advanceTimersByTimeAsync(5);
    load("https://example.com/next", "Problem loading page");
    tab.favIconUrl = "chrome://global/skin/icons/info.svg";
    await jest.advanceTimersByTimeAsync(250);
    expect(await result).toMatchObject({ isErrorPage: true });
  });

  it("waits for the icon of an error page, which comes after its load", async () => {
    delete tab.favIconUrl;
    const result = goto();
    await jest.advanceTimersByTimeAsync(5);
    emit({ status: "loading" });
    emit({ status: "complete" });
    emit({ status: "complete", url: "https://example.com/next" });
    await jest.advanceTimersByTimeAsync(600);
    tab.favIconUrl = "chrome://global/skin/icons/info.svg";
    await jest.advanceTimersByTimeAsync(50);
    expect(await result).toMatchObject({ isErrorPage: true });
    expectNoListener();
  });

  it("stops waiting for the icon of a page that has none", async () => {
    delete tab.favIconUrl;
    tabs.goBack.mockImplementation(async () => {
      emit({ status: "complete", url: "https://example.com/#a" });
    });
    const result = back();
    await jest.advanceTimersByTimeAsync(2000);
    expect(await result).toMatchObject({ hasMoved: true, isErrorPage: false });
    expectNoListener();
  });

  it("does not wait for the icon of an ordinary page", async () => {
    delete tab.favIconUrl;
    const result = goto();
    await jest.advanceTimersByTimeAsync(5);
    load("https://example.com/next", "Next");
    await jest.advanceTimersByTimeAsync(250);
    expect(await result).toMatchObject({ title: "Next", isErrorPage: false });
  });

  it("does not wait long when there is no history entry", async () => {
    const result = back();
    await jest.advanceTimersByTimeAsync(1000);
    expect(await result).toMatchObject({
      url: "https://example.com/",
      hasMoved: false,
      isComplete: true,
    });
    expectNoListener();
  });

  it("tells that an answer without a page did not move the tab", async () => {
    const result = goto();
    await jest.advanceTimersByTimeAsync(5);
    emit({ status: "loading" });
    emit({ status: "complete" });
    await jest.advanceTimersByTimeAsync(250);
    expect(await result).toMatchObject({ hasMoved: false, isComplete: true });
  });

  it("answers after 20 seconds for a page that does not finish loading", async () => {
    const result = goto();
    await jest.advanceTimersByTimeAsync(5);
    emit({ status: "loading" });
    emit({ status: "loading", url: "https://example.com/next" });
    const onSettled = jest.fn();
    result.then(onSettled);
    await jest.advanceTimersByTimeAsync(19994);
    expect(onSettled).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(await result).toMatchObject({
      url: "https://example.com/next",
      hasMoved: true,
      isComplete: false,
    });
    expectNoListener();
  });

  it.each([true, false])(
    "returns nothing about a page of the deny list (loaded: %s)",
    async (isLoaded) => {
      setStorage({ domainDenyList: ["denied.com"] });
      const result = goto().then(
        () => fail("not refused"),
        (error: Error) => error.message
      );
      await jest.advanceTimersByTimeAsync(5);
      emit({ status: "loading", url: "https://www.denied.com/private-path" });
      tab.title = "Private title";
      if (isLoaded) {
        emit({ status: "complete" });
      }
      await jest.advanceTimersByTimeAsync(20000);
      expect(await result).toMatch(/deny list/);
      expect(await result).not.toMatch(/private/i);
      expectNoListener();
    }
  );

  it("fails at once when the tab closes", async () => {
    const result = goto();
    const refused = expect(result).rejects.toThrow(/was closed/);
    await jest.advanceTimersByTimeAsync(5);
    emitRemoved(TAB_ID + 1);
    expect(removeListeners.size).toBe(1);
    emitRemoved(TAB_ID);
    await refused;
    expectNoListener();
  });

  it("stops listening when Firefox refuses to navigate", async () => {
    tabs.reload.mockRejectedValue(new Error("Invalid tab ID: 7"));
    await expect(
      navigateTab({ cmd: "navigate-tab", tabId: TAB_ID, action: "reload" })
    ).rejects.toThrow("Invalid tab ID: 7");
    expectNoListener();
  });
});
