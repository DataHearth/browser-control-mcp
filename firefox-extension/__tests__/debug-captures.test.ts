import type { ServerMessageRequest } from "@browser-control-mcp/common";
import { WebsocketClient } from "../client";
import {
  forgetConsents,
  handleButtonClick,
  hasDebuggingConsent,
} from "../capture-consent";
import type { ConsoleAgentMessage } from "../console-messages";
import {
  endAllCaptures,
  endCapturesOfTab,
  followCaptures,
  handleAgentMessage,
} from "../debug-captures";
import { getAuditLog } from "../extension-config";
import { createHashMark, HiddenMarks } from "../hidden-marks";
import { MessageHandler } from "../message-handler";
import { addOwnTab, removeOwnTab } from "../own-tabs";
import { mockBrowser, setStorage, writeStorage } from "./setup";

jest.mock("../client");

const TAB = 7;
const LOCAL = "http://localhost:3000";
const FAR = "https://shop.test";
const ICON = "data:image/png;base64,AA==";
const { tabs, permissions, contentScripts, browserAction, runtime } =
  mockBrowser;

type Listener = (details: any) => void;
interface Registration {
  listener: Listener;
  filter: { urls: string[]; tabId: number };
  options?: string[];
}
const EVENTS = [
  "onBeforeRequest",
  "onSendHeaders",
  "onHeadersReceived",
  "onBeforeRedirect",
  "onCompleted",
  "onErrorOccurred",
] as const;
type EventName = (typeof EVENTS)[number];
const registrations: Record<string, Registration[]> = {};
let filters: any[];
const webRequest: any = {
  filterResponseData: jest.fn(() => {
    const filter = {
      write: jest.fn(),
      close: jest.fn(),
      disconnect: jest.fn(),
    };
    filters.push(filter);
    return filter;
  }),
};
for (const name of EVENTS) {
  webRequest[name] = {
    addListener: (listener: Listener, filter: any, options?: string[]) =>
      registrations[name].push({ listener, filter, options }),
    removeListener: (listener: Listener) => {
      registrations[name] = registrations[name].filter(
        (it) => it.listener !== listener
      );
    },
  };
}

let url: string;
let granted: Set<string>;
let timeStamp: number;
let otherSites: string[];
let unregister: jest.Mock;

function emit(name: EventName, details: Record<string, unknown>): unknown[] {
  return registrations[name].map(({ listener }) =>
    listener({ timeStamp: (timeStamp += 5), tabId: TAB, ...details })
  );
}

const text = (value: string) => new TextEncoder().encode(value).buffer;

function request(
  requestId: string,
  {
    url = `${LOCAL}/api/${requestId}`,
    method = "GET",
    statusCode = 200,
    contentType = "application/json",
    type = "xmlhttprequest",
    documentUrl = `${LOCAL}/app?user=bob`,
    requestBody = undefined as unknown,
    ...details
  } = {}
): unknown[] {
  const ids = { requestId, url, method };
  return [
    ...emit("onBeforeRequest", {
      ...ids,
      type,
      documentUrl,
      frameId: 0,
      parentFrameId: -1,
      requestBody,
      ...details,
    }),
    ...emit("onSendHeaders", {
      ...ids,
      requestHeaders: [
        { name: "Cookie", value: "sid=verysecret" },
        { name: "Accept", value: "*/*" },
      ],
    }),
    ...emit("onHeadersReceived", {
      ...ids,
      statusCode,
      responseHeaders: [
        { name: "Content-Type", value: contentType },
        { name: "Content-Length", value: "12" },
      ],
    }),
  ];
}
const complete = (requestId: string, statusCode = 200) =>
  emit("onCompleted", { requestId, statusCode, fromCache: false });

let sent: any[];
let handler: MessageHandler;
async function call(message: Record<string, unknown>): Promise<any> {
  await handler.handleDecodedMessage({
    correlationId: "c",
    tabId: TAB,
    ...message,
  } as ServerMessageRequest);
  return sent.pop();
}
const consoleTool = async (action: string, options = {}) => {
  const answer = call({ cmd: "read-tab-console", action, ...options });
  const wait = jest.advanceTimersByTimeAsync(200);
  try {
    return await answer;
  } finally {
    await wait;
  }
};
const requestsTool = (action: string, options = {}) =>
  call({ cmd: "read-tab-requests", action, ...options });
