import WebSocket from "ws";
import type {
  ActionDoneExtensionMessage,
  CheckUploadServerMessage,
  ClickElementServerMessage,
  ClickWithModifiersServerMessage,
  DragElementServerMessage,
  ExtensionMessage,
  BrowserTab,
  BrowserHistoryItem,
  CaptureStateExtensionMessage,
  ConsoleEntriesExtensionMessage,
  ServerMessage,
  TabContentExtensionMessage,
  ServerMessageRequest,
  ExtensionError,
  HoverElementServerMessage,
  ScreenshotExtensionMessage,
  NavigateTabServerMessage,
  OpenTabServerMessage,
  PageElementsExtensionMessage,
  PageScrolledExtensionMessage,
  PressKeyServerMessage,
  ReadPageServerMessage,
  SearchPageServerMessage,
  ReadRequestBodyServerMessage,
  ReadTabConsoleServerMessage,
  ReadTabRequestsServerMessage,
  RequestBodyExtensionMessage,
  RequestDetailsExtensionMessage,
  ResizeWindowServerMessage,
  ScreenshotRegion,
  ScrollPageServerMessage,
  SelectOptionsServerMessage,
  TabNavigatedExtensionMessage,
  TabRequestsExtensionMessage,
  TypeTextServerMessage,
  InsertTextServerMessage,
  UploadedFile,
  UploadFilesServerMessage,
  WindowResizedExtensionMessage,
} from "@browser-control-mcp/common";
import * as crypto from "crypto";
import { once } from "events";
import type { IncomingMessage } from "http";
import type { Socket } from "net";

// The extension looks for servers on these ports: keep equal to WS_PORT_RANGE in
// firefox-extension/extension-config.ts.
const WS_PORT_RANGE = Array.from({ length: 10 }, (_, i) => 8089 + i);
const EXTENSION_RESPONSE_TIMEOUT_MS = 1000;
// Capturing may foreground the tab, wait for it to paint, encode the image and transfer a
// payload orders of magnitude larger than the other responses.
const SCREENSHOT_RESPONSE_TIMEOUT_MS = 10000;
// Firefox only answers once the page is parsed
const PAGE_RESPONSE_TIMEOUT_MS = 10000;
// Opening a window or changing its state is slower than anything done to a tab
const WINDOW_RESPONSE_TIMEOUT_MS = 10000;
// Above the time the extension itself waits for a page to load: see LOAD_TIMEOUT_MS in
// firefox-extension/navigation.ts.
const NAVIGATION_RESPONSE_TIMEOUT_MS = 25000;
// Above the time that the extension itself takes at most, about 29 seconds: see the timeouts of
// firefox-extension/page-actions.ts and new-tabs.ts, and the wait for an icon in page-access.ts.
const ACTION_RESPONSE_TIMEOUT_MS = 32000;
// Starting a capture may reload the page, which is waited for as a navigation is
const CAPTURE_RESPONSE_TIMEOUT_MS = 30000;

// Keep these equal to their counterparts in firefox-extension/client.ts.
const PROTOCOL = "browser-control-mcp:v2";
const PROTOCOL_VERSION = 2;
const MAX_MESSAGE_BYTES = 64 * 1024 * 1024;

// What a connection may use before it proves that it knows the secret
const HANDSHAKE_TIMEOUT_MS = 5000;
const MAX_HANDSHAKE_BYTES = 4 * 1024;
const MAX_PENDING_CONNECTIONS = 8;
const REFUSAL_LOG_INTERVAL_MS = 60000;

const NOT_CONNECTED_MESSAGE =
  "The Firefox extension is not connected. Check that Firefox is running with the extension " +
  "enabled, that the extension and the MCP server have the same version, and that " +
  "EXTENSION_SECRET matches the secret key on the extension's options page.";

// The one connection that completed the handshake
interface ExtensionPeer {
  connection: WebSocket;
  nonce: string;
  sent: number;
  received: number;
}

