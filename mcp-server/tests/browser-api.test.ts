import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { on, once } from "node:events";
import { afterEach, beforeEach, mock, test } from "node:test";
import WebSocket from "ws";
import { BrowserAPI } from "../browser-api";

const SECRET = "test secret";
const PROTOCOL = "browser-control-mcp:v2";

function sign(parts: unknown[], secret = SECRET): string {
  return createHmac("sha256", secret)
    .update(JSON.stringify(parts))
    .digest("hex");
}

let api: BrowserAPI;
let sockets: WebSocket[];

beforeEach(async () => {
  mock.method(console, "error", () => {});
  // No test may pass thanks to a timeout that it does not trigger
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  delete process.env.CONTAINERIZED;
  process.env.EXTENSION_SECRET = SECRET;
  process.env.EXTENSION_PORT = "0";
  sockets = [];
  api = new BrowserAPI();
  await api.init();
});

afterEach(async () => {
  sockets.forEach((socket) => socket.terminate());
  const servers: WebSocket.Server[] = (api as any).wsServers;
  const connections = servers.flatMap((server) => [...server.clients]);
  const closed = Promise.all(connections.map((c) => once(c, "close")));
  api.close();
  // Clearing a faked timer after the reset would corrupt those of the next test
  await closed;
  mock.timers.reset();
  mock.restoreAll();
});

function openSocket(origin?: string): WebSocket {
  const url = `ws://127.0.0.1:${api.getSelectedPort()}`;
  const socket = new WebSocket(url, { origin });
  sockets.push(socket);
  return socket;
}

async function connect(origin?: string) {
  const socket = openSocket(origin);
  const messages = on(socket, "message");
  const nextFrame = async () =>
    JSON.parse((await messages.next()).value[0].toString());
  const challenge = await nextFrame();
  assert.equal(challenge.type, "challenge");
  assert.equal(challenge.version, 2);
  return { socket, nextFrame, serverNonce: challenge.nonce as string };
}

function createProof(
  serverNonce: string,
  { secret = SECRET, port = api.getSelectedPort() } = {}
) {
  const clientNonce = randomBytes(32).toString("hex");
  return {
    type: "authenticate",
    nonce: serverNonce,
    clientNonce,
    signature: sign(
      [PROTOCOL, "authenticate", "extension", port, serverNonce, clientNonce],
      secret
    ),
  };
}

type Connection = Awaited<ReturnType<typeof connect>>;

async function authenticate(connection: Connection) {
  const { socket, nextFrame, serverNonce } = connection;
  const proof = createProof(serverNonce);
  const { clientNonce } = proof;
  socket.send(JSON.stringify(proof));
  assert.deepEqual(await nextFrame(), {
    type: "ready",
    nonce: serverNonce,
    clientNonce,
    signature: sign([
      PROTOCOL,
      "authenticate",
      "server",
      api.getSelectedPort(),
      serverNonce,
      clientNonce,
    ]),
  });

  const nonce = `${serverNonce}:${clientNonce}`;
  const createFrame = (sequence: number, payload: object) => ({
    type: "message",
    sequence,
    payload,
    signature: sign([
      PROTOCOL,
      "message",
      "extension",
      nonce,
      sequence,
      payload,
    ]),
  });
  return { socket, nextFrame, nonce, proof, createFrame };
}

async function connectExtension() {
  return authenticate(await connect());
}

type Extension = Awaited<ReturnType<typeof connectExtension>>;

async function assertServes(extension: Extension, sequence = 1) {
  const tabs = api.getTabList();
  const { payload } = await extension.nextFrame();
  extension.socket.send(
    JSON.stringify(
      extension.createFrame(sequence, {
        resource: "tabs",
        correlationId: payload.correlationId,
        tabs: [{ id: 7 }],
      })
    )
  );
  assert.deepEqual(await tabs, [{ id: 7 }]);
}

async function assertRefused(socket: WebSocket) {
  const [error] = await once(socket, "error");
  assert.match(error.message, /Unexpected server response: 401/);
}

test("sends no command before the handshake", async () => {
  const { socket } = await connect();
  const onMessage = mock.fn();
  socket.on("message", onMessage);

  await assert.rejects(api.getTabList(), (error: Error) => {
    assert.match(error.message, /Firefox extension is not connected/);
    assert.match(error.message, /same version/);
    assert.match(error.message, /EXTENSION_SECRET/);
    return true;
  });

  socket.ping();
  await once(socket, "pong");
  assert.equal(onMessage.mock.callCount(), 0);
});