const bodyTool = (requestId: string, part: string, options = {}) =>
  call({ cmd: "read-request-body", requestId, part, ...options });

const sender = (options = {}): browser.runtime.MessageSender => ({
  id: runtime.id,
  frameId: 0,
  url,
  tab: { id: TAB } as browser.tabs.Tab,
  ...options,
});
const hello = (options = {}) =>
  handleAgentMessage({ type: "console-hello" }, sender(options));
async function log(message: string, options = {}, captureId?: string) {
  const entry = { time: 1, kind: "console", level: "log", isTruncated: false };
  return handleAgentMessage(
    {
      type: "console-entries",
      captureId: captureId ?? ((await hello()) as string),
      entries: [{ ...entry, text: message }],
      droppedCount: 0,
    } as ConsoleAgentMessage,
    sender(options)
  );
}

beforeAll(() => {
  const { TextDecoder, TextEncoder } = require("util");
  Object.assign(globalThis, { TextDecoder, TextEncoder });
  // jsdom has none of these
  URL.canParse ??= (address: string) => {
    try {
      return !!new URL(address);
    } catch {
      return false;
    }
  };
  let count = 0;
  crypto.randomUUID ??= (() => `id-${++count}`) as never;
  (mockBrowser as any).webRequest = webRequest;
});

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  for (const name of EVENTS) {
    registrations[name] = [];
  }
  filters = [];
  sent = [];
  otherSites = [];
  timeStamp = 1000;
  url = `${LOCAL}/app`;
  granted = new Set([
    "http://localhost/*",
    "https://shop.test/*",
    "webRequest",
    "webRequestBlocking",
  ]);
  setStorage({
    "toolEnabled:read-tab-console": true,
    "toolEnabled:read-tab-requests": true,
    "toolEnabled:read-request-body": true,
  });
  permissions.contains.mockImplementation(
    async ({ origins = [], permissions = [] }) =>
      [...origins, ...permissions].every((it) => granted.has(it))
  );
  permissions.getAll.mockImplementation(async () => ({
    permissions: [...granted],
  }));
  tabs.get.mockImplementation(async (id) => ({
    id,
    url,
    status: "complete",
    favIconUrl: ICON,
  }));
  tabs.executeScript.mockImplementation(async (_id, { code }) => [
    code?.includes("getEntriesByType") ? otherSites : undefined,
  ]);
  unregister = jest.fn(async () => {});
  contentScripts.register.mockImplementation(async () => ({ unregister }));
  runtime.getURL.mockImplementation((path) => `moz-extension://x/${path}`);
  const client = new WebsocketClient(1, "s") as jest.Mocked<WebsocketClient>;
  client.sendResourceToServer.mockImplementation(async (resource) => {
    sent.push(resource);
  });
  handler = new MessageHandler(client);
  addOwnTab(TAB);
  followCaptures();
});

afterEach(async () => {
  await endAllCaptures("end of the test");
  forgetConsents(TAB);
  removeOwnTab(TAB);
  jest.useRealTimers();
});

const start = async () => {
  await consoleTool("start");
  await requestsTool("start");
  await log("before the end");
  request("1");
  complete("1");
};
const settle = () => jest.advanceTimersByTimeAsync(10);
const lastListener = (event: { addListener: jest.Mock }) =>
  event.addListener.mock.lastCall![0];
const navigate = (to: string) => {
  url = to;
  tabs.onUpdated.addListener.mock.calls.forEach(([listener]) =>
    listener(TAB, { url: to })
  );
};

