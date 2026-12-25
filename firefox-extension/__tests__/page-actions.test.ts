import type { ServerMessage } from "@browser-control-mcp/common";
import type { WebsocketClient } from "../client";
import { getAuditLog } from "../extension-config";
import { MessageHandler } from "../message-handler";
import { followLateTabs } from "../new-tabs";
import { addOwnTab, isOwnTab, removeOwnTab } from "../own-tabs";
import { mockBrowser, setStorage } from "./setup";

const TAB_ID = 7;
const URL_OF_PAGE = "https://example.com:8443/shop";
const { permissions, runtime, tabs } = mockBrowser;

type Listener = (...args: any[]) => void;
type Answer = object | null | undefined | Promise<object>;

const TOOLS = [
  "click-page-element",
  "hover-page-element",
  "drag-page-element",
  "type-in-page-element",
  "select-page-options",
  "press-page-key",
  "upload-page-files",
  "scroll-page",
];
const ENABLED = Object.fromEntries(
  TOOLS.map((tool) => [`toolEnabled:${tool}`, true])
);

const click = {
  cmd: "click-element",
  tabId: TAB_ID,
  target: { ref: "a-1" },
  button: "left",
  count: 1,
} as const;
const hover = {
  cmd: "hover-element",
  tabId: TAB_ID,
  target: { x: 5, y: 6 },
} as const;
const drag = {
  cmd: "drag-element",
  tabId: TAB_ID,
  from: { ref: "a-1" },
  to: { x: 5, y: 6 },
} as const;
const type = {
  cmd: "type-text",
  tabId: TAB_ID,
  ref: "a-1",
  text: "My text",
  mode: "replace",
} as const;
const insert = {
  cmd: "insert-text",
  tabId: TAB_ID,
  ref: "a-1",
  text: "My text",
} as const;
const select = {
  cmd: "select-options" as const,
  tabId: TAB_ID,
  ref: "a-1",
  options: ["One"],
} satisfies ServerMessage;
const press = {
  cmd: "press-key" as const,
  tabId: TAB_ID,
  key: "Enter",
  modifiers: ["shift"],
  repeat: 2,
} satisfies ServerMessage;
const scroll = { cmd: "scroll-page", tabId: TAB_ID } as const;
const FILE = { name: "a.txt", type: "text/plain", lastModified: 5 };
const upload = {
  cmd: "upload-files" as const,
  tabId: TAB_ID,
  ref: "a-1",
  files: [{ ...FILE, data: "My text" }],
} satisfies ServerMessage;
const checkUpload = {
  cmd: "check-upload" as const,
  tabId: TAB_ID,
  ref: "a-1",
  files: [FILE],
} satisfies ServerMessage;
const REQUESTS = [
  click,
  hover,
  drag,
  type,
  insert,
  select,
  press,
  upload,
  scroll,
  checkUpload,
].map((request): [string, ServerMessage] => [request.cmd, request]);

let listeners: Record<"onCreated" | "onUpdated" | "onRemoved", Set<Listener>>;
let openTabs: Map<number, Record<string, any>>;
let agent: Record<string, jest.Mock<Answer, [any]>>;
let hasAgent: boolean;
let sent: any[];

function emit(change: { status?: string; url?: string; title?: string }) {
  Object.assign(openTabs.get(TAB_ID)!, change);
  listeners.onUpdated.forEach((listener) => listener(TAB_ID, change));
}

function load(url: string, title: string) {
  emit({ status: "loading" });
  emit({ status: "loading", url, title });
  emit({ status: "complete" });
}

function openFrom(openerTabId: number | undefined, id: number, url: string) {
  openTabs.set(id, { id, url, openerTabId });
  listeners.onCreated.forEach((listener) =>
    listener({ id, url: "about:blank", openerTabId })
  );
}

const ok = (value: object) => ({ ok: true, value });

// Goes through the message handler, as the commands of the server do
function send(request: ServerMessage): Promise<any> {
  const client = {
    sendResourceToServer: async (message: any) => sent.push(message),
  } as unknown as WebsocketClient;
  return new MessageHandler(client)
    .handleDecodedMessage({ ...request, correlationId: "id" })
    .then(() => sent.at(-1));
}

async function sendAndWait(request: ServerMessage, time = 300) {
  const answer = send(request);
  answer.catch(() => {});
  await jest.advanceTimersByTimeAsync(time);
  return answer;
}

function expectPageUntouched() {
  expect(tabs.executeScript).not.toHaveBeenCalled();
}