test("signs commands for the session, in sequence", async () => {
  const extension = await connectExtension();
  for (const sequence of [1, 2]) {
    const tabs = api.getTabList();
    const frame = await extension.nextFrame();
    const { payload } = frame;
    assert.equal(payload.cmd, "get-tab-list");
    assert.deepEqual(frame, {
      type: "message",
      sequence,
      payload,
      signature: sign([
        PROTOCOL,
        "message",
        "server",
        extension.nonce,
        sequence,
        payload,
      ]),
    });
    const { correlationId } = payload;
    const response = { resource: "tabs", correlationId, tabs: [] };
    extension.socket.send(
      JSON.stringify(extension.createFrame(sequence, response))
    );
    assert.deepEqual(await tabs, []);
  }
});

test("refuses a proof made with another secret", async () => {
  const { socket, serverNonce } = await connect();
  socket.send(
    JSON.stringify(createProof(serverNonce, { secret: "wrong secret" }))
  );
  await once(socket, "close");
  await assert.rejects(api.getTabList(), /not connected/);
});

test("refuses a proof that the extension made for another port", async () => {
  const { socket, serverNonce } = await connect();
  const port = api.getSelectedPort()! - 1;
  socket.send(JSON.stringify(createProof(serverNonce, { port })));
  await once(socket, "close");
  await assert.rejects(api.getTabList(), /not connected/);
});

test("refuses a proof replayed on another connection", async () => {
  const { socket, proof } = await connectExtension();
  socket.close();
  await once(socket, "close");

  const other = await connect();
  other.socket.send(JSON.stringify(proof));
  await once(other.socket, "close");
  await assert.rejects(api.getTabList(), /not connected/);
});

test("refuses new connections while an extension is connected", async () => {
  const extension = await connectExtension();
  await assertRefused(openSocket());
  await assertServes(extension);
});

test("does not let a pending connection displace the extension", async () => {
  const pending = await connect();
  const extension = await connectExtension();
  pending.socket.send(JSON.stringify(createProof(pending.serverNonce)));
  await once(pending.socket, "close");
  await assertServes(extension);
});

test("accepts an extension again once the first one left", async () => {
  const { socket } = await connectExtension();
  socket.close();
  await once(socket, "close");
  await assertServes(await connectExtension());
});

test("accepts the origin of an extension and refuses those of websites", async () => {
  await assertRefused(openSocket("https://example.com"));
  await assertRefused(openSocket("http://localhost:8089"));
  await assertRefused(openSocket("null"));
  await connect("moz-extension://1f0e4a3c-7c1b-4c55-9a43-0e5f0c1d2b3a");
});

test("makes room for a new connection by closing the oldest pending one", async () => {
  const pending = [];
  for (let i = 0; i < 8; i++) {
    pending.push(await connect());
  }
  const closed = once(pending[0].socket, "close");
  const extension = await connectExtension();
  await closed;
  assert.equal(pending[1].socket.readyState, WebSocket.OPEN);
  await assertServes(extension);
});

test("does not count closed connections as pending", async () => {
  const pending = await connect();
  for (let i = 0; i < 8; i++) {
    const { socket } = await connect();
    socket.close();
    await once(socket, "close");
  }
  await assertServes(await authenticate(pending));
});

test("closes a connection that does not authenticate in time", async () => {
  const { socket } = await connect();
  mock.timers.tick(5000);
  await once(socket, "close");
});

test("keeps an authenticated extension past the handshake timeout", async () => {
  const extension = await connectExtension();
  mock.timers.tick(5000);
  await assertServes(extension);
});

test("limits the size of messages before the handshake only", async () => {
  const pending = await connect();
  const proof = createProof(pending.serverNonce);
  const pad = "x".repeat(5 * 1024);
  pending.socket.send(JSON.stringify({ ...proof, pad }));
  await once(pending.socket, "close");

  const { socket, nextFrame, createFrame } = await connectExtension();
  const screenshot = api.captureScreenshot(1, "png", 100, 2);
  const { correlationId } = (await nextFrame()).payload;
  const imageData = "x".repeat(20 * 1024 * 1024);
  socket.send(
    JSON.stringify(
      createFrame(1, { resource: "screenshot", correlationId, imageData })
    )
  );
  assert.equal((await screenshot).imageData.length, imageData.length);
});