describe("the way to a capture", () => {
  it.each(["read-tab-console", "read-tab-requests", "read-request-body"])(
    "%s is refused while its toggle is off",
    async (cmd) => {
      await start();
      setStorage({});
      for (const action of ["start", "read", "stop"]) {
        await expect(
          call({ cmd, action, requestId: "1", part: "request" })
        ).rejects.toThrow(/disabled in extension settings/);
      }
    }
  );

  it("needs a start before a read", async () => {
    await expect(consoleTool("read")).rejects.toThrow(
      /No capture of the console messages.*Start one with the action "start"/
    );
    await expect(requestsTool("read")).rejects.toThrow(/Start one/);
    await expect(bodyTool("1", "request")).rejects.toThrow(/Start one/);
    expect(await requestsTool("stop")).toMatchObject({ state: "not-started" });
  });

  it("keeps the console apart from the requests", async () => {
    await requestsTool("start");
    expect(contentScripts.register).not.toHaveBeenCalled();
    await expect(consoleTool("read")).rejects.toThrow(/No capture/);
  });

  it("stops without waiting for a page that is stuck", async () => {
    await consoleTool("start");
    tabs.sendMessage.mockReturnValueOnce(new Promise(() => {}));
    const answer = call({ cmd: "read-tab-console", action: "stop" });
    await jest.advanceTimersByTimeAsync(1000);
    expect(await answer).toMatchObject({ state: "stopped" });
    await expect(consoleTool("read")).rejects.toThrow(/No capture/);
  });

  it("starts once", async () => {
    await start();
    expect(await consoleTool("start")).toMatchObject({
      state: "already-started",
    });
    expect((await consoleTool("read")).entries).toHaveLength(1);
    expect(contentScripts.register).toHaveBeenCalledTimes(2);
  });

  it("limits the content scripts to the origin, and the listeners to the tab", async () => {
    await start();
    for (const [options] of contentScripts.register.mock.calls) {
      expect(options).toMatchObject({
        matches: ["http://localhost/*"],
        includeGlobs: [`${LOCAL}/*`],
        runAt: "document_start",
      });
      expect(options.allFrames).toBeUndefined();
    }
    expect(
      Object.values(registrations)
        .flat()
        .every(({ filter }) => filter.tabId === TAB)
    ).toBe(true);
  });

  it.each([
    ["access to the site", () => granted.delete("http://localhost/*")],
    [
      "a site out of the deny list",
      () => writeStorage({ domainDenyList: ["localhost"] }),
    ],
  ])("needs %s, at start and at each read", async (_name, withdraw) => {
    await start();
    tabs.create.mockResolvedValue({});
    await withdraw();
    await expect(consoleTool("read")).rejects.toThrow();
    await expect(requestsTool("read")).rejects.toThrow();
    await expect(consoleTool("start")).rejects.toThrow();
    await expect(requestsTool("start")).rejects.toThrow();
  });

  it("ends when the access goes away while it starts", async () => {
    contentScripts.register.mockImplementation(async () => {
      granted.delete("http://localhost/*");
      return { unregister };
    });
    tabs.create.mockResolvedValue({});
    await expect(consoleTool("start")).rejects.toThrow();
    expect(await hello()).toBeNull();
    expect(unregister).toHaveBeenCalledTimes(2);
  });

  it("needs the permission to observe requests, and says so", async () => {
    granted.delete("webRequest");
    await expect(requestsTool("start")).rejects.toThrow(
      /turn "Read Tab Requests" off and on again/
    );
    expect(await consoleTool("start")).toMatchObject({ state: "started" });
  });
});

describe("a tab of the user", () => {
  const click = () =>
    handleButtonClick({ id: TAB, url } as browser.tabs.Tab, (tabId) =>
      endCapturesOfTab(tabId, "the user stopped it")
    );

  beforeEach(() => removeOwnTab(TAB));

  it("needs a click on the toolbar button", async () => {
    await expect(consoleTool("start")).rejects.toThrow(
      /has not authorized .* toolbar button/
    );
    expect(browserAction.setBadgeText).toHaveBeenLastCalledWith({
      text: "!",
      tabId: TAB,
    });
    await click();
    expect(await consoleTool("start")).toMatchObject({ state: "started" });
    expect(await requestsTool("start")).toMatchObject({ state: "started" });
  });

  it("is never reloaded by the extension", async () => {
    await expect(consoleTool("start")).rejects.toThrow();
    await click();
    expect(await consoleTool("start", { reload: true })).toMatchObject({
      needsUserReload: true,
    });
    expect(tabs.reload).not.toHaveBeenCalled();
  });

  it("loses the consent when the last capture stops", async () => {
    await expect(consoleTool("start")).rejects.toThrow();
    await click();
    await start();
    await consoleTool("stop");
    expect(hasDebuggingConsent(TAB, LOCAL)).toBe(true);
    await requestsTool("stop");
    expect(hasDebuggingConsent(TAB, LOCAL)).toBe(false);
    await expect(consoleTool("start")).rejects.toThrow(/has not authorized/);
  });

  it("stops with a click", async () => {
    await expect(consoleTool("start")).rejects.toThrow();
    await click();
    await start();
    await click();
    await expect(consoleTool("read")).rejects.toThrow(/the user stopped it/);
    await expect(requestsTool("read")).rejects.toThrow(/the user stopped it/);
  });
});

