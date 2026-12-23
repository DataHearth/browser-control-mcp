import type {
  ExtensionMessage,
  ExtensionError,
  ServerMessageRequest,
} from "@browser-control-mcp/common";
import {
  createNonce,
  getMessageSignature,
  verifyMessageSignature,
} from "./auth";

const RECONNECT_INTERVAL = 2000; // 2 seconds
// A server that answers but sends no valid challenge is some other program using the port,
// has another version, or already serves another browser
const UNUSABLE_SERVER_RETRY_DELAY = 30000; // 30 seconds
const HANDSHAKE_TIMEOUT = 5000; // 5 seconds
// Keep these equal to their counterparts in mcp-server/browser-api.ts.
const PROTOCOL = "browser-control-mcp:v2";
const PROTOCOL_VERSION = 2;
const MAX_MESSAGE_BYTES = 64 * 1024 * 1024;

interface Session {
  socket: WebSocket;
  serverNonce: string | null;
  clientNonce: string;
  authenticated: boolean;
  received: number;
  sent: number;
  // WebCrypto is asynchronous: frames go through these queues to keep their order.
  incoming: Promise<void>;
  outgoing: Promise<void>;
  handshakeTimer: number | undefined;
}

/**
 * Checks if a server answers on a local port. Most ports have none, and Firefox
 * delays new WebSockets after failed ones: finding a server would take longer.
 */
async function isServerListening(port: number): Promise<boolean> {
  try {
    await fetch(`http://localhost:${port}/`, {
      mode: "no-cors", // The extension has no host permission: any answer will do
      cache: "no-store",
      credentials: "omit",
      signal: AbortSignal.timeout(RECONNECT_INTERVAL),
    });
    return true;
  } catch {
    return false;
  }
}

export class WebsocketClient {
  private session: Session | null = null;
  private readonly port: number;
  private secret: string;
  private reconnectTimer: number | null = null;
  private connectionAttempts: number = 0;
  private probing: boolean = false;
  private retryAt: number = 0;
  private messageCallback: ((data: ServerMessageRequest) => void) | null = null;

  constructor(port: number, secret: string) {
    this.port = port;
    this.secret = secret;
  }

  public connect(): void {
    this.connectIfServerFound();
    this.reconnectTimer ??= window.setInterval(
      () => this.connectIfServerFound(),
      RECONNECT_INTERVAL
    );
  }

  private async connectIfServerFound(): Promise<void> {
    if (this.session?.socket.readyState === WebSocket.CONNECTING) {
      this.connectionAttempts++;

      if (this.connectionAttempts > 2) {
        // Avoid long retry backoff periods by resetting the connection
        this.closeSession(this.session);
      }
    }

    if (this.probing || Date.now() < this.retryAt || this.session) {
      return;
    }

    this.probing = true;
    const found = await isServerListening(this.port);
    this.probing = false;

    if (found && this.reconnectTimer !== null) {
      this.openSession();
    }
  }

  private openSession(): void {
    console.log("Connecting to WebSocket server at port", this.port);

    this.connectionAttempts = 0;
    const socket = new WebSocket(`ws://localhost:${this.port}`);
    const session: Session = {
      socket,
      serverNonce: null,
      clientNonce: createNonce(),
      authenticated: false,
      received: 0,
      sent: 0,
      incoming: Promise.resolve(),
      outgoing: Promise.resolve(),
      handshakeTimer: undefined,
    };
    this.session = session;

    socket.addEventListener("open", () => {
      session.handshakeTimer = window.setTimeout(() => {
        console.error("No handshake from the server at port", this.port);
        this.closeSession(session);
      }, HANDSHAKE_TIMEOUT);
    });

    socket.addEventListener("close", () => {
      console.log("WebSocket connection closed event at port", this.port);
      this.closeSession(session);
    });

    socket.addEventListener("error", (event) => {
      console.error("WebSocket error:", event);
    });

    socket.addEventListener("message", (event) => {
      session.incoming = session.incoming
        .then(() => this.receive(session, event.data))
        .catch((error) => {
          console.error("Leaving the server at port", this.port, error);
          this.closeSession(session);
        });
    });
  }

  // Forgets the session without waiting for the "close" event, which an unresponsive
  // server delays: whatever the old socket still does is ignored.
  private closeSession(session: Session): void {
    if (session !== this.session) {
      return;
    }
    this.session = null;
    window.clearTimeout(session.handshakeTimer);
    if (session.serverNonce === null) {
      this.retryAt = Date.now() + UNUSABLE_SERVER_RETRY_DELAY;
    }
    session.socket.close();
  }

