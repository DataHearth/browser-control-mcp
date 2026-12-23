import type {
  ExtensionMessage,
  ExtensionError,
  ServerMessageRequest,
} from "@browser-control-mcp/common";
import { getMessageSignature } from "./auth";

const RECONNECT_INTERVAL = 2000; // 2 seconds
// A server that answers but refuses the WebSocket is some other program using the port
const OTHER_SERVER_RETRY_DELAY = 30000; // 30 seconds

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
  private socket: WebSocket | null = null;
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
    if (this.socket?.readyState === WebSocket.CONNECTING) {
      this.connectionAttempts++;

      if (this.connectionAttempts > 2) {
        // Avoid long retry backoff periods by resetting the connection
        this.socket.close();
      }
    }

    if (
      this.probing ||
      Date.now() < this.retryAt ||
      (this.socket && this.socket.readyState !== WebSocket.CLOSED)
    ) {
      return;
    }

    this.probing = true;
    const found = await isServerListening(this.port);
    this.probing = false;

    if (found && this.reconnectTimer !== null) {
      this.openSocket();
    }
  }

  private openSocket(): void {
    console.log("Connecting to WebSocket server at port", this.port);

    let opened = false;
    this.connectionAttempts = 0;
    this.socket = new WebSocket(`ws://localhost:${this.port}`);

    this.socket.addEventListener("open", () => {
      console.log("Connected to WebSocket server at port", this.port);
      opened = true;
    });

    this.socket.addEventListener("close", () => {
      console.log("WebSocket connection closed event at port", this.port);
      if (!opened) {
        this.retryAt = Date.now() + OTHER_SERVER_RETRY_DELAY;
      }
    });

    this.socket.addEventListener("error", (event) => {
      console.error("WebSocket error:", event);
    });

    this.socket.addEventListener("message", async (event) => {
      if (this.messageCallback === null) {
        return;
      }
      try {
        const signedMessage = JSON.parse(event.data);
        const messageSig = await getMessageSignature(
          JSON.stringify(signedMessage.payload),
          this.secret
        );
        if (messageSig.length === 0 || messageSig !== signedMessage.signature) {
          console.error("Invalid message signature");
          await this.sendErrorToServer(
            signedMessage.payload.correlationId,
            "Invalid message signature - extension and server not in sync"
          );
          return;
        }
        this.messageCallback(signedMessage.payload);
      } catch (error) {
        console.error("Failed to parse message:", error);
      }
    });
  }

  public setSecret(secret: string): void {
    this.secret = secret;
  }

  public addMessageListener(
    callback: (data: ServerMessageRequest) => void
  ): void {
    this.messageCallback = callback;
  }

  public async sendResourceToServer(resource: ExtensionMessage): Promise<void> {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      console.error("Socket is not open");
      return;
    }
    const signedMessage = {
      payload: resource,
      signature: await getMessageSignature(
        JSON.stringify(resource),
        this.secret
      ),
    };
    this.socket.send(JSON.stringify(signedMessage));
  }

  public async sendErrorToServer(
    correlationId: string,
    errorMessage: string
  ): Promise<void> {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      console.error("Socket is not open", this.socket);
      return;
    }
    const extensionError: ExtensionError = {
      correlationId,
      errorMessage: errorMessage,
    };
    this.socket.send(JSON.stringify(extensionError));
  }

  public disconnect(): void {
    if (this.reconnectTimer !== null) {
      window.clearInterval(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (this.socket) {
      this.socket.close();
      this.socket = null;
    }
  }
}
