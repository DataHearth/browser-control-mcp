import { Blob } from "node:buffer";
import { WebsocketClient } from "../client";

const PROTOCOL = "browser-control-mcp:v2";
const PORT = 8090;
const SERVER_NONCE = "a".repeat(64);

// WebCrypto settles outside of the fake timers: auth.test.ts covers the real functions
jest.mock("../auth", () => {
  let nonces = 0;
  const sign = (message: string, secret: string) => `${secret}:${message}`;
  return {
    createNonce: () => (++nonces).toString(16).padStart(64, "0"),
    getMessageSignature: async (message: string, secret: string) =>
      sign(message, secret),
    verifyMessageSignature: async (
      message: string,
      signature: unknown,
      secret: string
    ) => signature === sign(message, secret),
  };
});

function sign(parts: unknown[], secret: string): string {
  return `${secret}:${JSON.stringify(parts)}`;
}

class FakeWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.CONNECTING;
  send = jest.fn();

  constructor(readonly url: string) {
    super();
    FakeWebSocket.instances.push(this);
  }

  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.dispatchEvent(new Event("open"));
  }

  close(code?: number) {
    if (code !== undefined && code !== 1000 && code < 3000) {
      throw new DOMException("Browsers refuse this code", "InvalidAccessError");
    }
    this.readyState = FakeWebSocket.CLOSED;
    this.dispatchEvent(new Event("close"));
  }

  async receive(frame: unknown) {
    const data = typeof frame === "string" ? frame : JSON.stringify(frame);
    this.dispatchEvent(new MessageEvent("message", { data }));
    await jest.advanceTimersByTimeAsync(0);
  }

  get sentFrames(): any[] {
    return this.send.mock.calls.map(([data]) => JSON.parse(data));
  }

  async receiveChallenge() {
    this.open();
    await this.receive({ type: "challenge", version: 2, nonce: SERVER_NONCE });
  }

  createReady(secret: string, port = PORT) {
    const { clientNonce } = this.sentFrames[0];
    return {
      type: "ready",
      nonce: SERVER_NONCE,
      clientNonce,
      signature: sign(
        [PROTOCOL, "authenticate", "server", port, SERVER_NONCE, clientNonce],
        secret
      ),
    };
  }

  async authenticate(secret = "secret") {
    await this.receiveChallenge();
    await this.receive(this.createReady(secret));
  }

  get sessionNonce() {
    return `${SERVER_NONCE}:${this.sentFrames[0].clientNonce}`;
  }

  createCommand(sequence: number, secret = "secret") {
    const payload = { cmd: "get-tab-list", correlationId: `${sequence}` };
    const signature = sign(
      [PROTOCOL, "message", "server", this.sessionNonce, sequence, payload],
      secret
    );
    return { type: "message", sequence, payload, signature };
  }
}