function expectNothingLeft() {
  for (const set of Object.values(listeners)) {
    expect(set.size).toBe(0);
  }
  expect(jest.getTimerCount()).toBe(0);
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  setStorage({ ...ENABLED });
  sent = [];
  hasAgent = true;
  listeners = {
    onCreated: new Set(),
    onUpdated: new Set(),
    onRemoved: new Set(),
  };
  for (const [name, set] of Object.entries(listeners)) {
    const event = tabs[name as keyof typeof listeners];
    event.addListener.mockImplementation((listener) => set.add(listener));
    event.removeListener.mockImplementation((listener) => set.delete(listener));
  }
  const tab = {
    id: TAB_ID,
    url: URL_OF_PAGE,
    title: "Shop",
    status: "complete",
    favIconUrl: "https://example.com:8443/favicon.ico",
  };
  openTabs = new Map([[TAB_ID, tab]]);
  tabs.get.mockReset().mockImplementation(async (id) => {
    if (!openTabs.has(id)) {
      throw new Error(`Invalid tab ID: ${id}`);
    }
    return { ...openTabs.get(id) };
  });
  permissions.contains.mockReset().mockResolvedValue(true);
  agent = {
    inspectTarget: jest.fn((_) => ok({ ref: "b-2", element: 'button "Buy"' })),
    click: jest.fn((_) => ok({ element: 'button "Bought"' })),
    hover: jest.fn((_) => ok({ element: "menuitem" })),
    drag: jest.fn((_) => ok({ element: "listitem" })),
    typeText: jest.fn((_) => ok({ element: "textbox", note: "A note" })),
    selectOptions: jest.fn((_) => ok({ element: "listbox" })),
    pressKey: jest.fn((_) => ok({ element: "button" })),
    checkUpload: jest.fn((_) => ok({ ref: "a-1", element: "file" })),
    upload: jest.fn((_) => ok({ element: "file filled" })),
    describeElement: jest.fn((_) => ok({})),
    findParent: jest.fn((_) => ok({ frameId: 0 })),
    frameAt: jest.fn((_) => ({ ok: true })),
    placeFrame: jest.fn((_) => ok({ points: [], forbidden: [] })),
    scroll: jest.fn((_) =>
      ok({ scrollX: 0, scrollY: 5, maxScrollX: 0, maxScrollY: 9 })
    ),
  };
  tabs.executeScript
    .mockReset()
    .mockImplementation(async (tabId, { file, code }) => {
      // A new tab, from which the load starts: see new-tabs.test.ts
      if (tabId === 30) {
        const { url } = tabs.create.mock.lastCall![0];
        return [code.includes("replaceState") || new URL(url).origin];
      }
      if (file) {
        return [undefined];
      }
      (globalThis as any).browserControlPageAgent = hasAgent
        ? agent
        : undefined;
      try {
        return [await eval(code)];
      } finally {
        delete (globalThis as any).browserControlPageAgent;
      }
    });
  addOwnTab(TAB_ID);
});

afterEach(() => {
  [...openTabs.keys()].forEach(removeOwnTab);
  for (const name of ["onCreated", "onUpdated", "onRemoved"] as const) {
    tabs[name].addListener.mockReset();
  }
  tabs.get.mockReset();
  tabs.executeScript.mockReset();
  jest.useRealTimers();
});

describe.each(REQUESTS)("%s", (_cmd, request) => {
  it("is refused until the user turns it on", async () => {
    setStorage({});
    await expect(send(request)).rejects.toThrow(
      /disabled in extension settings.*The user can turn on/
    );
    expect(tabs.get).not.toHaveBeenCalled();
    expect(await getAuditLog()).toEqual([]);
    expectPageUntouched();
  });

  it("is refused in a tab that the server did not open", async () => {
    removeOwnTab(TAB_ID);
    permissions.contains.mockResolvedValue(false);
    await expect(send(request)).rejects.toThrow(/open-browser-tab/);
    expect(permissions.contains).not.toHaveBeenCalled();
    expectPageUntouched();
  });

  it("is refused on a domain of the deny list", async () => {
    setStorage({ ...ENABLED, domainDenyList: ["example.com"] });
    await expect(send(request)).rejects.toThrow(/deny list/);
    expectPageUntouched();
  });

  it("is refused without the user's permission for the site", async () => {
    permissions.contains.mockResolvedValue(false);
    await expect(send(request)).rejects.toThrow(/not yet granted/);
    expectPageUntouched();
  });

  it("tells the agent the origin that was checked, and is in the audit log", async () => {
    await sendAndWait(request);
    const calls = Object.values(agent).flatMap(({ mock }) => mock.calls);
    expect(calls.length).toBeGreaterThan(0);
    for (const [options] of calls) {
      expect(options.expectedOrigin).toBe("https://example.com:8443");
    }
    const log = await getAuditLog();
    expect(log).toHaveLength(request.cmd === "check-upload" ? 0 : 1);
    if (log.length > 0) {
      expect(log[0]).toMatchObject({ command: request.cmd, url: URL_OF_PAGE });
      expect(JSON.stringify(log)).not.toMatch(/My text|a\.txt/);
    }
    expectNothingLeft();
  });

  it("does nothing when each step takes long, before the server gives up", async () => {
    const run = tabs.executeScript.getMockImplementation()!;
    tabs.executeScript.mockImplementation(async (tabId, details) => {
      await new Promise((resolve) => setTimeout(resolve, 9000));
      return run(tabId, details);
    });
    const start = Date.now();
    const answer = send(request);
    const end = answer.then(
      () => Date.now() - start,
      () => Date.now() - start
    );
    await jest.advanceTimersByTimeAsync(60000);
    // ACTION_RESPONSE_TIMEOUT_MS of the server is 32000
    expect(await end).toBeLessThan(24000);
    // These need two answers of the page before they act, or one to scroll
    if (
      [
        "click-element",
        "press-key",
        "check-upload",
        "upload-files",
        "scroll-page",
      ].includes(request.cmd)
    ) {
      expect(await end).toBe(10000);
      await expect(answer).rejects.toThrow(/nothing was done/);
      for (const method of ["click", "pressKey", "upload", "scroll"]) {
        expect(agent[method]).not.toHaveBeenCalled();
      }
    }
    expectNothingLeft();
  });

  it("says that nothing was done when another page came first", async () => {
    hasAgent = false;
    await expect(sendAndWait(request)).rejects.toThrow(/nothing was done/);
    expectNothingLeft();
  });

  it("does nothing once the page answers too late", async () => {
    let inject = (_: unknown[]) => {};
    tabs.executeScript.mockImplementationOnce(
      () => new Promise((resolve) => (inject = resolve))
    );
    const refused = expect(sendAndWait(request, 10000)).rejects.toThrow(
      /did not answer within 10 seconds, so nothing was done/
    );
    await refused;
    inject([undefined]);
    await jest.advanceTimersByTimeAsync(1000);
    expect(tabs.executeScript).toHaveBeenCalledTimes(1);
    expectNothingLeft();
  });
});