interface ExtensionRequestResolver<T extends ExtensionMessage["resource"]> {
  resource: T;
  resolve: (value: Extract<ExtensionMessage, { resource: T }>) => void;
  reject: (reason: Error) => void;
  timer: NodeJS.Timeout;
}

type ActionServerMessage =
  | ClickElementServerMessage
  | ClickWithModifiersServerMessage
  | HoverElementServerMessage
  | DragElementServerMessage
  | TypeTextServerMessage
  | InsertTextServerMessage
  | SelectOptionsServerMessage
  | PressKeyServerMessage
  | UploadFilesServerMessage;

type CaptureServerMessage = (
  | ReadTabConsoleServerMessage
  | ReadTabRequestsServerMessage
) & { action: "start" | "stop" };

export class BrowserAPI {
  private peer: ExtensionPeer | null = null;
  private pendingConnections: Set<WebSocket> = new Set();
  private wsServers: WebSocket.Server[] = [];
  private sharedSecret: string | null = null;
  private lastRefusalLog = -Infinity;

  // Map to persist the request to the extension. It maps the request correlationId
  // to a resolver, fulfulling a promise created when sending a message to the extension.
  private extensionRequestMap: Map<
    string,
    ExtensionRequestResolver<ExtensionMessage["resource"]>
  > = new Map();

  async init() {
    const { secret, ports } = readConfig();
    if (!secret) {
      throw new Error(
        "EXTENSION_SECRET env var missing. See the extension's options page."
      );
    }
    this.sharedSecret = secret;

    // Bind explicitly to both loopback addresses so Firefox connects regardless of how
    // it resolves "localhost". On Linux, getaddrinfo("localhost") often returns ::1
    // before 127.0.0.1; binding only to "localhost" then yields an IPv6-only listener
    // and IPv4 connect attempts get refused. Listening on 127.0.0.1 *and* ::1 keeps
    // the server loopback-only (unlike "::"/"0.0.0.0", which would expose external
    // interfaces), while accepting both IPv4 and IPv6 clients.
    const hosts = process.env.CONTAINERIZED
      ? ["0.0.0.0"]
      : ["127.0.0.1", "::1"];

    for (const port of ports) {
      if (await this.listen(hosts, port)) {
        return;
      }
    }
    throw new Error(
      ports.length === 1
        ? `Configured port ${ports[0]} is already in use. Please configure a different port.`
        : `Every port from ${ports[0]} to ${ports.at(-1)} is already in use. Please configure a port.`
    );
  }