for (const message of ["{", "null", "[]", '{"type":"message"}']) {
  test(`survives the invalid message ${message}`, async () => {
    const pending = await connect();
    pending.socket.send(message);
    await once(pending.socket, "close");

    const { socket } = await connectExtension();
    socket.send(message);
    await once(socket, "close");

    await assertServes(await connectExtension());
  });
}

test("survives a frame that breaks the WebSocket protocol", async () => {
  const { socket } = await connect();
  // An unmasked frame, which a client must not send
  (socket as any)._socket.write(Buffer.from([0x81, 0x01, 0x78]));
  await once(socket, "close");
  await assertServes(await connectExtension());
});

test("does not log the content of messages", async () => {
  const { socket } = await connectExtension();
  socket.send("private content");
  await once(socket, "close");
  const { calls } = (console.error as unknown as { mock: any }).mock;
  assert.ok(calls.length > 0);
  assert.doesNotMatch(
    JSON.stringify(calls.map((call: any) => call.arguments.map(String))),
    /private/
  );
});

test("limits how often it logs refused connections", async () => {
  const { mock: log } = console.error as unknown as { mock: any };
  const refuse = async () => {
    const { socket } = await connect();
    socket.send("{");
    await once(socket, "close");
    return log.calls.filter((call: any) => /^Closed a/.test(call.arguments[0]))
      .length;
  };
  assert.equal(await refuse(), 1);
  assert.equal(await refuse(), 1);
  mock.timers.tick(60000);
  assert.equal(await refuse(), 2);
});

const forgeries: Record<string, (frame: any) => object> = {
  "an unsigned response": ({ signature, ...frame }) => frame,
  "a tampered response": (frame) => ({
    ...frame,
    payload: { ...frame.payload, tabs: [{ id: 666 }] },
  }),
  "an unsigned error": ({ payload }) => ({
    correlationId: payload.correlationId,
    errorMessage: "injected",
  }),
  "an unsigned error in a message": ({ signature, ...frame }) => ({
    ...frame,
    payload: {
      resource: "error",
      correlationId: frame.payload.correlationId,
      errorMessage: "injected",
    },
  }),
};

for (const [name, forge] of Object.entries(forgeries)) {
  test(`does not answer a request with ${name}`, async () => {
    const { socket, nextFrame, createFrame } = await connectExtension();
    const rejected = assert.rejects(
      api.getTabList(),
      /disconnected before answering/
    );
    const { correlationId } = (await nextFrame()).payload;
    const frame = createFrame(1, { resource: "tabs", correlationId, tabs: [] });
    socket.send(JSON.stringify(forge(frame)));
    await rejected;
  });
}

test("refuses a response out of sequence", async () => {
  const { socket, nextFrame, createFrame } = await connectExtension();
  const rejected = assert.rejects(
    api.getTabList(),
    /disconnected before answering/
  );
  const { correlationId } = (await nextFrame()).payload;
  socket.send(
    JSON.stringify(createFrame(2, { resource: "tabs", correlationId }))
  );
  await rejected;
});

test("closes the connection on a replayed response", async () => {
  const { socket, nextFrame, createFrame } = await connectExtension();
  const tabs = api.getTabList();
  const { correlationId } = (await nextFrame()).payload;
  const frame = JSON.stringify(
    createFrame(1, { resource: "tabs", correlationId, tabs: [] })
  );
  socket.send(frame);
  await tabs;
  socket.send(frame);
  await once(socket, "close");
});

test("rejects a request with the signed error of the extension", async () => {
  const { socket, nextFrame, createFrame } = await connectExtension();
  const rejected = assert.rejects(api.getTabList(), new Error("Tab not found"));
  const { correlationId } = (await nextFrame()).payload;
  socket.send(
    JSON.stringify(
      createFrame(1, {
        resource: "error",
        correlationId,
        errorMessage: "Tab not found",
      })
    )
  );
  await rejected;
});