describe("the target of an activation", () => {
  const target = (targetUrl: string) =>
    agent.inspectTarget.mockReturnValue(
      ok({ ref: "b-2", element: "link", targetUrl })
    );

  it.each([
    ["http://example.com/", /only https/],
    ["mailto:me@example.com", /only https/],
    ["file:///etc/passwd", /only https/],
    ["https://user:password@example.com/", /user name or password/],
    ["https://www.denied.com/", /deny list/],
  ])("must not be %s", async (url, error) => {
    setStorage({ ...ENABLED, domainDenyList: ["denied.com"] });
    target(url);
    for (const request of [
      click,
      { ...click, target: { x: 5, y: 6 } },
      { ...click, count: 2 } as const,
      press,
    ]) {
      await expect(send(request)).rejects.toThrow(error);
    }
    expect(agent.inspectTarget).toHaveBeenCalledTimes(4);
    expect(agent.click).not.toHaveBeenCalled();
    expect(agent.pressKey).not.toHaveBeenCalled();
  });

  it("is given to the agent, with the element that was checked", async () => {
    target("https://example.com/next");
    const expected = {
      expectedOrigin: "https://example.com:8443",
      expectedTargetUrl: "https://example.com/next",
    };
    for (const { target, button, count } of [
      click,
      { target: { x: 5, y: 6 }, button: "left", count: 2 },
      { target: { x: 5, y: 6 }, button: "right", count: 1 },
    ] as const) {
      await sendAndWait({ ...click, target, button, count });
      expect(agent.inspectTarget).toHaveBeenLastCalledWith({
        expectedOrigin: expected.expectedOrigin,
        target,
        button,
      });
      expect(agent.click).toHaveBeenLastCalledWith({
        ...expected,
        target,
        button,
        count,
        modifiers: [],
        expectedRef: "b-2",
      });
    }

    await sendAndWait({ ...press, ref: "a-2" });
    const options = {
      expectedOrigin: expected.expectedOrigin,
      ref: "a-2",
      press: { key: "Enter", modifiers: ["shift"], repeat: 2 },
    };
    expect(agent.inspectTarget).toHaveBeenLastCalledWith(options);
    expect(agent.pressKey).toHaveBeenLastCalledWith({
      ...options,
      allowSecretFields: false,
      expectedTargetUrl: expected.expectedTargetUrl,
    });
  });

  it("is in the answer when no tab went there", async () => {
    target("https://example.com/next");
    expect(await sendAndWait(click)).toMatchObject({
      unopenedUrl: "https://example.com/next",
    });
    agent.click.mockImplementation(() => {
      load("https://example.com/next", "Next");
      return ok({ element: "link" });
    });
    expect((await sendAndWait(click)).unopenedUrl).toBeUndefined();
  });
});