  // Resolves with false when the port is taken on any of the hosts. Binding is the
  // check itself: servers that start together would all find the same port free.
  private async listen(hosts: string[], port: number): Promise<boolean> {
    for (const host of hosts) {
      const wsServer = new WebSocket.Server({
        host,
        port,
        maxPayload: MAX_MESSAGE_BYTES,
        verifyClient: ({ req }: { req: IncomingMessage }) =>
          isExtensionOrigin(req.headers.origin) && !this.isExtensionConnected(),
      });
      wsServer.on("connection", (connection, request) =>
        this.handleConnection(connection, request.socket)
      );
      try {
        await once(wsServer, "listening");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") {
          this.close();
          return false;
        }
        // Such as ::1 on a machine without IPv6
        console.error(`WebSocket server error on ${host}:${port}:`, error);
        continue;
      }
      wsServer.on("error", (error) => {
        console.error(`WebSocket server error on ${host}:${port}:`, error);
      });
      console.error(`Started WebSocket server on ${host}:${port}`);
      this.wsServers.push(wsServer);
    }
    return this.wsServers.length > 0;
  }

  private handleConnection(connection: WebSocket, socket: Socket) {
    const nonce = crypto.randomBytes(32).toString("hex");
    const port = socket.localPort;
    const refuse = () => {
      this.logRefusal();
      connection.terminate();
    };
    const timer = setTimeout(refuse, HANDSHAKE_TIMEOUT_MS);
    // maxPayload applies to the whole server, and has to let screenshots through
    let handshakeBytes = 0;
    const limitHandshakeBytes = (chunk: Buffer) => {
      handshakeBytes += chunk.length;
      if (handshakeBytes > MAX_HANDSHAKE_BYTES) {
        refuse();
      }
    };
    socket.on("data", limitHandshakeBytes);

    // Refusing the new connection instead would let idle ones keep the extension out
    if (this.pendingConnections.size >= MAX_PENDING_CONNECTIONS) {
      const [oldest] = this.pendingConnections;
      this.pendingConnections.delete(oldest);
      oldest.terminate();
    }
    this.pendingConnections.add(connection);

    const endHandshake = () => {
      clearTimeout(timer);
      socket.off("data", limitHandshakeBytes);
      this.pendingConnections.delete(connection);
    };

    connection.on("message", (message) => {
      // Frames that were already received are still emitted after terminate()
      if (connection.readyState !== WebSocket.OPEN) {
        return;
      }
      try {
        const frame = JSON.parse(message.toString());
        if (this.peer?.connection === connection) {
          this.handlePeerFrame(this.peer, frame);
        } else {
          this.authenticate(connection, port, nonce, frame);
          endHandshake();
        }
      } catch {
        // The error stays out of the log: those of JSON.parse quote the message
        refuse();
      }
    });
    connection.on("close", () => {
      endHandshake();
      if (this.peer?.connection === connection) {
        this.detachPeer();
      }
    });
    // Without a listener, a malformed or oversized frame would end the process
    connection.on("error", () => connection.terminate());

    connection.send(
      JSON.stringify({ type: "challenge", version: PROTOCOL_VERSION, nonce })
    );
  }

  // Both proofs cover the port: a program listening on another one could otherwise relay
  // them between the extension and this server, then read everything they exchange.
  private authenticate(
    connection: WebSocket,
    port: number | undefined,
    nonce: string,
    frame: any
  ) {
    const { type, clientNonce, signature } = frame;
    if (
      this.isExtensionConnected() ||
      type !== "authenticate" ||
      frame.nonce !== nonce ||
      typeof clientNonce !== "string" ||
      !/^[a-f0-9]{64}$/.test(clientNonce) ||
      !this.verifySignature(
        [PROTOCOL, "authenticate", "extension", port, nonce, clientNonce],
        signature
      )
    ) {
      throw new Error("Authentication failed");
    }

    // The previous peer may be closing, its "close" event still to come
    this.detachPeer();
    this.peer = {
      connection,
      nonce: `${nonce}:${clientNonce}`,
      sent: 0,
      received: 0,
    };
    connection.send(
      JSON.stringify({
        type: "ready",
        nonce,
        clientNonce,
        signature: this.createSignature([
          PROTOCOL,
          "authenticate",
          "server",
          port,
          nonce,
          clientNonce,
        ]),
      })
    );
    console.error("Firefox extension connected");
  }

  private handlePeerFrame(peer: ExtensionPeer, frame: any) {
    const { type, sequence, payload, signature } = frame;
    if (
      type !== "message" ||
      sequence !== peer.received + 1 ||
      !this.verifySignature(
        [PROTOCOL, "message", "extension", peer.nonce, sequence, payload],
        signature
      )
    ) {
      throw new Error("Invalid message signature or sequence");
    }
    peer.received = sequence;

    if (isErrorMessage(payload)) {
      this.handleExtensionError(payload);
    } else {
      this.handleDecodedExtensionMessage(payload);
    }
  }

  private logRefusal() {
    const now = Date.now();
    if (now - this.lastRefusalLog < REFUSAL_LOG_INTERVAL_MS) {
      return;
    }
    this.lastRefusalLog = now;
    console.error(
      "Closed a connection that did not follow the protocol. If it was the Firefox " +
        "extension, check that both versions are the same and that EXTENSION_SECRET is up to date."
    );
  }

  private isExtensionConnected(): boolean {
    return this.peer?.connection.readyState === WebSocket.OPEN;
  }

  private detachPeer() {
    this.peer = null;
    for (const { reject, timer } of this.extensionRequestMap.values()) {
      clearTimeout(timer);
      reject(new Error("The Firefox extension disconnected before answering"));
    }
    this.extensionRequestMap.clear();
  }

  close() {
    this.detachPeer();
    for (const wsServer of this.wsServers) {
      wsServer.clients.forEach((client) => client.terminate());
      wsServer.close();
    }
    this.wsServers = [];
  }

  getSelectedPort() {
    const address = this.wsServers[0]?.address();
    return typeof address === "object" ? address?.port : undefined;
  }

  async openTab(
    url: string,
    options: Pick<OpenTabServerMessage, "newWindow" | "width" | "height"> = {}
  ): Promise<number | undefined> {
    const correlationId = this.sendMessageToExtension({
      cmd: "open-tab",
      url,
      ...options,
    });
    const message = await this.waitForResponse(
      correlationId,
      "opened-tab-id",
      options.newWindow ? WINDOW_RESPONSE_TIMEOUT_MS : undefined
    );
    return message.tabId;
  }

  async navigateTab(
    request: Omit<NavigateTabServerMessage, "cmd">
  ): Promise<TabNavigatedExtensionMessage> {
    const correlationId = this.sendMessageToExtension({
      cmd: "navigate-tab",
      ...request,
    });
    return await this.waitForResponse(
      correlationId,
      "tab-navigated",
      NAVIGATION_RESPONSE_TIMEOUT_MS
    );
  }

  async resizeWindow(
    request: Omit<ResizeWindowServerMessage, "cmd">
  ): Promise<WindowResizedExtensionMessage> {
    const correlationId = this.sendMessageToExtension({
      cmd: "resize-window",
      ...request,
    });
    return await this.waitForResponse(
      correlationId,
      "window-resized",
      WINDOW_RESPONSE_TIMEOUT_MS
    );
  }

  async readPage(
    request: ReadPageServerMessage | SearchPageServerMessage
  ): Promise<PageElementsExtensionMessage> {
    const correlationId = this.sendMessageToExtension(request);
    return await this.waitForResponse(
      correlationId,
      "page-elements",
      PAGE_RESPONSE_TIMEOUT_MS
    );
  }

  async performAction(
    request: ActionServerMessage
  ): Promise<ActionDoneExtensionMessage> {
    const correlationId = this.sendMessageToExtension(request);
    return await this.waitForResponse(
      correlationId,
      "action-done",
      ACTION_RESPONSE_TIMEOUT_MS
    );
  }

  /**
   * Gives files to a page. They are only read once the extension accepted the tool, the tab and
   * the element, since the errors of the reading tell which files exist. Their content only
   * leaves once it accepted the files too.
   */
  async uploadFiles(
    target: Pick<UploadFilesServerMessage, "tabId" | "ref">,
    readFiles: () => Promise<UploadedFile[]>
  ): Promise<ActionDoneExtensionMessage> {
    await this.checkUpload({ ...target, files: [] });
    const files = await readFiles();
    await this.checkUpload({
      ...target,
      files: files.map(({ data, ...info }) => info),
    });
    return this.performAction({ cmd: "upload-files", ...target, files });
  }

  private async checkUpload(
    request: Omit<CheckUploadServerMessage, "cmd">
  ): Promise<void> {
    const correlationId = this.sendMessageToExtension({
      cmd: "check-upload",
      ...request,
    });
    await this.waitForResponse(
      correlationId,
      "upload-checked",
      ACTION_RESPONSE_TIMEOUT_MS
    );
  }

  async scrollPage(
    request: Omit<ScrollPageServerMessage, "cmd">
  ): Promise<PageScrolledExtensionMessage> {
    const correlationId = this.sendMessageToExtension({
      cmd: "scroll-page",
      ...request,
    });
    return await this.waitForResponse(
      correlationId,
      "page-scrolled",
      ACTION_RESPONSE_TIMEOUT_MS
    );
  }

  async changeCapture(
    request: CaptureServerMessage
  ): Promise<CaptureStateExtensionMessage> {
    const correlationId = this.sendMessageToExtension(request);
    return await this.waitForResponse(
      correlationId,
      "capture-state",
      CAPTURE_RESPONSE_TIMEOUT_MS
    );
  }

  async readConsole(
    request: Omit<ReadTabConsoleServerMessage, "cmd" | "action" | "reload">
  ): Promise<ConsoleEntriesExtensionMessage> {
    const correlationId = this.sendMessageToExtension({
      cmd: "read-tab-console",
      action: "read",
      ...request,
    });
    return await this.waitForResponse(
      correlationId,
      "console-entries",
      PAGE_RESPONSE_TIMEOUT_MS
    );
  }

  async readRequests(
    request: Omit<
      ReadTabRequestsServerMessage,
      "cmd" | "action" | "reload" | "host" | "requestId"
    >
  ): Promise<TabRequestsExtensionMessage> {
    const correlationId = this.sendMessageToExtension({
      cmd: "read-tab-requests",
      action: "read",
      ...request,
    });
    return await this.waitForResponse(
      correlationId,
      "tab-requests",
      PAGE_RESPONSE_TIMEOUT_MS
    );
  }

  async readRequestDetails(
    tabId: number,
    requestId: string
  ): Promise<RequestDetailsExtensionMessage> {
    const correlationId = this.sendMessageToExtension({
      cmd: "read-tab-requests",
      action: "read",
      tabId,
      requestId,
    });
    return await this.waitForResponse(
      correlationId,
      "request-details",
      PAGE_RESPONSE_TIMEOUT_MS
    );
  }

  async readRequestBody(
    request: Omit<ReadRequestBodyServerMessage, "cmd">
  ): Promise<RequestBodyExtensionMessage> {
    const correlationId = this.sendMessageToExtension({
      cmd: "read-request-body",
      ...request,
    });
    return await this.waitForResponse(
      correlationId,
      "request-body",
      PAGE_RESPONSE_TIMEOUT_MS
    );
  }

  async closeTabs(tabIds: number[]) {
    const correlationId = this.sendMessageToExtension({
      cmd: "close-tabs",
      tabIds,
    });
    await this.waitForResponse(correlationId, "tabs-closed");
  }

  async getTabList(): Promise<BrowserTab[]> {
    const correlationId = this.sendMessageToExtension({
      cmd: "get-tab-list",
    });
    const message = await this.waitForResponse(correlationId, "tabs");
    return message.tabs;
  }

  async getBrowserRecentHistory(
    searchQuery?: string
  ): Promise<BrowserHistoryItem[]> {
    const correlationId = this.sendMessageToExtension({
      cmd: "get-browser-recent-history",
      searchQuery,
    });
    const message = await this.waitForResponse(correlationId, "history");
    return message.historyItems;
  }

  async getTabContent(
    tabId: number,
    offset: number
  ): Promise<TabContentExtensionMessage> {
    const correlationId = this.sendMessageToExtension({
      cmd: "get-tab-content",
      tabId,
      offset,
    });
    return await this.waitForResponse(
      correlationId,
      "tab-content",
      PAGE_RESPONSE_TIMEOUT_MS
    );
  }

  async reorderTabs(tabOrder: number[]): Promise<number[]> {
    const correlationId = this.sendMessageToExtension({
      cmd: "reorder-tabs",
      tabOrder,
    });
    const message = await this.waitForResponse(correlationId, "tabs-reordered");
    return message.tabOrder;
  }

  async findHighlight(tabId: number, queryPhrase: string): Promise<number> {
    const correlationId = this.sendMessageToExtension({
      cmd: "find-highlight",
      tabId,
      queryPhrase,
    });
    const message = await this.waitForResponse(
      correlationId,
      "find-highlight-result",
      PAGE_RESPONSE_TIMEOUT_MS
    );
    return message.noOfResults;
  }

  async groupTabs(
    tabIds: number[],
    isCollapsed: boolean,
    groupColor: string,
    groupTitle: string
  ): Promise<number> {
    const correlationId = this.sendMessageToExtension({
      cmd: "group-tabs",
      tabIds,
      isCollapsed,
      groupColor,
      groupTitle,
    });
    const message = await this.waitForResponse(correlationId, "new-tab-group");
    return message.groupId;
  }

  async captureScreenshot(
    tabId: number,
    format: "jpeg" | "png",
    quality: number,
    scale: number,
    region?: ScreenshotRegion
  ): Promise<ScreenshotExtensionMessage> {
    const correlationId = this.sendMessageToExtension({
      cmd: "capture-screenshot",
      tabId,
      format,
      quality,
      scale,
      region,
    });
    return await this.waitForResponse(
      correlationId,
      "screenshot",
      SCREENSHOT_RESPONSE_TIMEOUT_MS
    );
  }

  private createSignature(parts: unknown[]): string {
    if (!this.sharedSecret) {
      throw new Error("Shared secret not initialized");
    }
    const hmac = crypto.createHmac("sha256", this.sharedSecret);
    hmac.update(JSON.stringify(parts));
    return hmac.digest("hex");
  }

  private verifySignature(parts: unknown[], signature: unknown): boolean {
    return (
      typeof signature === "string" &&
      /^[a-f0-9]{64}$/.test(signature) &&
      crypto.timingSafeEqual(
        Buffer.from(signature, "hex"),
        Buffer.from(this.createSignature(parts), "hex")
      )
    );
  }

  private sendMessageToExtension(message: ServerMessage): string {
    const peer = this.peer;
    if (!peer || !this.isExtensionConnected()) {
      throw new Error(NOT_CONNECTED_MESSAGE);
    }

    const correlationId = crypto.randomUUID();
    const payload: ServerMessageRequest = { ...message, correlationId };
    const sequence = ++peer.sent;
    const signature = this.createSignature([
      PROTOCOL,
      "message",
      "server",
      peer.nonce,
      sequence,
      payload,
    ]);

    // Send the signed message to the extension
    peer.connection.send(
      JSON.stringify({ type: "message", sequence, payload, signature })
    );

    return correlationId;
  }

  private handleDecodedExtensionMessage(decoded: ExtensionMessage) {
    const request = this.takeRequest(decoded.correlationId);
    if (request && request.resource !== decoded.resource) {
      request.reject(
        new Error("The Firefox extension sent an unexpected response")
      );
      return;
    }
    request?.resolve(decoded);
  }

  private handleExtensionError({
    correlationId,
    errorMessage,
  }: ExtensionError) {
    this.takeRequest(correlationId)?.reject(new Error(errorMessage));
  }

  // Finds no request when the response comes after the timeout
  private takeRequest(correlationId: string) {
    const request = this.extensionRequestMap.get(correlationId);
    clearTimeout(request?.timer);
    this.extensionRequestMap.delete(correlationId);
    return request;
  }

  private async waitForResponse<T extends ExtensionMessage["resource"]>(
    correlationId: string,
    resource: T,
    timeoutMs: number = EXTENSION_RESPONSE_TIMEOUT_MS
  ): Promise<Extract<ExtensionMessage, { resource: T }>> {
    return new Promise<Extract<ExtensionMessage, { resource: T }>>(
      (resolve, reject) => {
        const timer = setTimeout(() => {
          this.extensionRequestMap.delete(correlationId);
          reject(new Error("Timed out waiting for response"));
        }, timeoutMs);
        this.extensionRequestMap.set(correlationId, {
          resolve: resolve as (value: ExtensionMessage) => void,
          resource,
          reject,
          timer,
        });
      }
    );
  }
}

function readConfig() {
  return {
    secret: process.env.EXTENSION_SECRET,
    ports: process.env.EXTENSION_PORT
      ? [parseInt(process.env.EXTENSION_PORT, 10)]
      : WS_PORT_RANGE,
  };
}

// Browsers always send the origin of the page that opens a WebSocket: this keeps websites
// away. Other local programs can send none, or lie, and are stopped by the handshake.
function isExtensionOrigin(origin: string | undefined): boolean {
  return origin === undefined || origin.startsWith("moz-extension://");
}

export function isErrorMessage(message: any): message is ExtensionError {
  return message.resource === "error";
}