test("ignores late and unknown responses", async () => {
  const extension = await connectExtension();
  const rejected = assert.rejects(
    api.getTabList(),
    new Error("Timed out waiting for response")
  );
  const { correlationId } = (await extension.nextFrame()).payload;
  mock.timers.tick(1000);
  await rejected;

  const { socket, createFrame } = extension;
  const late = { resource: "tabs", correlationId, tabs: [] };
  const unknown = { resource: "error", correlationId: "x", errorMessage: "x" };
  socket.send(JSON.stringify(createFrame(1, late)));
  socket.send(JSON.stringify(createFrame(2, unknown)));
  await assertServes(extension, 3);
});

test("rejects pending requests as soon as the extension disconnects", async () => {
  const { socket, nextFrame } = await connectExtension();
  const rejected = Promise.all([
    assert.rejects(api.getTabList(), /disconnected before answering/),
    assert.rejects(api.closeTabs([1]), /disconnected before answering/),
  ]);
  await nextFrame();
  socket.terminate();
  await rejected;
});

const slowCalls: [string, number, () => Promise<unknown>][] = [
  ["tab-content", 10000, () => api.getTabContent(1, 0)],
  ["find-highlight-result", 10000, () => api.findHighlight(1, "a")],
  [
    "page-elements",
    10000,
    () => api.readPage({ cmd: "read-page", tabId: 1, filter: "all" }),
  ],
  [
    "window-resized",
    10000,
    () => api.resizeWindow({ tabId: 1, width: 800, height: 600 }),
  ],
  [
    "opened-tab-id",
    10000,
    () => api.openTab("https://example.com", { newWindow: true }),
  ],
  // The extension itself answers after 20 seconds at most
  ["tab-navigated", 25000, () => api.navigateTab({ tabId: 1, action: "back" })],
  // Here after 23 seconds at most: 10 to reach the page, 10 for the effect of the action, then
  // the wait for an icon and the last answer of the page
  [
    "action-done",
    25000,
    () =>
      api.performAction({
        cmd: "hover-element",
        tabId: 1,
        target: { ref: "a-1" },
      }),
  ],
  ["page-scrolled", 25000, () => api.scrollPage({ tabId: 1 })],
  // With a reload, which is waited for as a navigation is
  [
    "capture-state",
    30000,
    () =>
      api.changeCapture({ cmd: "read-tab-console", tabId: 1, action: "start" }),
  ],
  ["console-entries", 10000, () => api.readConsole({ tabId: 1 })],
  ["tab-requests", 10000, () => api.readRequests({ tabId: 1 })],
  ["request-details", 10000, () => api.readRequestDetails(1, "r1")],
  [
    "request-body",
    10000,
    () => api.readRequestBody({ tabId: 1, requestId: "r1", part: "response" }),
  ],
];

for (const [resource, timeout, call] of slowCalls) {
  test(`waits ${timeout} ms for the response "${resource}"`, async () => {
    const { socket, nextFrame, createFrame } = await connectExtension();
    const answered = call();
    const { correlationId } = (await nextFrame()).payload;
    mock.timers.tick(timeout - 1);
    const response = { resource, correlationId };
    socket.send(JSON.stringify(createFrame(1, response)));
    await answered;

    const rejected = assert.rejects(call(), /Timed out/);
    await nextFrame();
    mock.timers.tick(timeout);
    await rejected;
  });
}

const upload = {
  tabId: 1,
  ref: "a-1",
  files: [
    {
      name: "a.txt",
      type: "text/plain",
      lastModified: 5,
      data: "cHJpdmF0ZQ==",
    },
  ],
};

test("sends the content of files once the extension accepted the rest", async () => {
  const { socket, nextFrame, createFrame } = await connectExtension();
  let isRead = false;
  const uploaded = api.uploadFiles({ tabId: 1, ref: "a-1" }, async () => {
    isRead = true;
    return upload.files;
  });
  const respond = (sequence: number, resource: string, correlationId: string) =>
    socket.send(
      JSON.stringify(createFrame(sequence, { resource, correlationId }))
    );
  const first = (await nextFrame()).payload;
  assert.equal(first.cmd, "check-upload");
  assert.deepEqual(first.files, []);
  assert.equal(isRead, false);
  respond(1, "upload-checked", first.correlationId);
  const check = (await nextFrame()).payload;
  assert.deepEqual(check, {
    cmd: "check-upload",
    correlationId: check.correlationId,
    tabId: 1,
    ref: "a-1",
    files: [{ name: "a.txt", type: "text/plain", lastModified: 5 }],
  });
  respond(2, "upload-checked", check.correlationId);
  const { correlationId, ...command } = (await nextFrame()).payload;
  assert.deepEqual(command, { cmd: "upload-files", ...upload });
  respond(3, "action-done", correlationId);
  await uploaded;
});

