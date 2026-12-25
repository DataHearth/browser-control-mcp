import type { ConsoleEntry } from "@browser-control-mcp/common";

/**
 * What the background page and console-agent.ts agree on
 */

export const CONSOLE_HOOK_NAME = "browserControlConsoleHook";
// In the isolated world, where the page does not see it
export const MARK_KEY_NAME = "browserControlMarkKey";
export const MAX_ENTRIES = 500;
export const MAX_MESSAGE_LENGTH = 2000;
// How long an entry waits for others before they leave the page together
export const BATCH_DELAY_MS = 100;

export type PageConsoleEntry = Omit<ConsoleEntry, "number">;

// The agent asks whether its tab is under capture. The answer is the ID of the capture,
// or null
export interface ConsoleHelloMessage {
  type: "console-hello";
}

// The answer tells whether the capture still goes on
export interface ConsoleEntriesMessage {
  type: "console-entries";
  captureId: string;
  entries: PageConsoleEntry[];
  // How many entries came too fast to be kept
  droppedCount: number;
}

export type ConsoleAgentMessage = ConsoleHelloMessage | ConsoleEntriesMessage;

// "console-flush" asks for what still waits, and gets its answer once all of it was sent
export interface ConsoleRequestMessage {
  type: "console-stop" | "console-flush";
}
