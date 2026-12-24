import type { ServerMessage } from "@browser-control-mcp/common";
import type { WebsocketClient } from "../client";
import { getAuditLog } from "../extension-config";
import { MessageHandler } from "../message-handler";
import { addOwnTab, isOwnTab, removeOwnTab } from "../own-tabs";
import { mockBrowser, setStorage } from "./setup";

const TAB_ID = 7;
const URL_OF_PAGE = "https://example.com:8443/shop";
const { permissions, tabs } = mockBrowser;

type Listener = (...args: any[]) => void;
type Answer = object | null | undefined | Promise<object>;

const TOOLS = [
  "click-page-element",
  "type-in-page-element",
  "select-page-options",
  "press-page-key",
  "scroll-page",
];
const ENABLED = Object.fromEntries(
  TOOLS.map((tool) => [`toolEnabled:${tool}`, true])
);

const click = { cmd: "click-element", tabId: TAB_ID, ref: "a-1" } as const;
const type = {
  cmd: "type-text",
  tabId: TAB_ID,
  ref: "a-1",
  text: "My text",
  mode: "replace",
} as const;
const select = {
  cmd: "select-options" as const,
  tabId: TAB_ID,
  ref: "a-1",
  options: ["One"],
} satisfies ServerMessage;
const press = { cmd: "press-key", tabId: TAB_ID, key: "Enter" } as const;
const scroll = { cmd: "scroll-page", tabId: TAB_ID } as const;
const REQUESTS = [click, type, select, press, scroll].map(
  (request): [string, ServerMessage] => [request.cmd, request]
);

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
    inspectTarget: jest.fn((_) => ok({ element: 'button "Buy"' })),
    click: jest.fn((_) => ok({ element: 'button "Bought"' })),
    typeText: jest.fn((_) => ok({ element: "textbox", note: "A note" })),
    selectOptions: jest.fn((_) => ok({ element: "listbox" })),
    pressKey: jest.fn((_) => ok({ element: "button" })),
    describeElement: jest.fn((_) => ({ ok: false, error: "Stale" })),
    scroll: jest.fn((_) =>
      ok({ scrollX: 0, scrollY: 5, maxScrollX: 0, maxScrollY: 9 })
    ),
  };
  tabs.executeScript
    .mockReset()
    .mockImplementation(async (_tabId, { file, code }) => {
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
    const [entry] = await getAuditLog();
    expect(entry).toMatchObject({ command: request.cmd, url: URL_OF_PAGE });
    expect(JSON.stringify(entry)).not.toContain("My text");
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
    // ACTION_RESPONSE_TIMEOUT_MS of the server is 25000
    expect(await end).toBeLessThan(24000);
    // These need two answers of the page before they act, or one to scroll
    if (["click-element", "press-key", "scroll-page"].includes(request.cmd)) {
      expect(await end).toBe(10000);
      await expect(answer).rejects.toThrow(/nothing was done/);
      for (const method of ["click", "pressKey", "scroll"]) {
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
    agent.inspectTarget.mockReturnValue(ok({ element: "link", targetUrl }));

  it.each([
    ["http://example.com/", /only https/],
    ["mailto:me@example.com", /only https/],
    ["file:///etc/passwd", /only https/],
    ["https://user:password@example.com/", /user name or password/],
    ["https://www.denied.com/", /deny list/],
  ])("must not be %s", async (url, error) => {
    setStorage({ ...ENABLED, domainDenyList: ["denied.com"] });
    target(url);
    for (const request of [click, press]) {
      await expect(send(request)).rejects.toThrow(error);
    }
    expect(agent.click).not.toHaveBeenCalled();
    expect(agent.pressKey).not.toHaveBeenCalled();
  });

  it("is given to the agent, which refuses another one", async () => {
    target("https://example.com/next");
    await sendAndWait(click);
    await sendAndWait({ ...press, ref: "a-2" });
    const expectedTargetUrl = "https://example.com/next";
    expect(agent.click.mock.calls[0][0]).toMatchObject({
      ref: "a-1",
      expectedTargetUrl,
    });
    expect(agent.inspectTarget.mock.calls[1][0]).toMatchObject({
      ref: "a-2",
      key: "Enter",
    });
    expect(agent.pressKey.mock.calls[0][0]).toMatchObject({
      ref: "a-2",
      key: "Enter",
      expectedTargetUrl,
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
    expect(listeners.onUpdated.size).toBe(1);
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
        if (!details.code?.includes(".click(")) {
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
      details.code?.includes(".click(")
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
        if (!details.code?.includes(".click(")) {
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