test("does not read the files that the extension would refuse", async () => {
  const extension = await connectExtension();
  const { socket, nextFrame, createFrame } = extension;
  const readFiles = () => assert.fail("The files were read");
  const refused = assert.rejects(
    api.uploadFiles({ tabId: 1, ref: "a-1" }, readFiles),
    /disabled/
  );
  const { correlationId } = (await nextFrame()).payload;
  const errorMessage = "The tool is disabled";
  socket.send(
    JSON.stringify(
      createFrame(1, { resource: "error", correlationId, errorMessage })
    )
  );
  await refused;
  await assertServes(extension, 2);
});

test("keeps the content of files that the extension refuses", async () => {
  const extension = await connectExtension();
  const { socket, nextFrame, createFrame } = extension;
  const refused = assert.rejects(
    api.uploadFiles({ tabId: 1, ref: "a-1" }, async () => upload.files),
    /takes a single file/
  );
  const { correlationId: first } = (await nextFrame()).payload;
  const checked = { resource: "upload-checked", correlationId: first };
  socket.send(JSON.stringify(createFrame(1, checked)));
  const { correlationId } = (await nextFrame()).payload;
  const errorMessage = "That field takes a single file";
  socket.send(
    JSON.stringify(
      createFrame(2, { resource: "error", correlationId, errorMessage })
    )
  );
  await refused;
  // The next message is another command
  await assertServes(extension, 3);
});

test("sends the options of the commands", async () => {
  const { nextFrame } = await connectExtension();
  const region = { x: 1, y: 2, width: 3, height: 4 };
  const click = {
    cmd: "click-element",
    tabId: 1,
    target: { x: 5, y: 6 },
    button: "left",
    count: 2,
  } as const;
  const modifiedClick = {
    ...click,
    cmd: "click-with-modifiers" as const,
    modifiers: ["ctrl" as const],
  };
  const read = {
    cmd: "read-page",
    tabId: 1,
    filter: "interactive",
    ref: "a-1",
  } as const;
  const search = { ...read, cmd: "search-page", text: "Save" } as const;
  const calls = [
    api.openTab("https://example.com", { newWindow: true, width: 800 }),
    api.navigateTab({ tabId: 1, action: "goto", url: "https://example.com" }),
    api.readPage(read),
    api.readPage(search),
    api.captureScreenshot(1, "png", 70, 1, region),
    api.performAction(click),
    api.performAction(modifiedClick),
    api.scrollPage({ tabId: 1, direction: "up", amount: 10 }),
    api.readConsole({ tabId: 1, level: "error", after: 3 }),
    api.readRequests({ tabId: 1, failedOnly: true }),
    api.readRequestDetails(1, "r1"),
    api.readRequestBody({ tabId: 1, requestId: "r1", part: "request" }),
  ];
  calls.forEach((call) => call.catch(() => {}));
  for (const expected of [
    {
      cmd: "open-tab",
      url: "https://example.com",
      newWindow: true,
      width: 800,
    },
    {
      cmd: "navigate-tab",
      tabId: 1,
      action: "goto",
      url: "https://example.com",
    },
    read,
    search,
    {
      cmd: "capture-screenshot",
      tabId: 1,
      format: "png",
      quality: 70,
      scale: 1,
      region,
    },
    click,
    modifiedClick,
    { cmd: "scroll-page", tabId: 1, direction: "up", amount: 10 },
    {
      cmd: "read-tab-console",
      action: "read",
      tabId: 1,
      level: "error",
      after: 3,
    },
    { cmd: "read-tab-requests", action: "read", tabId: 1, failedOnly: true },
    { cmd: "read-tab-requests", action: "read", tabId: 1, requestId: "r1" },
    {
      cmd: "read-request-body",
      tabId: 1,
      requestId: "r1",
      part: "request",
    },
  ]) {
    const { correlationId, ...command } = (await nextFrame()).payload;
    assert.deepEqual(command, expected);
  }
});