describe("the end of a capture", () => {
  const ends: [string, RegExp, () => unknown][] = [
    [
      "the tab closes",
      /the tab was closed/,
      () => lastListener(tabs.onRemoved)(TAB),
    ],
    [
      "the tab goes to another site",
      /went to another site/,
      () => navigate("https://other.test/"),
    ],
    [
      "the tab goes to another port",
      /went to another site/,
      () => navigate("http://localhost:4000/app"),
    ],
    [
      "the site joins the deny list",
      /deny list/,
      () => writeStorage({ domainDenyList: ["localhost"] }),
    ],
    [
      "the access to the site is withdrawn",
      /withdrew the access/,
      () => {
        granted.delete("http://localhost/*");
        return lastListener(permissions.onRemoved)();
      },
    ],
    [
      "nobody reads it for 30 minutes",
      /30 minutes/,
      () => jest.advanceTimersByTimeAsync(30 * 60 * 1000),
    ],
  ];

  it.each(ends)("comes when %s, and erases all", async (_name, reason, end) => {
    await start();
    await end();
    await settle();
    // Everything is as before again, but what was held is gone
    url = `${LOCAL}/app`;
    granted.add("http://localhost/*");
    setStorage({
      "toolEnabled:read-tab-console": true,
      "toolEnabled:read-tab-requests": true,
    });
    expect(unregister).toHaveBeenCalledTimes(2);
    expect(Object.values(registrations).flat()).toEqual([]);
    expect(tabs.sendMessage).toHaveBeenCalledWith(
      TAB,
      { type: "console-stop" },
      { frameId: 0 }
    );
    await expect(consoleTool("read")).rejects.toThrow(reason);
    await expect(requestsTool("read")).rejects.toThrow(reason);
    await consoleTool("start");
    await requestsTool("start");
    expect((await consoleTool("read")).entries).toEqual([]);
    expect((await requestsTool("read")).requests).toEqual([]);
  });

  it.each([
    ["read-tab-console", consoleTool, requestsTool],
    ["read-tab-requests", requestsTool, consoleTool],
  ])(
    "comes when %s is turned off, for that tool only",
    async (id, ended, other) => {
      await start();
      await writeStorage({ [`toolEnabled:${id}`]: false });
      await writeStorage({ [`toolEnabled:${id}`]: true });
      await settle();
      await expect(ended("read")).rejects.toThrow(/turned the tool off/);
      expect(await other("read")).toMatchObject({ tabId: TAB });
    }
  );

  it("comes for the requests when their permission is withdrawn", async () => {
    await start();
    granted.delete("webRequest");
    // Firefox empties the API at once
    const methods = EVENTS.map((name) => webRequest[name].removeListener);
    EVENTS.forEach((name) => delete webRequest[name].removeListener);
    try {
      await lastListener(permissions.onRemoved)();
    } finally {
      EVENTS.forEach((name, index) => {
        webRequest[name].removeListener = methods[index];
      });
    }
    granted.add("webRequest");
    await expect(requestsTool("read")).rejects.toThrow(/withdrawn/);
    expect(await consoleTool("read")).toMatchObject({ tabId: TAB });
  });

  it("does not come with a page of the same site, nor while it is read", async () => {
    await start();
    navigate(`${LOCAL}/other`);
    for (let count = 0; count < 3; count++) {
      await jest.advanceTimersByTimeAsync(20 * 60 * 1000);
      expect((await consoleTool("read")).entries).toHaveLength(1);
      expect((await requestsTool("read")).requests).toHaveLength(1);
    }
  });

  it("is told by a read even when no event announced the other site", async () => {
    await start();
    url = `${FAR}/`;
    await expect(consoleTool("read")).rejects.toThrow(/another site/);
  });

  it("leaves nothing to a read under way", async () => {
    await start();
    tabs.sendMessage.mockReturnValueOnce(new Promise(() => {}));
    const reading = call({ cmd: "read-tab-console", action: "read" });
    const outcome = expect(reading).rejects.toThrow(/No capture/);
    await jest.advanceTimersByTimeAsync(50);
    await writeStorage({ "toolEnabled:read-tab-console": false });
    await jest.advanceTimersByTimeAsync(1000);
    await outcome;
  });
});

