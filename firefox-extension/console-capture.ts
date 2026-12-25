import type {
  ConsoleEntriesExtensionMessage,
  ReadTabConsoleServerMessage,
} from "@browser-control-mcp/common";
import { EntryLog } from "./capture-log";
import {
  type ConsoleRequestMessage,
  MAX_ENTRIES,
  MARK_KEY_NAME,
  MAX_MESSAGE_LENGTH,
  type PageConsoleEntry,
} from "./console-messages";
import { isDeniedBy } from "./extension-config";
import { HiddenMarks } from "./hidden-marks";
import { hideDeniedUrls } from "./redaction";
import { getHostPattern } from "./url-policy";

const AGENT_FILE = "/dist/console-agent.js";
const HOOK_FILE = "/dist/console-hook.js";
const MARK_KEY_CODE = `${MARK_KEY_NAME} = ${JSON.stringify(HiddenMarks.key)};`;
const MAX_SOURCE_LENGTH = 1000;

// Those that a Date can hold
const isTime = (time: unknown): boolean =>
  !isNaN(new Date(time as number).getTime()) && typeof time === "number";

/**
 * Keeps the console messages of the main page of a tab, as long as it stays on an origin
 */
export class ConsoleCapture {
  // Tells the messages of this capture from those of an earlier one
  readonly id = crypto.randomUUID();
  private readonly log = new EntryLog<PageConsoleEntry>(MAX_ENTRIES);
  private readonly scripts: browser.contentScripts.RegisteredContentScript[] =
    [];
  private isStopped = false;

  constructor(
    readonly tabId: number,
    readonly origin: string,
    private denyList: string[],
    readonly marks: HiddenMarks
  ) {}

  /**
   * Follows the pages that the tab loads from now on, and the one that it shows.
   *
   * Only registered scripts run before the first script of a page: tabs.executeScript() is too
   * late, even when it is called while the page starts to load. They run in every tab of the
   * origin, so the agent asks first whether its tab is the one.
   */
  async start(): Promise<void> {
    await this.register([{ file: HOOK_FILE }], "MAIN");
    await this.register(
      [{ code: MARK_KEY_CODE }, { file: AGENT_FILE }],
      "ISOLATED"
    );
    if (!this.isStopped) {
      await browser.tabs.executeScript(this.tabId, {
        code: MARK_KEY_CODE,
        runAt: "document_start",
      });
      await browser.tabs.executeScript(this.tabId, {
        file: AGENT_FILE,
        runAt: "document_start",
      });
    }
  }

  private async register(
    js: ({ file: string } | { code: string })[],
    world: "MAIN" | "ISOLATED"
  ): Promise<void> {
    const options = {
      matches: [getHostPattern(this.origin)],
      // Match patterns have no port
      includeGlobs: [`${this.origin}/*`],
      js,
      runAt: "document_start",
      world,
    } as const;
    const script = await browser.contentScripts.register(
      options as unknown as browser.contentScripts.RegisteredContentScriptOptions
    );
    if (this.isStopped) {
      await script.unregister();
    } else {
      this.scripts.push(script);
    }
  }

  receive(entries: PageConsoleEntry[], droppedCount: number): void {
    for (const entry of entries.slice(0, MAX_ENTRIES)) {
      if (typeof entry?.text !== "string" || !isTime(entry.time)) {
        continue;
      }
      this.log.add(
        this.hideDenied({
          ...entry,
          text: this.marks.resolve(entry.text).slice(0, MAX_MESSAGE_LENGTH),
          source: this.clip(entry.source, MAX_SOURCE_LENGTH),
          stack: this.clip(entry.stack, MAX_MESSAGE_LENGTH),
        })
      );
    }
    this.log.skip(Math.max(Math.floor(droppedCount) || 0, 0));
  }

  private clip(text: string | undefined, limit: number): string | undefined {
    return text === undefined
      ? undefined
      : this.marks.resolve(String(text)).slice(0, limit);
  }

  setDenyList(denyList: string[]): void {
    this.denyList = denyList;
    this.log.update((entry) => this.hideDenied(entry));
  }

  private hideDenied(entry: PageConsoleEntry): PageConsoleEntry {
    const hide = (text: string) =>
      hideDeniedUrls(
        text,
        (url) => URL.canParse(url) && isDeniedBy(this.denyList, url)
      );
    return {
      ...entry,
      text: hide(entry.text),
      source: entry.source && hide(entry.source),
      stack: entry.stack && hide(entry.stack),
    };
  }

  /**
   * Has the page send the messages that still wait there. Its own timer may take a second, in a
   * tab that is not in front.
   */
  async flush(): Promise<void> {
    await this.sendToAgent("console-flush");
  }

  private async sendToAgent(
    type: ConsoleRequestMessage["type"]
  ): Promise<void> {
    const message: ConsoleRequestMessage = { type };
    await browser.tabs
      .sendMessage(this.tabId, message, { frameId: 0 })
      // No page listens when the tab is closed or shows another site
      .catch(() => {});
  }

  read({
    level = "all",
    contains,
    after,
    limit,
  }: ReadTabConsoleServerMessage): Omit<
    ConsoleEntriesExtensionMessage,
    "resource" | "correlationId" | "tabId" | "url"
  > {
    const levels = level === "warning" ? ["error", "warning"] : [level];
    const query = contains?.toLowerCase();
    return this.log.read({
      after,
      limit,
      matches: (entry) =>
        (level === "all" || levels.includes(entry.level)) &&
        (!query || entry.text.toLowerCase().includes(query)),
      show: (entry) => entry,
    });
  }

  async stop(): Promise<void> {
    this.isStopped = true;
    await Promise.allSettled([
      ...this.scripts.map((script) => script.unregister()),
      this.sendToAgent("console-stop"),
    ]);
  }
}
