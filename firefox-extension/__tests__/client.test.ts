import { WebsocketClient } from "../client";

jest.mock("../auth", () => ({
  getMessageSignature: async (message: string, secret: string) =>
    `${secret}:${message}`,
}));

class FakeWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.CONNECTING;

  constructor(readonly url: string) {
    super();
    FakeWebSocket.instances.push(this);
  }

  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.dispatchEvent(new Event("open"));
  }

  close() {
    this.readyState = FakeWebSocket.CLOSED;
    this.dispatchEvent(new Event("close"));
  }

  send = jest.fn();

  receive(payload: object, secret: string) {
    const signature = `${secret}:${JSON.stringify(payload)}`;
    this.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({ payload, signature }),
      })
    );
  }
}

describe("WebsocketClient", () => {
  const sockets = FakeWebSocket.instances;
  const fetchMock = jest.fn();
  let client: WebsocketClient;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(console, "log").mockImplementation();
    sockets.length = 0;
    fetchMock.mockReset().mockResolvedValue({});
    Object.assign(global, { WebSocket: FakeWebSocket, fetch: fetchMock });
    client = new WebsocketClient(8090, "secret");
  });

  afterEach(() => {
    client.disconnect();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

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

  it("should leave an open connection alone", async () => {
    client.connect();
    await jest.advanceTimersByTimeAsync(0);
    sockets[0].open();
    await jest.advanceTimersByTimeAsync(60000);
    expect(sockets).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("should reconnect within seconds of losing a server", async () => {
    client.connect();
    await jest.advanceTimersByTimeAsync(0);
    sockets[0].open();
    sockets[0].close();
    await jest.advanceTimersByTimeAsync(2000);
    expect(sockets).toHaveLength(2);
  });

  it("should drop the old secret on an open connection", async () => {
    jest.spyOn(console, "error").mockImplementation();
    const listener = jest.fn();
    client.addMessageListener(listener);
    client.connect();
    await jest.advanceTimersByTimeAsync(0);
    sockets[0].open();

    client.setSecret("new secret");
    sockets[0].receive({ correlationId: "1" }, "secret");
    await jest.advanceTimersByTimeAsync(0);
    expect(listener).not.toHaveBeenCalled();
    expect(sockets[0].send).toHaveBeenCalledWith(
      expect.stringContaining("Invalid message signature")
    );

    sockets[0].receive({ correlationId: "2" }, "new secret");
    await jest.advanceTimersByTimeAsync(0);
    expect(listener).toHaveBeenCalledWith({ correlationId: "2" });
  });

  it("should wait before retrying a server that refuses the WebSocket", async () => {
    client.connect();
    await jest.advanceTimersByTimeAsync(0);
    sockets[0].close();
    await jest.advanceTimersByTimeAsync(28000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(4000);
    expect(sockets).toHaveLength(2);
  });
});