describe("the effect of an action", () => {
  it("is awaited for a short time when nothing happens", async () => {
    const answer = send(click);
    await jest.advanceTimersByTimeAsync(299);
    expect(sent).toEqual([]);
    await jest.advanceTimersByTimeAsync(1);
    expect(await answer).toEqual({
      resource: "action-done",
      correlationId: "id",
      tabId: TAB_ID,
      element: 'button "Bought"',
      page: {
        url: URL_OF_PAGE,
        title: "Shop",
        hasMoved: false,
        isComplete: true,
        isErrorPage: false,
      },
      openedTabs: [],
    });
  });

  it("does not depend on an earlier load that does not end", async () => {
    openTabs.get(TAB_ID)!.status = "loading";
    expect(await sendAndWait(click)).toMatchObject({
      page: { hasMoved: false, isComplete: false },
    });
  });

  it("is followed until the page is there, from its first event", async () => {
    agent.click.mockImplementation(() => {
      emit({ status: "loading" });
      return ok({ element: "link" });
    });
    const answer = send(click);
    await jest.advanceTimersByTimeAsync(5000);
    expect(sent).toEqual([]);
    load("https://example.com/next", "Next");
    await jest.advanceTimersByTimeAsync(250);
    expect(await answer).toMatchObject({
      page: { title: "Next", hasMoved: true, isComplete: true },
    });
    expectNothingLeft();
  });

  it("is awaited for 10 seconds at most", async () => {
    agent.click.mockImplementation(() => {
      emit({ status: "loading" });
      return ok({ element: "link" });
    });
    expect(await sendAndWait(click, 10000)).toMatchObject({
      element: "link",
      page: { isComplete: false },
    });
    expectNothingLeft();
  });

  it("is an error without the title on a domain of the deny list", async () => {
    setStorage({ ...ENABLED, domainDenyList: ["denied.com"] });
    agent.click.mockImplementation(() => {
      load("https://denied.com/private", "Private title");
      return ok({ element: "button" });
    });
    const message = await sendAndWait(click).catch((error) => error.message);
    expect(message).toMatch(/deny list/);
    expect(message).not.toMatch(/private/i);
    expect(sent).toEqual([]);
  });

  it("is told as unknown when a dialog blocks the page", async () => {
    let close = (_: object) => {};
    agent.click.mockImplementation(() => {
      // The end of this change must not pass for the end of the action
      emit({ status: "complete", url: `${URL_OF_PAGE}#dialog` });
      return new Promise((resolve) => (close = resolve));
    });
    const answer = send(click);
    const refused = expect(answer).rejects.toThrow(/opened a dialog.*the user/);
    await jest.advanceTimersByTimeAsync(9999);
    expect(listeners.onUpdated.size).toBe(2);
    await jest.advanceTimersByTimeAsync(1);
    await refused;
    expectNothingLeft();
    close(ok({ element: "button" }));
    await jest.advanceTimersByTimeAsync(1000);
    expect(sent).toEqual([]);
  });

  it.each(["nothing", "an error"])(
    "is no failure when the page goes away and Firefox gives %s",
    async (result) => {
      const run = tabs.executeScript.getMockImplementation()!;
      tabs.executeScript.mockImplementation(async (tabId, details) => {
        if (!details.code?.includes('["click",')) {
          return run(tabId, details);
        }
        load("https://example.com/next", "Next");
        if (result === "nothing") {
          return [undefined];
        }
        throw new Error("Missing host permission for the tab");
      });
      expect(await sendAndWait(click)).toMatchObject({
        element: 'button "Buy"',
        note: expect.stringMatching(/went away/),
        page: { title: "Next" },
      });
    }
  );

  it("is a failure when Firefox refuses the script", async () => {
    const run = tabs.executeScript.getMockImplementation()!;
    tabs.executeScript.mockImplementation((tabId, details) =>
      details.code?.includes('["click",')
        ? Promise.reject(new Error("Missing host permission for the tab"))
        : run(tabId, details)
    );
    await expect(sendAndWait(click)).rejects.toThrow(/Missing host permission/);
  });

  it("is an error of the agent, passed on at once", async () => {
    agent.click.mockReturnValue({ ok: false, error: "Covered" });
    await expect(sendAndWait(click, 0)).rejects.toThrow("Covered");
    expectNothingLeft();
  });

  const closeTab = () => {
    openTabs.delete(TAB_ID);
    listeners.onRemoved.forEach((listener) => listener(TAB_ID));
  };

  it.each([
    ["before its page answers", 0],
    ["after its page answered", 100],
  ])("can be a closed tab, %s", async (_, delay) => {
    agent.click.mockImplementation(async () => {
      if (delay > 0) {
        setTimeout(closeTab, delay);
      } else {
        closeTab();
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      return ok({ ref: "a-1", element: "button" });
    });
    const answer = await sendAndWait(click, 150);
    expect(answer).toMatchObject({ element: "button", openedTabs: [] });
    expect(answer.page).toBeUndefined();
    await jest.advanceTimersByTimeAsync(1000);
    expectNothingLeft();
  });

  it.each(["nothing", "an error", "no answer"])(
    "is unknown when the tab closes and Firefox gives %s",
    async (result) => {
      const run = tabs.executeScript.getMockImplementation()!;
      tabs.executeScript.mockImplementation(async (tabId, details) => {
        if (!details.code?.includes('["click",')) {
          return run(tabId, details);
        }
        closeTab();
        if (result === "an error") {
          throw new Error("Invalid tab ID: 7");
        }
        return result === "nothing" ? [undefined] : new Promise(() => {});
      });
      await expect(sendAndWait(click, 1000)).rejects.toThrow(
        /was closed.*may have had its effect/
      );
      expectNothingLeft();
    }
  );

  describe("on the element", () => {
    beforeEach(() => {
      agent.click.mockImplementation(() =>
        ok({ ref: "a-1", element: "switch unchecked", note: "A note." })
      );
    });

    it("is described after the scripts of the page did their work", async () => {
      agent.describeElement.mockReturnValue(ok({ element: "switch checked" }));
      expect(await sendAndWait(click)).toMatchObject({
        element: "switch checked",
        note: "A note.",
      });
      expect(agent.describeElement).toHaveBeenCalledWith({
        expectedOrigin: "https://example.com:8443",
        ref: "a-1",
      });
    });

    it("tells that the element left the page", async () => {
      expect(await sendAndWait(click)).toMatchObject({
        element: "switch unchecked",
        note: "A note. That element is no longer in the page.",
      });
    });

    it.each([
      ["is another one", null],
      ["does not answer", new Promise<object>(() => {})],
    ])("is the one of the action when the page %s", async (_, result) => {
      agent.describeElement.mockReturnValue(result);
      expect(await sendAndWait(click, 1300)).toMatchObject({
        element: "switch unchecked",
        note: "A note.",
      });
      expectNothingLeft();
    });
  });
});

describe("tabs opened during an action", () => {
  it("become own tabs when the page opened them", async () => {
    setStorage({ ...ENABLED, domainDenyList: ["denied.com"] });
    agent.click.mockImplementation(() => {
      openFrom(TAB_ID, 20, "https://example.com/new");
      openFrom(TAB_ID, 21, "https://denied.com/private");
      openFrom(TAB_ID, 22, "about:blank");
      return ok({ element: "link" });
    });
    const { openedTabs } = await sendAndWait(click);
    expect(openedTabs).toEqual([
      { tabId: 20, url: "https://example.com/new", isDenied: false },
      { tabId: 21, url: undefined, isDenied: true },
      { tabId: 22, url: undefined, isDenied: false },
    ]);
    expect([20, 21, 22].every(isOwnTab)).toBe(true);
  });

  it("stay the user's when another tab opened them, or none", async () => {
    agent.click.mockImplementation(() => {
      openFrom(TAB_ID + 1, 20, "https://example.com/");
      openFrom(undefined, 21, "https://example.com/");
      return ok({ element: "link" });
    });
    expect((await sendAndWait(click)).openedTabs).toEqual([]);
    expect([20, 21].some(isOwnTab)).toBe(false);
  });

  it("stay the user's once the action is over", async () => {
    await sendAndWait(click);
    openFrom(TAB_ID, 20, "https://example.com/");
    expect(isOwnTab(20)).toBe(false);
  });
});

describe("a tab that Firefox did not let the page open", () => {
  const opener = {
    from: URL_OF_PAGE,
    isIsolated: false,
    hidesReferrer: false,
  };
  const newTab = { url: "https://other.test/a", isBackground: true, ...opener };

  beforeEach(() => {
    tabs.create.mockResolvedValue({ id: 30 });
    agent.click.mockReturnValue(ok({ ref: "a-1", element: "link", newTab }));
    agent.inspectTarget.mockReturnValue(
      ok({ ref: "b-2", element: "link", targetUrl: newTab.url })
    );
  });

  it("is opened next to it, and is an own tab", async () => {
    openTabs.get(TAB_ID)!.windowId = 3;
    const done = await sendAndWait(click);
    expect(tabs.create).toHaveBeenCalledWith({
      url: "https://example.com:8443/robots.txt",
      active: false,
      openerTabId: TAB_ID,
      windowId: 3,
    });
    expect(done.openedTabs).toEqual([
      { tabId: 30, url: "https://other.test/a", isDenied: false },
    ]);
    expect(done.unopenedUrl).toBeUndefined();
    expect(isOwnTab(30)).toBe(true);
    removeOwnTab(30);
  });

  it.each([
    [true, 20, 0],
    [true, TAB_ID, 1],
    [false, 20, 1],
  ])(
    "is not opened when the link went to a tab that has its name: %j, tab %j",
    async (hasName, loadingId, count) => {
      agent.click.mockImplementation(() => {
        for (const [listener] of tabs.onUpdated.addListener.mock.calls) {
          listener(loadingId, { status: "loading" }, { id: loadingId });
        }
        return ok({
          ref: "a-1",
          element: "link",
          newTab: { ...newTab, hasName },
        });
      });
      await sendAndWait(click, 20000);
      expect(tabs.create).toHaveBeenCalledTimes(count);
      removeOwnTab(30);
    }
  );

  it("is opened while the page still loads", async () => {
    openTabs.get(TAB_ID)!.status = "loading";
    const done = await sendAndWait(click);
    expect(done.openedTabs).toHaveLength(1);
    removeOwnTab(30);
  });

  it("is told by the next action when it comes after the answer", async () => {
    agent.click.mockReturnValue(ok({ ref: "a-1", element: "button" }));
    followLateTabs();
    const [[listener]] = runtime.onMessage.addListener.mock.calls;
    await sendAndWait(click);
    listener(
      { type: "blocked-tab", newTab },
      { id: runtime.id, tab: { id: TAB_ID, active: true }, frameId: 0 }
    );
    await jest.advanceTimersByTimeAsync(300);
    const done = await sendAndWait(hover);
    expect(done.openedTabs).toEqual([
      { tabId: 30, url: newTab.url, isDenied: false, isLate: true },
    ]);
    expect((await sendAndWait(hover)).openedTabs).toEqual([]);
    removeOwnTab(30);
  });

  it("is not opened by an action that does not follow the pop-ups", async () => {
    const url = "https://example.com:8443/b";
    const blockedTab = { url, isBackground: false, ...opener };
    agent.hover.mockReturnValue(ok({ ref: "a-1", element: "x" }));
    agent.describeElement.mockReturnValue(ok({ element: "x", blockedTab }));
    await sendAndWait(hover);
    expect(tabs.create).not.toHaveBeenCalled();
  });

  it("is opened for a script of the page too", async () => {
    agent.click.mockReturnValue(ok({ ref: "a-1", element: "button" }));
    const url = "https://example.com:8443/b";
    const blockedTab = { url, isBackground: false, ...opener };
    agent.describeElement.mockReturnValue(ok({ element: "x", blockedTab }));
    const { openedTabs: opened } = await sendAndWait(click);
    expect(opened).toEqual([expect.objectContaining({ url })]);
    expect(tabs.create).toHaveBeenCalledWith(
      expect.objectContaining({ active: true })
    );
    removeOwnTab(30);
  });

  it.each([
    ["http://other.test/", /not done.*only https/],
    ["https://denied.com/", /not done.*deny list/],
    ["about:blank", /empty tab/],
  ])("is not opened on %s", async (url, note) => {
    const blockedTab = { url, isBackground: false, ...opener };
    setStorage({ ...ENABLED, domainDenyList: ["denied.com"] });
    agent.click.mockReturnValue(ok({ ref: "a-1", element: "button" }));
    agent.describeElement.mockReturnValue(ok({ element: "x", blockedTab }));
    expect((await sendAndWait(click)).note).toMatch(note);
    expect(tabs.create).not.toHaveBeenCalled();
  });

  it("is not opened twice, nor once the page went elsewhere", async () => {
    agent.click.mockImplementationOnce(() => {
      openFrom(undefined, 20, newTab.url);
      return ok({ ref: "a-1", element: "link", newTab });
    });
    await sendAndWait(click);
    agent.click.mockImplementationOnce(() => {
      load("https://example.com:8443/next", "Next");
      return ok({ ref: "a-1", element: "link", newTab });
    });
    await sendAndWait(click, 1000);
    expect(tabs.create).not.toHaveBeenCalled();
  });
});

describe("in a frame", () => {
  const SITE = "https://pay.test";
  const FRAME_ID = 40;
  const ref = `f-1@${FRAME_ID.toString(36)}`;
  const inFrame = { ...click, target: { ref } };
  // The scripts that ran, as "<frame> <method>"
  let calls: string[];
  let origin: string;

  beforeEach(() => {
    calls = [];
    origin = SITE;
    const run = tabs.executeScript.getMockImplementation()!;
    tabs.executeScript.mockImplementation(async (tabId, details) => {
      const { file, code = "", frameId = 0 } = details;
      const method = /\(\.\.\.\["(\w+)",/.exec(code)?.[1];
      calls.push(`${frameId} ${method ?? (file ? "inject" : "origin")}`);
      return method || file ? run(tabId, details) : [origin];
    });
    agent.inspectTarget.mockReturnValue(
      ok({ ref, element: "button", points: [{ x: 1, y: 2 }] })
    );
    agent.click.mockReturnValue(ok({ ref, element: "button" }));
    agent.describeElement.mockReturnValue(ok({ element: "button done" }));
  });

  it("acts there, once the pages around it were checked", async () => {
    const done = await sendAndWait(inFrame);
    expect(done).toMatchObject({ element: "button done" });
    expect(done.hasFrameMoved).toBeUndefined();
    expect(calls).toEqual([
      `${FRAME_ID} origin`,
      `${FRAME_ID} inject`,
      `${FRAME_ID} inspectTarget`,
      `${FRAME_ID} findParent`,
      "0 placeFrame",
      `${FRAME_ID} click`,
      `${FRAME_ID} describeElement`,
    ]);
    expect(agent.placeFrame).toHaveBeenCalledWith({
      expectedOrigin: "https://example.com:8443",
      frameId: FRAME_ID,
      points: [{ x: 1, y: 2 }],
    });
    expect(agent.click).toHaveBeenCalledWith(
      expect.objectContaining({ expectedOrigin: SITE })
    );
  });

  it.each([
    ["hover-element", { ...hover, target: { ref } }],
    ["drag-element", { ...drag, from: { ref }, to: { ref } }],
    ["type-text", { ...type, ref }],
    ["insert-text", { ...insert, ref }],
    ["select-options", { ...select, ref }],
    ["press-key", { ...press, ref }],
    ["upload-files", { ...upload, ref }],
  ] as [string, ServerMessage][])(
    "does no %s when the frame is hidden",
    async (_, request) => {
      agent.placeFrame.mockReturnValue({ ok: false, error: "Hidden" });
      await expect(sendAndWait(request)).rejects.toThrow("Hidden");
      for (const method of [
        "hover",
        "drag",
        "typeText",
        "selectOptions",
        "pressKey",
        "upload",
      ]) {
        expect(agent[method]).not.toHaveBeenCalled();
      }
    }
  );

  it("scrolls once to what the pages around do not show", async () => {
    const obstacle = ok({ obstacle: "Covered" });
    agent.placeFrame.mockReturnValueOnce(obstacle);
    await sendAndWait(inFrame, 700);
    expect(agent.scroll).toHaveBeenCalledWith({ expectedOrigin: SITE, ref });
    expect(agent.click).toHaveBeenCalledTimes(1);

    agent.placeFrame.mockReturnValue(obstacle);
    await expect(sendAndWait(inFrame, 700)).rejects.toThrow("Covered");
    expect(agent.click).toHaveBeenCalledTimes(1);
  });

  it("needs the access to the site of the frame", async () => {
    permissions.contains.mockImplementation(
      async ({ origins }) => origins[0] !== `${SITE}/*`
    );
    await expect(sendAndWait(inFrame)).rejects.toThrow(/not yet granted/);
    permissions.contains.mockResolvedValue(true);
    setStorage({ ...ENABLED, domainDenyList: ["pay.test"] });
    await expect(sendAndWait(inFrame)).rejects.toThrow(/deny list/);
    expect(new Set(calls)).toEqual(new Set([`${FRAME_ID} origin`]));
  });

  it("allows secret fields only when all of it is on this computer", async () => {
    const isAllowed = async (request: ServerMessage) => {
      await sendAndWait(request);
      return agent.typeText.mock.lastCall![0].allowSecretFields;
    };
    const local = "http://localhost:3000";
    origin = local;
    expect(await isAllowed({ ...type, ref })).toBe(false);
    openTabs.get(TAB_ID)!.url = `${local}/`;
    expect(await isAllowed({ ...type, ref })).toBe(true);
    origin = SITE;
    expect(await isAllowed({ ...type, ref })).toBe(false);
  });

  it("goes by the site around for an isolated frame that it wrote", async () => {
    const run = tabs.executeScript.getMockImplementation()!;
    tabs.executeScript.mockImplementation(async (tabId, details) =>
      /getFrameId/.test(details.code) ? [0] : run(tabId, details)
    );
    origin = "about:srcdoc";
    const isAllowed = async () => {
      await sendAndWait({ ...type, ref });
      const { allowSecretFields, expectedOrigin } =
        agent.typeText.mock.lastCall![0];
      expect(expectedOrigin).toBe(origin);
      return allowSecretFields;
    };
    expect(await isAllowed()).toBe(false);
    openTabs.get(TAB_ID)!.url = "http://localhost:3000/";
    expect(await isAllowed()).toBe(true);
  });

  it("opens no late tab that the page around forbids", async () => {
    followLateTabs();
    const listener = runtime.onMessage.addListener.mock.lastCall![0];
    const url = `${SITE}/late`;
    tabs.create.mockReset().mockResolvedValue({ id: 30 });
    for (const forbidden of [["popups"], []]) {
      agent.placeFrame.mockReturnValue(ok({ points: [], forbidden }));
      await sendAndWait(inFrame);
      const newTab = { url, isBackground: false, from: url };
      listener(
        { type: "blocked-tab", newTab },
        { id: runtime.id, tab: { id: TAB_ID, active: true }, frameId: FRAME_ID }
      );
      await jest.advanceTimersByTimeAsync(300);
      expect(tabs.create).toHaveBeenCalledTimes(forbidden.length ? 0 : 1);
    }
    removeOwnTab(30);
  });

  it("tells that the frame went to another page", async () => {
    const targetUrl = `${SITE}/next`;
    agent.inspectTarget.mockReturnValue(ok({ ref, element: "a", targetUrl }));
    // It takes some time to go
    agent.describeElement
      .mockReturnValueOnce(ok({ element: "a" }))
      .mockReturnValueOnce(ok({ element: "a" }))
      .mockReturnValue(null);
    const done = await sendAndWait(inFrame, 1000);
    expect(done.hasFrameMoved).toBe(true);
    expect(done.unopenedUrl).toBeUndefined();
  });

  it("does not mix two frames", async () => {
    for (const to of [{ ref: "b-2" }, { ref: "b-2@zz" }, { x: 1, y: 2 }]) {
      await expect(sendAndWait({ ...drag, from: { ref }, to })).rejects.toThrow(
        /same one/
      );
    }
    expect(agent.drag).not.toHaveBeenCalled();
  });

  describe("at a point", () => {
    const point = { x: 100, y: 200 };
    const inside = { x: 10, y: 20 };
    const found = { frameId: FRAME_ID, url: `${SITE}/form`, point: inside };

    beforeEach(() => {
      agent.frameAt.mockReturnValueOnce(ok(found));
    });

    it("clicks what the frame has there", async () => {
      await sendAndWait({ ...click, target: point });
      expect(agent.frameAt.mock.calls).toEqual([
        [{ expectedOrigin: "https://example.com:8443", ...point }],
        [{ expectedOrigin: SITE, ...inside }],
      ]);
      expect(agent.click).toHaveBeenCalledWith(
        expect.objectContaining({ expectedOrigin: SITE, target: inside })
      );
    });

    it("drags between two points, or to an element", async () => {
      agent.frameAt.mockReturnValueOnce({ ok: true });
      agent.frameAt.mockReturnValueOnce(ok(found));
      await sendAndWait({ ...drag, from: point, to: point });
      const ends = { from: inside, to: inside };
      expect(agent.drag.mock.lastCall![0]).toMatchObject(ends);
      agent.frameAt.mockReturnValueOnce(ok(found));
      await sendAndWait({ ...drag, from: point, to: { ref } });
      expect(agent.drag.mock.lastCall![0].to).toEqual({ ref });
    });

    it("never scrolls, which would put something else there", async () => {
      agent.placeFrame.mockReturnValue(ok({ obstacle: "Covered" }));
      await expect(sendAndWait({ ...click, target: point })).rejects.toThrow(
        "Covered"
      );
      expect(agent.scroll).not.toHaveBeenCalled();
    });

    it("needs the access to the site of the frame", async () => {
      permissions.contains.mockImplementation(
        async ({ origins }) => origins[0] !== `${SITE}/*`
      );
      await expect(sendAndWait({ ...click, target: point })).rejects.toThrow(
        /not yet granted/
      );
      expect(calls).toEqual(["0 inject", "0 frameAt"]);
    });
  });

  it.each([
    [["popups"], false, false],
    [["forms"], false, true],
    [["forms"], true, false],
  ])(
    "opens no tab that the page around forbids: %j %j",
    async (forbidden, isForm, isOpened) => {
      agent.placeFrame.mockReturnValue(ok({ points: [], forbidden }));
      const url = `${SITE}/new`;
      const newTab = { url, isBackground: false, from: url, isForm };
      agent.click.mockReturnValue(ok({ ref, element: "a", newTab }));
      tabs.create.mockResolvedValue({ id: 30 });
      const done = await sendAndWait(inFrame);
      expect(done.openedTabs).toHaveLength(isOpened ? 1 : 0);
      expect(/does not let it open such a tab/.test(done.note)).toBe(!isOpened);
      expect(done.unopenedUrl).toBe(isOpened || isForm ? undefined : url);
      removeOwnTab(30);
    }
  );
});

describe("the pointer", () => {
  it("goes where the server says", async () => {
    expect(await sendAndWait(hover)).toMatchObject({ element: "menuitem" });
    expect(agent.hover).toHaveBeenCalledWith({
      expectedOrigin: "https://example.com:8443",
      target: { x: 5, y: 6 },
    });
    expect(await sendAndWait(drag)).toMatchObject({ element: "listitem" });
    expect(agent.drag).toHaveBeenCalledWith({
      expectedOrigin: "https://example.com:8443",
      from: { ref: "a-1" },
      to: { x: 5, y: 6 },
    });
  });

  it("tells which styles could not be read, for a hover", async () => {
    const sheets = Array.from({ length: 7 }, (_, index) => ({
      url: `https://cdn${index}.test/a.css`,
      conditions: [],
      isInShadowRoot: false,
    }));
    const unreadStyles = { attribute: "x", sheets };
    for (const method of ["click", "hover"]) {
      agent[method].mockReturnValue(ok({ element: "menuitem", unreadStyles }));
    }
    permissions.contains.mockImplementation(async ({ origins }) =>
      origins[0].startsWith("https://example.com/")
    );
    expect((await sendAndWait(hover)).note).toMatch(
      /could not read, from cdn0\.test, .*cdn4\.test and 2 more\./
    );
    expect((await sendAndWait(click)).note).toBeUndefined();
    expect(tabs.insertCSS).not.toHaveBeenCalled();
  });
});

describe("files", () => {
  const check = {
    expectedOrigin: "https://example.com:8443",
    ref: "a-1",
    files: [FILE],
  };

  it("are checked without their content nor any effect", async () => {
    expect(await sendAndWait(checkUpload, 0)).toEqual({
      resource: "upload-checked",
      correlationId: "id",
    });
    expect(agent.checkUpload).toHaveBeenCalledWith(check);
    expect(agent.upload).not.toHaveBeenCalled();
  });

  it("are checked again before their content goes to the page", async () => {
    expect(await sendAndWait(upload)).toMatchObject({
      resource: "action-done",
      element: "file filled",
    });
    expect(agent.checkUpload).toHaveBeenCalledWith(check);
    expect(agent.upload).toHaveBeenCalledWith({
      ...check,
      files: upload.files,
    });
  });

  it("that the page refuses are in the audit log once", async () => {
    agent.checkUpload.mockReturnValue({ ok: false, error: "Only images" });
    await expect(send(checkUpload)).rejects.toThrow("Only images");
    await jest.advanceTimersByTimeAsync(0);
    expect(await getAuditLog()).toMatchObject([
      { toolId: "upload-page-files", url: URL_OF_PAGE },
    ]);
    await expect(send(upload)).rejects.toThrow("Only images");
    for (const [, { code }] of tabs.executeScript.mock.calls) {
      expect(code ?? "").not.toContain("My text");
    }
  });
});

describe("the secret fields", () => {
  it.each([
    ["https://example.com/", false],
    ["https://localhost.example.com/", false],
    ["http://localhost:3000/", true],
    ["https://app.localhost/", true],
    ["http://127.0.0.1/", true],
  ])("on %s are allowed: %s", async (url, allowSecretFields) => {
    openTabs.get(TAB_ID)!.url = url;
    await sendAndWait(select);
    expect(agent.selectOptions).toHaveBeenCalledWith({
      expectedOrigin: new URL(url).origin,
      ref: "a-1",
      options: ["One"],
      allowSecretFields,
    });
    expect(await sendAndWait(type)).toMatchObject({ note: "A note" });
    expect(agent.typeText).toHaveBeenCalledWith({
      expectedOrigin: new URL(url).origin,
      ref: "a-1",
      text: "My text",
      mode: "replace",
      allowSecretFields,
    });
    await sendAndWait(press);
    expect(agent.pressKey.mock.calls[0][0]).toMatchObject({
      allowSecretFields,
    });
  });
});

describe("scroll-page", () => {
  it.each([
    [{}, { direction: "down" }],
    [{ amount: 50 }, { direction: "down", amount: 50 }],
    [{ ref: "a-1" }, { ref: "a-1" }],
    [
      { ref: "a-1", direction: "up" },
      { ref: "a-1", direction: "up" },
    ],
  ] as const)("turns %j into %j", async (request, options) => {
    expect(await sendAndWait({ ...scroll, ...request }, 0)).toMatchObject({
      resource: "page-scrolled",
      scrollY: 5,
      maxScrollY: 9,
    });
    expect(agent.scroll).toHaveBeenCalledWith({
      expectedOrigin: "https://example.com:8443",
      ...options,
    });
    expectNothingLeft();
  });

  it("refuses an amount that has no direction", async () => {
    await expect(send({ ...scroll, ref: "a-1", amount: 5 })).rejects.toThrow(
      /direction/
    );
    expectPageUntouched();
  });
});