describe("the messages of the console agent", () => {
  beforeEach(() => consoleTool("start"));

  it.each([
    ["another extension", { id: "other@test" }],
    ["a frame", { frameId: 3 }],
    ["another tab", { tab: { id: 8 } }],
    ["no tab", { tab: undefined }],
    ["another origin", { url: "http://localhost:4000/" }],
  ])("are ignored from %s", async (_name, options) => {
    const captureId = (await hello()) as string;
    expect(typeof captureId).toBe("string");
    expect((await hello(options)) ?? null).toBeNull();
    expect((await log("forged", options, captureId)) ?? false).toBe(false);
    expect((await consoleTool("read")).entries).toEqual([]);
  });

  it("are ignored from an earlier capture", async () => {
    const captureId = (await hello()) as string;
    await consoleTool("stop");
    await consoleTool("start");
    expect(await log("late", {}, captureId)).toBe(false);
    expect((await consoleTool("read")).entries).toEqual([]);
  });

  it("are ignored when they make no sense", async () => {
    const captureId = (await hello()) as string;
    for (const entries of [
      "x",
      undefined,
      [null, 5, { text: {}, time: 1 }, { text: "no time" }],
    ]) {
      await handleAgentMessage(
        {
          type: "console-entries",
          captureId,
          entries,
        } as unknown as ConsoleAgentMessage,
        sender()
      );
    }
    await log("still heard");
    const { entries } = await consoleTool("read");
    expect(entries.map(({ text }: { text: string }) => text)).toEqual([
      "still heard",
    ]);
  });

  it("are asked for at each read, whatever the timers of the page do", async () => {
    tabs.sendMessage.mockImplementationOnce(async (_tabId, message) => {
      expect(message).toEqual({ type: "console-flush" });
      await log("just now");
    });
    expect((await consoleTool("read")).entries).toMatchObject([
      { text: "just now" },
    ]);
  });

  it("do not name the domains of the deny list, now or later", async () => {
    await writeStorage({ domainDenyList: ["ads.test"] });
    const entry = {
      ...{ time: 1, kind: "resource-error", level: "error" },
      ...{
        isTruncated: false,
        text: "Could not load <img>: https://ads.test/a",
      },
      source: "https://a.ads.test/lib.js:1:9",
      stack: "f@https://cdn.test/x.js:2:3\ng@https://ads.test/y.js:4:5",
    };
    await handleAgentMessage(
      {
        type: "console-entries",
        captureId: (await hello()) as string,
        entries: [entry],
        droppedCount: 0,
      } as ConsoleAgentMessage,
      sender()
    );
    const DENIED = "(a domain of the deny list)";
    expect((await consoleTool("read")).entries).toMatchObject([
      {
        text: `Could not load <img>: ${DENIED}`,
        source: `${DENIED}:1:9`,
        stack: `f@https://cdn.test/x.js:2:3\ng@${DENIED}:4:5`,
      },
    ]);
    await writeStorage({ domainDenyList: ["ads.test", "cdn.test"] });
    expect((await consoleTool("read")).entries[0].stack).toBe(
      `f@${DENIED}:2:3\ng@${DENIED}:4:5`
    );
  });

  it("are kept up to 500", async () => {
    for (let index = 0; index < 510; index++) {
      await log(`m${index}`);
    }
    const page = await consoleTool("read", { limit: 1 });
    expect(page).toMatchObject({ droppedCount: 10, hasMore: true });
    expect(page.entries[0].text).toBe("m10");
  });

  it("are filtered by level and text", async () => {
    await log("Something");
    expect((await consoleTool("read", { level: "error" })).entries).toEqual([]);
    expect(
      (await consoleTool("read", { contains: "SOME" })).entries
    ).toHaveLength(1);
  });
});