describe("WebsocketClient", () => {
  const sockets = FakeWebSocket.instances;
  const fetchMock = jest.fn();
  const listener = jest.fn();
  let client: WebsocketClient;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(console, "log").mockImplementation();
    jest.spyOn(console, "error").mockImplementation();
    sockets.length = 0;
    listener.mockReset();
    fetchMock.mockReset().mockResolvedValue({});
    Object.assign(global, {
      WebSocket: FakeWebSocket,
      fetch: fetchMock,
      Blob, // The one of jsdom cannot hold a large message
    });
    client = new WebsocketClient(PORT, "secret");
    client.addMessageListener(listener);
  });

  afterEach(() => {
    client.disconnect();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  async function connect() {
    client.connect();
    await jest.advanceTimersByTimeAsync(0);
    return sockets[0];
  }

  async function expectBackOff() {
    expect(sockets).toHaveLength(1);
    expect(sockets[0].readyState).toBe(FakeWebSocket.CLOSED);
    await jest.advanceTimersByTimeAsync(28000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(4000);
    expect(sockets).toHaveLength(2);
  }

  it("should open no WebSocket until a server answers on the port", async () => {
    fetchMock.mockRejectedValue(new TypeError("NetworkError"));
    client.connect();
    await jest.advanceTimersByTimeAsync(10000);
    expect(fetchMock.mock.calls.length).toBeGreaterThan(1);
    expect(sockets).toHaveLength(0);

    fetchMock.mockResolvedValue({});
    await jest.advanceTimersByTimeAsync(2000);
    expect(sockets.map((socket) => socket.url)).toEqual([
      "ws://localhost:8090",
    ]);
  });

  it("should leave an authenticated connection alone", async () => {
    await (await connect()).authenticate();
    await jest.advanceTimersByTimeAsync(60000);
    expect(sockets).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("should reconnect within seconds of losing a server", async () => {
    const socket = await connect();
    await socket.authenticate();
    socket.close();
    await jest.advanceTimersByTimeAsync(2000);
    expect(sockets).toHaveLength(2);
  });

  it("should wait before retrying a server that refuses the WebSocket", async () => {
    (await connect()).close();
    await expectBackOff();
  });

  it("should soon retry a server that refuses the secret", async () => {
    const socket = await connect();
    await socket.receiveChallenge();
    socket.close();
    await jest.advanceTimersByTimeAsync(2000);
    expect(sockets).toHaveLength(2);
  });

  it("should wait before retrying a server that sends no challenge", async () => {
    const socket = await connect();
    socket.open();
    await jest.advanceTimersByTimeAsync(4000);
    expect(socket.readyState).toBe(FakeWebSocket.OPEN);
    await jest.advanceTimersByTimeAsync(1000);
    await expectBackOff();
  });

  it("should wait before retrying a server of another version", async () => {
    const socket = await connect();
    socket.open();
    await socket.receive({
      type: "challenge",
      version: 3,
      nonce: SERVER_NONCE,
    });
    await expectBackOff();
  });

  it("should leave a server that has another secret", async () => {
    const socket = await connect();
    await socket.authenticate("wrong secret");
    expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
    await jest.advanceTimersByTimeAsync(2000);
    expect(sockets).toHaveLength(2);
  });

  it("should refuse a handshake made for another port", async () => {
    const socket = await connect();
    await socket.receiveChallenge();
    await socket.receive(socket.createReady("secret", PORT + 1));
    expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
  });

  it("should prove that it knows the secret", async () => {
    const socket = await connect();
    await socket.receiveChallenge();
    const [{ clientNonce }] = socket.sentFrames;
    expect(clientNonce).toMatch(/^[a-f0-9]{64}$/);
    expect(socket.sentFrames).toEqual([
      {
        type: "authenticate",
        nonce: SERVER_NONCE,
        clientNonce,
        signature: sign(
          [
            PROTOCOL,
            "authenticate",
            "extension",
            PORT,
            SERVER_NONCE,
            clientNonce,
          ],
          "secret"
        ),
      },
    ]);
  });

  it("should run no command before the handshake", async () => {
    const socket = await connect();
    await socket.receiveChallenge();
    await socket.receive(socket.createCommand(1));
    expect(listener).not.toHaveBeenCalled();
    expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
  });

  it("should refuse a handshake replayed from another connection", async () => {
    const socket = await connect();
    await socket.authenticate();
    socket.close();
    await jest.advanceTimersByTimeAsync(2000);
    await sockets[1].receiveChallenge();
    await sockets[1].receive(socket.createReady("secret"));
    expect(sockets[1].readyState).toBe(FakeWebSocket.CLOSED);
  });

  it("should run signed commands in order", async () => {
    const socket = await connect();
    await socket.authenticate();
    socket.receive(socket.createCommand(1));
    await socket.receive(socket.createCommand(2));
    expect(
      listener.mock.calls.map(([command]) => command.correlationId)
    ).toEqual(["1", "2"]);
  });

  it.each<[string, (socket: FakeWebSocket) => unknown]>([
    ["malformed", () => "{"],
    ["null", () => null],
    [
      "unsigned",
      (socket) => ({ ...socket.createCommand(2), signature: undefined }),
    ],
    [
      "tampered",
      (socket) => ({ ...socket.createCommand(2), payload: { cmd: "x" } }),
    ],
    ["replayed", (socket) => socket.createCommand(1)],
    ["out-of-sequence", (socket) => socket.createCommand(3)],
  ])("should leave a server that sends a %s command", async (_, forge) => {
    const socket = await connect();
    await socket.authenticate();
    await socket.receive(socket.createCommand(1));
    await socket.receive(forge(socket));
    expect(listener).toHaveBeenCalledTimes(1);
    expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
  });

  it("should sign responses and errors, in sequence", async () => {
    const socket = await connect();
    await socket.authenticate();
    const resource = { resource: "tabs-closed", correlationId: "1" } as const;
    await Promise.all([
      client.sendResourceToServer(resource),
      client.sendErrorToServer("2", "Tab not found"),
    ]);

    const error = {
      resource: "error",
      correlationId: "2",
      errorMessage: "Tab not found",
    };
    expect(socket.sentFrames.slice(1)).toEqual(
      [resource, error].map((payload, index) => ({
        type: "message",
        sequence: index + 1,
        payload,
        signature: sign(
          [
            PROTOCOL,
            "message",
            "extension",
            socket.sessionNonce,
            index + 1,
            payload,
          ],
          "secret"
        ),
      }))
    );
  });

  it("should send nothing before the handshake", async () => {
    const socket = await connect();
    socket.open();
    await client.sendErrorToServer("1", "Tab not found");
    expect(socket.send).not.toHaveBeenCalled();
  });

  it("should keep the connection when a response is too large", async () => {
    const socket = await connect();
    await socket.authenticate();
    await expect(
      client.sendErrorToServer("1", "x".repeat(64 * 1024 * 1024))
    ).rejects.toThrow("too large");

    await client.sendErrorToServer("1", "Response too large");
    expect(socket.sentFrames.at(-1).sequence).toBe(1);
  });

  it("should reconnect at once with a new secret", async () => {
    const socket = await connect();
    await socket.authenticate();
    socket.receive(socket.createCommand(1));
    client.setSecret("new secret");
    await jest.advanceTimersByTimeAsync(0);
    await socket.receive(socket.createCommand(1));
    expect(listener).not.toHaveBeenCalled();
    expect(socket.readyState).toBe(FakeWebSocket.CLOSED);

    expect(sockets).toHaveLength(2);
    await sockets[1].authenticate("new secret");
    await sockets[1].receive(sockets[1].createCommand(1, "new secret"));
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("should stop waiting for a server when the secret changes", async () => {
    (await connect()).close();
    expect(sockets).toHaveLength(1);
    client.setSecret("new secret");
    await jest.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(2);
  });

  it("should keep the connection when the secret stays the same", async () => {
    const socket = await connect();
    await socket.authenticate();
    client.setSecret("secret");
    await jest.advanceTimersByTimeAsync(2000);
    expect(socket.readyState).toBe(FakeWebSocket.OPEN);
    expect(sockets).toHaveLength(1);
  });
});