  private async receive(session: Session, data: string): Promise<void> {
    if (session !== this.session) {
      return;
    }
    const frame = JSON.parse(data);
    if (session.authenticated) {
      await this.receiveCommand(session, frame);
    } else if (session.serverNonce === null) {
      await this.answerChallenge(session, frame);
    } else {
      await this.completeHandshake(session, frame);
    }
  }

  private async answerChallenge(session: Session, frame: any): Promise<void> {
    if (
      frame.type !== "challenge" ||
      frame.version !== PROTOCOL_VERSION ||
      typeof frame.nonce !== "string" ||
      !/^[a-f0-9]{64}$/.test(frame.nonce)
    ) {
      throw new Error("The server does not speak this protocol version");
    }

    const { clientNonce } = session;
    const nonce: string = frame.nonce;
    session.serverNonce = nonce;
    const signature = await this.sign([
      PROTOCOL,
      "authenticate",
      "extension",
      this.port,
      nonce,
      clientNonce,
    ]);
    if (session === this.session) {
      session.socket.send(
        JSON.stringify({ type: "authenticate", nonce, clientNonce, signature })
      );
    }
  }

  private async completeHandshake(session: Session, frame: any): Promise<void> {
    const { serverNonce, clientNonce } = session;
    if (
      frame.type !== "ready" ||
      frame.nonce !== serverNonce ||
      frame.clientNonce !== clientNonce ||
      !(await this.verify(
        [
          PROTOCOL,
          "authenticate",
          "server",
          this.port,
          serverNonce,
          clientNonce,
        ],
        frame.signature
      ))
    ) {
      throw new Error("The server could not prove that it knows the secret");
    }

    // The session may have been closed during the verification
    if (session === this.session) {
      session.authenticated = true;
      window.clearTimeout(session.handshakeTimer);
      console.log("Connected to WebSocket server at port", this.port);
    }
  }

  private async receiveCommand(session: Session, frame: any): Promise<void> {
    const { type, sequence, payload, signature } = frame;
    if (
      type !== "message" ||
      sequence !== session.received + 1 ||
      !(await this.verify(
        [
          PROTOCOL,
          "message",
          "server",
          sessionNonce(session),
          sequence,
          payload,
        ],
        signature
      ))
    ) {
      throw new Error("Invalid message signature or sequence");
    }

    if (session === this.session) {
      session.received = sequence;
      this.messageCallback?.(payload);
    }
  }

  private sign(parts: unknown[]): Promise<string> {
    return getMessageSignature(JSON.stringify(parts), this.secret);
  }

  private verify(parts: unknown[], signature: unknown): Promise<boolean> {
    return verifyMessageSignature(
      JSON.stringify(parts),
      signature,
      this.secret
    );
  }

  public setSecret(secret: string): void {
    // Callers report every configuration change, whether it touches the secret or not
    if (secret === this.secret) {
      return;
    }
    this.secret = secret;
    if (this.session) {
      this.closeSession(this.session);
    }
    this.retryAt = 0;
    if (this.reconnectTimer !== null) {
      this.connectIfServerFound();
    }
  }

  public addMessageListener(
    callback: (data: ServerMessageRequest) => void
  ): void {
    this.messageCallback = callback;
  }

  public sendResourceToServer(resource: ExtensionMessage): Promise<void> {
    return this.send(resource);
  }

  public sendErrorToServer(
    correlationId: string,
    errorMessage: string
  ): Promise<void> {
    return this.send({ resource: "error", correlationId, errorMessage });
  }

  private send(payload: ExtensionMessage | ExtensionError): Promise<void> {
    const session = this.session;
    if (!session?.authenticated) {
      console.error("Not connected to the server at port", this.port);
      return Promise.resolve();
    }
    const sending = session.outgoing.then(() =>
      this.signAndSend(session, payload)
    );
    session.outgoing = sending.catch(() => {});
    return sending;
  }

  private async signAndSend(
    session: Session,
    payload: ExtensionMessage | ExtensionError
  ): Promise<void> {
    const sequence = session.sent + 1;
    const signature = await this.sign([
      PROTOCOL,
      "message",
      "extension",
      sessionNonce(session),
      sequence,
      payload,
    ]);
    const frame = JSON.stringify({
      type: "message",
      sequence,
      payload,
      signature,
    });
    // The server would drop the connection
    if (new Blob([frame]).size > MAX_MESSAGE_BYTES) {
      throw new Error("The response is too large to be sent to the server");
    }
    if (session === this.session) {
      session.socket.send(frame);
      session.sent = sequence;
    }
  }

  public disconnect(): void {
    if (this.reconnectTimer !== null) {
      window.clearInterval(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (this.session) {
      this.closeSession(this.session);
    }
  }
}

function sessionNonce({ serverNonce, clientNonce }: Session): string {
  return `${serverNonce}:${clientNonce}`;
}