describe("the requests", () => {
  beforeEach(() => requestsTool("start"));

  it("are masked, headers included", async () => {
    request("1", { url: `${LOCAL}/api?token=abc` });
    complete("1");
    const answer = await requestsTool("read");
    expect(answer.requests).toEqual([
      expect.objectContaining({
        number: 1,
        id: "1",
        method: "GET",
        url: `${LOCAL}/api?token=(hidden)`,
        status: 200,
        size: 12,
        state: "done",
        initiator: `${LOCAL}/app?user=(hidden)`,
      }),
    ]);
    const details = await requestsTool("read", { requestId: "1" });
    expect(details.requestHeaders).toEqual([
      { name: "Cookie", value: "(hidden)" },
      { name: "Accept", value: "*/*" },
    ]);
    expect(JSON.stringify([answer, details])).not.toMatch(/verysecret|abc/);
  });

  it("share the numbers of the hidden values with the console, until the last capture ends", async () => {
    const [first, second] = ["3", "4"].map(
      (digit) => `${digit}fa85f64-5717-4562-b3fc-2c963f66afa6`
    );
    await consoleTool("start");
    request("1", { url: `${LOCAL}/users/${first}` });
    request("2", { url: `${LOCAL}/users/${second}` });
    await log(`no user ${createHashMark(HiddenMarks.key)(second)}`);
    const { requests } = await requestsTool("read");
    expect(requests.map(({ url }: { url: string }) => url)).toEqual([
      `${LOCAL}/users/(hidden#1)`,
      `${LOCAL}/users/(hidden#2)`,
    ]);
    expect((await consoleTool("read")).entries[0].text).toBe(
      "no user (hidden#2)"
    );

    await consoleTool("stop");
    await requestsTool("stop");
    await requestsTool("start");
    request("3", { url: `${LOCAL}/users/${second}` });
    expect((await requestsTool("read")).requests[0].url).toBe(
      `${LOCAL}/users/(hidden#1)`
    );
  });

  it("are never changed: no listener answers anything", () => {
    expect(
      request("1")
        .concat(complete("1"))
        .every((it) => it === undefined)
    ).toBe(true);
  });

  it("show redirects, failures and those under way", async () => {
    request("1", { statusCode: 302 });
    emit("onBeforeRedirect", {
      requestId: "1",
      statusCode: 302,
      redirectUrl: `${LOCAL}/next?code=5`,
    });
    request("1", { url: `${LOCAL}/next?code=5` });
    complete("1", 404);
    request("2");
    emit("onErrorOccurred", { requestId: "2", error: "NS_ERROR_X" });
    request("3");
    const { requests } = await requestsTool("read");
    expect(requests).toMatchObject([
      {
        id: "1",
        state: "redirected",
        redirectUrl: `${LOCAL}/next?code=(hidden)`,
      },
      { id: "1-1", state: "done", status: 404 },
      { id: "2", state: "failed", error: "NS_ERROR_X" },
      { id: "3", state: "pending" },
    ]);
    const failed = await requestsTool("read", { failedOnly: true });
    expect(failed.requests.map(({ id }: { id: string }) => id)).toEqual([
      "1-1",
      "2",
    ]);
  });

  it("to domains of the deny list are only counted", async () => {
    request("1", { url: "https://ads.test/pixel" });
    complete("1");
    await writeStorage({ domainDenyList: ["ads.test", "cdn.test"] });
    expect((await requestsTool("read")).requests).toEqual([]);
    request("2", { url: "https://a.cdn.test/x" });
    complete("2");
    const answer = await requestsTool("read");
    expect(answer).toMatchObject({ requests: [], deniedCount: 1 });
  });

  it("that name a domain added to the deny list later go away", async () => {
    request("1", { statusCode: 302 });
    emit("onBeforeRedirect", {
      ...{ requestId: "1", statusCode: 302 },
      redirectUrl: "https://ads.test/x",
    });
    request("2", { documentUrl: "https://ads.test/frame" });
    request("3");
    emit("onHeadersReceived", {
      ...{ requestId: "3", statusCode: 200 },
      responseHeaders: [{ name: "Location", value: "//ads.test/x?a=1" }],
    });
    request("4");
    await writeStorage({ domainDenyList: ["ads.test"] });
    const { requests } = await requestsTool("read");
    expect(requests.map(({ id }: { id: string }) => id)).toEqual(["4"]);
  });

  it("to a site go away with the access to it", async () => {
    granted.add("https://api.test/*");
    request("1", { url: "https://api.test:8443/x" });
    complete("1");
    request("2", { url: "https://api.test/y" });
    request("3");
    complete("3");
    granted.delete("https://api.test/*");
    await lastListener(permissions.onRemoved)();
    const { requests } = await requestsTool("read");
    expect(requests.map(({ id }: { id: string }) => id)).toEqual(["3"]);
    await expect(requestsTool("read", { requestId: "1" })).rejects.toThrow(
      /There is no request/
    );
  });

  it("under way that find no room are counted", async () => {
    for (let index = 1; index <= 7; index++) {
      request(`${index}`);
    }
    complete("1");
    complete("2");
    expect(await requestsTool("read", { limit: 4 })).toMatchObject({
      requests: [{ id: "1" }, { id: "2" }, { id: "3" }, { id: "4" }],
      unlistedPendingCount: 3,
    });
    expect(await requestsTool("read", { limit: 1 })).toMatchObject({
      hasMore: true,
      unlistedPendingCount: 5,
    });
    expect(await requestsTool("read")).toMatchObject({
      unlistedPendingCount: 0,
    });
  });

  it("are kept up to 500", async () => {
    for (let index = 1; index <= 505; index++) {
      request(`${index}`);
      complete(`${index}`);
    }
    const page = await requestsTool("read", { limit: 1 });
    expect(page.requests[0].id).toBe("6");
    expect(page.droppedCount).toBe(5);
  });

  it("name the other hosts of the page, for the user to grant", async () => {
    otherSites = [
      "https://api.test",
      "https://api.test:8443",
      "https://shop.test",
      "https://ads.test",
    ];
    setStorage({
      "toolEnabled:read-tab-requests": true,
      domainDenyList: ["ads.test"],
    });
    expect((await requestsTool("read")).otherHosts).toEqual([
      "https://api.test",
    ]);

    const ask = (host: string) => requestsTool("start", { host });
    for (const host of ["https://ads.test", "https://no.test", "shop.test"]) {
      await expect(ask(host)).rejects.toThrow(/did not contact/);
    }
    expect(tabs.create).not.toHaveBeenCalled();
    await expect(ask("https://api.test")).rejects.toThrow(/dialog/);
    expect(tabs.create).toHaveBeenCalledWith({
      url: expect.stringMatching(/\?requestUrl=https%3A%2F%2Fapi\.test$/),
    });
  });
});

describe("the bodies", () => {
  const LOOPBACK = expect.arrayContaining(["*://localhost/*", "*://[::1]/*"]);
  const blocking = () =>
    Object.values(registrations)
      .flat()
      .filter(({ options }) => options?.includes("blocking"));

  it("are copied for this computer only", async () => {
    await requestsTool("start");
    expect(blocking()).toHaveLength(1);
    expect(blocking()[0].filter.urls).toEqual(LOOPBACK);
    expect(blocking()[0].filter.urls).toHaveLength(4);
  });

  it("are refused, and never collected, in the page of another site", async () => {
    url = `${FAR}/`;
    await requestsTool("start");
    request("1", { requestBody: { raw: [{ bytes: text("{}") }] } });
    expect(blocking()).toEqual([]);
    expect(filters).toEqual([]);
    for (const part of ["request", "response"]) {
      await expect(bodyTool("1", part)).rejects.toThrow(/of this computer/);
    }
  });

  it("are refused for a request to another host", async () => {
    await requestsTool("start");
    // Even if Firefox gave it to the listener
    request("1", { url: `${FAR}/api` });
    await expect(bodyTool("1", "response")).rejects.toThrow(
      /requests to this computer/
    );
  });

  it("pass to the page unchanged and at once, and are masked for the assistant", async () => {
    await requestsTool("start");
    request("1", {
      method: "POST",
      requestBody: { raw: [{ bytes: text('{"user":"bob","password":"x1"}') }] },
    });
    const [filter] = filters;
    const chunks = [text('{"items":[1],"tok'), text('en":"abc"}')];
    chunks.forEach((data) => filter.ondata({ data }));
    expect(filter.write.mock.calls).toEqual(chunks.map((data) => [data]));
    filter.onstop();
    expect(filter.close).toHaveBeenCalled();
    complete("1");
    expect(await bodyTool("1", "request")).toMatchObject({
      text: '{"user":"bob","password":"(hidden)"}',
      isTruncated: false,
    });
    expect(await bodyTool("1", "response")).toMatchObject({
      contentType: "application/json",
      text: '{"items":[1],"token":"(hidden)"}',
    });
  });

  it("are cut at 64 KB, and the rest goes to the page without a copy", async () => {
    await requestsTool("start");
    request("1", { contentType: "text/plain" });
    const [filter] = filters;
    filter.ondata({ data: text("word ".repeat(20_000)) });
    expect(filter.write).toHaveBeenCalledTimes(1);
    expect(filter.disconnect).toHaveBeenCalled();
    const first = await bodyTool("1", "response");
    expect(first).toMatchObject({ isTruncated: true, nextOffset: 50_000 });
    expect(first.totalLength).toBeLessThanOrEqual(64 * 1024);
    const next = await bodyTool("1", "response", { offset: 50_000 });
    expect(next.nextOffset).toBeUndefined();
  });

  it("are kept up to 2 MB, the oldest dropped", async () => {
    await requestsTool("start");
    for (let index = 1; index <= 40; index++) {
      request(`${index}`, { contentType: "text/plain" });
      filters.at(-1).ondata({ data: text("word ".repeat(12_000)) });
      filters.at(-1).onstop();
      complete(`${index}`);
    }
    await expect(bodyTool("1", "response")).rejects.toThrow(/was not kept/);
    let total = 0;
    for (let index = 1; index <= 40; index++) {
      const body = await bodyTool(`${index}`, "response").catch(() => null);
      total += body?.totalLength ?? 0;
    }
    expect(total).toBeGreaterThan(1_000_000);
    expect(total).toBeLessThanOrEqual(2 * 1024 * 1024);
  });

  it("are kept longer than those of scripts and style sheets", async () => {
    await requestsTool("start");
    request("1");
    filters.at(-1).ondata({ data: text("[1]") });
    filters.at(-1).onstop();
    complete("1");
    for (let index = 2; index <= 60; index++) {
      const type = index % 2 ? "script" : "stylesheet";
      request(`${index}`, { contentType: "text/javascript", type });
      filters.at(-1).ondata({ data: text("word ".repeat(12_000)) });
      filters.at(-1).onstop();
      complete(`${index}`);
    }
    expect((await bodyTool("1", "response")).text).toBe("[1]");
    expect((await bodyTool("60", "response")).totalLength).toBeGreaterThan(1);
    await expect(bodyTool("2", "response")).rejects.toThrow(/was not kept/);
  });

  it("are only those of texts, without the files of forms", async () => {
    await requestsTool("start");
    request("1", { contentType: "image/png" });
    request("2", { contentType: "text/plain", statusCode: 304 });
    expect(filters).toEqual([]);
    request("3", {
      requestBody: { formData: { title: ["T"], api_key: ["zz"] } },
    });
    expect((await bodyTool("3", "request")).text).toBe(
      "title=T\napi_key=(hidden)"
    );
    const multipart =
      '--b\r\nContent-Disposition: form-data; name="f"; filename="a"\r\n\r\nFILE';
    request("4", { requestBody: { raw: [{ bytes: text(multipart) }] } });
    await expect(bodyTool("4", "request")).rejects.toThrow(/was not kept/);
  });

  it("are erased when their toggle is turned off, and not collected any more", async () => {
    await requestsTool("start");
    request("1");
    filters[0].ondata({ data: text("{}") });
    await writeStorage({ "toolEnabled:read-request-body": false });
    await settle();
    expect(filters[0].disconnect).toHaveBeenCalled();
    expect(blocking()).toEqual([]);
    request("2");
    expect(filters).toHaveLength(1);
    await writeStorage({ "toolEnabled:read-request-body": true });
    await settle();
    expect(blocking()).toHaveLength(1);
    await expect(bodyTool("1", "response")).rejects.toThrow(/was not kept/);
  });

  it("need the permission to intercept requests", async () => {
    granted.delete("webRequestBlocking");
    await requestsTool("start");
    expect(blocking()).toEqual([]);
    await expect(bodyTool("1", "response")).rejects.toThrow(
      /turn "Read Request Body" off and on again/
    );
  });
});

it("logs the action and the site for the user, without the content", async () => {
  url = `${LOCAL}/app?token=abc`;
  await start();
  await consoleTool("read", { contains: "word" });
  request("9");
  await bodyTool("9", "request").catch(() => {});
  await requestsTool("stop");
  const entries = await getAuditLog();
  expect(
    entries.map(({ toolId, action }) => `${toolId} ${action}`).sort()
  ).toEqual([
    "read-request-body read",
    "read-tab-console read",
    "read-tab-console start",
    "read-tab-requests start",
    "read-tab-requests stop",
  ]);
  expect(entries.every((entry) => entry.url === LOCAL)).toBe(true);
  expect(JSON.stringify(entries)).not.toMatch(/abc|word|before the end/);
});
