/**
 * Follows the console of the page it is injected in, for a capture that the background page holds.
 *
 * It runs in the isolated world of content scripts. The page must go on as if it were not there:
 * its own calls are passed on unchanged, nothing here may throw into it, and everything is put back
 * at the end. Registered content scripts have no tab filter: in the other tabs of the site, it
 * leaves as soon as the background page answers.
 */
import {
  describeArguments,
  describeError,
  describeValue,
  isError,
  waive,
} from "./console-values";
import {
  BATCH_DELAY_MS,
  CONSOLE_HOOK_NAME,
  type ConsoleAgentMessage,
  type ConsoleRequestMessage,
  MARK_KEY_NAME,
  MAX_ENTRIES,
  MAX_MESSAGE_LENGTH,
  type PageConsoleEntry,
} from "./console-messages";
import { createHashMark, type MarkKey } from "./hidden-marks";
import * as redaction from "./redaction";

const GLOBAL_NAME = "browserControlConsoleAgent";

// What one second may cost to the page
const MAX_ENTRIES_PER_SECOND = 200;
const MAX_WORK_PER_SECOND_MS = 50;
const MAX_STACK_LINES = 15;
const MAX_STACK_LENGTH = 20_000;

const LEVELS: Record<string, PageConsoleEntry["level"]> = {
  log: "log",
  info: "info",
  debug: "debug",
  warn: "warning",
  error: "error",
  assert: "error",
  trace: "log",
  dir: "log",
  table: "log",
  group: "log",
  groupCollapsed: "log",
};
const METHODS_WITH_STACK = ["warn", "error", "assert", "trace"];

type Call = (...args: unknown[]) => unknown;
type HookFactory = (report: Call) => ProxyHandler<Call>;

// Firefox gives these to content scripts
declare function exportFunction<T>(callback: T, target: Window): T;
declare function cloneInto<T>(
  value: T,
  target: Window,
  options: { cloneFunctions: boolean }
): T;

const markKey = (globalThis as unknown as Record<string, MarkKey | undefined>)[
  MARK_KEY_NAME
];
const mark = markKey && createHashMark(markKey);
const maskText = (text: string): string => redaction.maskText(text, mark);
const maskUrl = (url: string): string => redaction.maskUrl(url, mark);

const maskAndCut = (
  text: string,
  limit: number
): { text: string; isTruncated: boolean } => {
  const cut = redaction.cutText(text, limit);
  return { ...cut, text: maskText(cut.text) };
};

// The lines of this file and of console-hook.ts, which Firefox gives no address, are left out
function getStackLines(stack: unknown): string[] {
  return String(stack ?? "")
    .slice(0, MAX_STACK_LENGTH)
    .split("\n")
    .filter(
      (line) =>
        line &&
        !line.includes(browser.runtime.getURL("")) &&
        !/^(?:apply)?@<anonymous code>:/.test(line)
    )
    .slice(0, MAX_STACK_LINES);
}

const maskStack = (lines: string[]): string | undefined =>
  lines.length > 0
    ? maskAndCut(lines.join("\n"), MAX_MESSAGE_LENGTH).text
    : undefined;

class ConsoleAgent {
  private isActive = false;
  private captureId: string | undefined;
  private entries: PageConsoleEntry[] = [];
  private droppedCount = 0;
  private batchTimer: number | undefined;
  private asking: Promise<void> | undefined;
  private sending: Promise<unknown> | undefined;
  private isLeaving = false;
  private restorers: (() => void)[] = [];
  private second = 0;
  private entriesOfSecond = 0;
  private workOfSecond = 0;

  start(): void {
    const page = waive(window);
    const createHook: HookFactory | undefined = page[CONSOLE_HOOK_NAME];
    delete page[CONSOLE_HOOK_NAME];
    if (!this.isActive) {
      this.isActive = true;
      for (const method of Object.keys(LEVELS)) {
        try {
          this.wrap(method, createHook);
        } catch {
          // The page froze its console
        }
      }
      window.addEventListener("error", this.onError, true);
      window.addEventListener("unhandledrejection", this.onRejection, true);
      window.addEventListener(
        "securitypolicyviolation",
        this.onPolicyViolation,
        true
      );
      window.addEventListener("pagehide", this.onPageHide);
      window.addEventListener("pageshow", this.onPageShow);
      browser.runtime.onMessage.addListener(this.onMessage);
    }
    this.asking = this.askForCapture();
  }

  private stop(): void {
    this.isActive = false;
    this.captureId = undefined;
    this.entries = [];
    this.droppedCount = 0;
    window.clearTimeout(this.batchTimer);
    this.batchTimer = undefined;
    this.restorers.forEach((restore) => restore());
    this.restorers = [];
    window.removeEventListener("error", this.onError, true);
    window.removeEventListener("unhandledrejection", this.onRejection, true);
    window.removeEventListener(
      "securitypolicyviolation",
      this.onPolicyViolation,
      true
    );
    window.removeEventListener("pagehide", this.onPageHide);
    window.removeEventListener("pageshow", this.onPageShow);
    browser.runtime.onMessage.removeListener(this.onMessage);
  }

  /**
   * Replaces a method of the console by a proxy of it, which keeps its name, its length and what it
   * does with any caller
   */
  private wrap(method: string, createHook: HookFactory | undefined): void {
    // Not through waive(window): the page may have put an object of its own there
    const pageConsole = waive(
      (window as unknown as { console: Console }).console
    );
    const descriptor = Object.getOwnPropertyDescriptor(pageConsole, method);
    if (typeof descriptor?.value !== "function") {
      return;
    }

    const state = { isActive: true };
    const report = exportFunction((...args: unknown[]) => {
      try {
        if (state.isActive) {
          this.recordCall(method, args);
        }
      } catch {}
    }, window);
    // Without the hook, in a page that was there before the capture, the calls would throw once
    // the extension is gone: background.ts stops the captures before it reloads the extension
    const handler: ProxyHandler<Call> = createHook
      ? createHook(report)
      : cloneInto(
          {
            apply(target: Call, self: unknown, args: unknown[]) {
              // Xray vision hides the functions that a list holds, and refuses to call the
              // proxies of the page
              const pageArgs = waive(args);
              Reflect.apply(report, undefined, pageArgs);
              return Reflect.apply(waive(target), self, pageArgs);
            },
          },
          window,
          { cloneFunctions: true }
        );
    const wrapper = new (window as unknown as typeof globalThis).Proxy(
      descriptor.value as Call,
      handler
    );
    Object.defineProperty(pageConsole, method, {
      ...descriptor,
      value: wrapper,
    });
    const installed = pageConsole[method];
    this.restorers.push(() => {
      // The page may hold the wrapper, in a wrapper of its own for example
      state.isActive = false;
      try {
        if (pageConsole[method] === installed) {
          Object.defineProperty(pageConsole, method, descriptor);
        }
      } catch {
        // The page froze its console
      }
    });
  }

  private recordCall(method: string, args: unknown[]): void {
    const isAssert = method === "assert";
    if (isAssert && args[0]) {
      return;
    }
    this.record(() => {
      const shown = isAssert ? args.slice(1) : args;
      const lines = getStackLines(new Error().stack);
      const error = shown.find(isError);
      return {
        kind: "console",
        method,
        level: LEVELS[method],
        ...maskAndCut(
          describeArguments(shown, MAX_MESSAGE_LENGTH + 1) ||
            (isAssert ? "Assertion failed" : ""),
          MAX_MESSAGE_LENGTH
        ),
        // Masked first: the address may hold other "@"
        source: lines[0] && maskText(lines[0]).replace(/^[^@]*@/, ""),
        stack: error
          ? maskStack(getStackLines(error.stack))
          : METHODS_WITH_STACK.includes(method)
            ? maskStack(lines)
            : undefined,
      };
    });
  }

  private readonly onError = (event: Event): void => {
    if (!event.isTrusted) {
      return;
    }
    this.record(() => {
      if (event.target !== window && event.target instanceof Element) {
        const { localName } = event.target;
        const { src, href, data } = event.target as unknown as Record<
          string,
          unknown
        >;
        const url = [src, href, data].find(
          (address) => typeof address === "string" && address
        );
        return {
          kind: "resource-error",
          level: "error",
          text: `Could not load <${maskText(localName)}>${url ? `: ${maskUrl(url as string)}` : ""}`,
          isTruncated: false,
        };
      }
      const { message, error, filename, lineno, colno } = event as ErrorEvent;
      return {
        kind: "uncaught-error",
        level: "error",
        ...maskAndCut(String(message), MAX_MESSAGE_LENGTH),
        source: filename
          ? `${maskUrl(filename)}:${lineno}:${colno}`
          : undefined,
        stack: isError(error)
          ? maskStack(getStackLines(error.stack))
          : undefined,
      };
    });
  };

  private readonly onRejection = (event: PromiseRejectionEvent): void => {
    if (!event.isTrusted) {
      return;
    }
    this.record(() => {
      const { reason } = event;
      return {
        kind: "unhandled-rejection",
        level: "error",
        ...maskAndCut(
          isError(reason)
            ? describeError(reason)
            : describeValue(reason, MAX_MESSAGE_LENGTH + 1),
          MAX_MESSAGE_LENGTH
        ),
        stack: isError(reason)
          ? maskStack(getStackLines(reason.stack))
          : undefined,
      };
    });
  };

  private readonly onPolicyViolation = (
    event: SecurityPolicyViolationEvent
  ): void => {
    if (!event.isTrusted) {
      return;
    }
    this.record(() => {
      const { blockedURI, effectiveDirective, disposition } = event;
      const { sourceFile, lineNumber, columnNumber } = event;
      const isReport = disposition === "report";
      return {
        kind: "csp-violation",
        level: isReport ? "warning" : "error",
        text: `Content Security Policy: ${effectiveDirective} ${isReport ? "would block" : "blocked"} ${
          blockedURI.includes(":") ? maskUrl(blockedURI) : maskText(blockedURI)
        }`,
        isTruncated: false,
        source: sourceFile
          ? `${sourceFile.includes(":") ? maskUrl(sourceFile) : maskText(sourceFile)}:${lineNumber}:${columnNumber}`
          : undefined,
      };
    });
  };

  // The entries are masked here, before anything keeps them
  private record(createEntry: () => Omit<PageConsoleEntry, "time">): void {
    const time = Date.now();
    const start = performance.now();
    const second = Math.floor(start / 1000);
    if (second !== this.second) {
      this.second = second;
      this.entriesOfSecond = 0;
      this.workOfSecond = 0;
    }
    if (
      this.entriesOfSecond >= MAX_ENTRIES_PER_SECOND ||
      this.workOfSecond >= MAX_WORK_PER_SECOND_MS ||
      this.entries.length >= MAX_ENTRIES
    ) {
      this.droppedCount++;
    } else {
      this.entriesOfSecond++;
      try {
        this.entries.push({ time, ...createEntry() });
      } catch {
        this.droppedCount++;
      }
      this.workOfSecond += performance.now() - start;
    }
    this.scheduleBatch();
  }

  private scheduleBatch(): void {
    if (this.isLeaving) {
      void this.flush();
    } else if (this.captureId !== undefined && this.batchTimer === undefined) {
      this.batchTimer = window.setTimeout(this.flush, BATCH_DELAY_MS);
    }
  }

  private async askForCapture(): Promise<void> {
    const captureId = await this.send({ type: "console-hello" });
    if (typeof captureId !== "string") {
      this.stop();
    } else if (this.isActive) {
      this.captureId = captureId;
      if (this.entries.length > 0 || this.droppedCount > 0) {
        this.scheduleBatch();
      }
    }
  }

  private readonly flush = async (): Promise<void> => {
    window.clearTimeout(this.batchTimer);
    this.batchTimer = undefined;
    const { captureId, entries, droppedCount } = this;
    if (captureId === undefined || entries.length + droppedCount === 0) {
      return;
    }
    this.entries = [];
    this.droppedCount = 0;
    const sending = this.send({
      type: "console-entries",
      captureId,
      entries,
      droppedCount,
    });
    this.sending = sending;
    const goesOn = await sending;
    if (goesOn !== true && this.captureId === captureId) {
      this.stop();
    }
  };

  // No timer runs in a page any more once this event is over
  private readonly onPageHide = (): void => {
    this.isLeaving = true;
    void this.flush();
  };

  // Back from the cache of the browser, where no message reaches a page
  private readonly onPageShow = ({ persisted }: PageTransitionEvent): void => {
    this.isLeaving = false;
    if (persisted) {
      this.asking = this.askForCapture();
    }
  };

  private readonly onMessage = ({
    type,
  }: ConsoleRequestMessage): Promise<void> | undefined => {
    if (type === "console-flush") {
      return this.flushAll();
    }
    if (type === "console-stop") {
      this.stop();
    }
    return undefined;
  };

  private async flushAll(): Promise<void> {
    await this.asking;
    // An earlier batch may still be on its way
    await this.sending;
    await this.flush();
  }

  private async send(message: ConsoleAgentMessage): Promise<unknown> {
    try {
      return await browser.runtime.sendMessage(message);
    } catch {
      return undefined;
    }
  }
}

const scope = globalThis as unknown as Record<string, ConsoleAgent | undefined>;
if (!Object.hasOwn(globalThis, GLOBAL_NAME)) {
  Object.defineProperty(globalThis, GLOBAL_NAME, { value: new ConsoleAgent() });
}
scope[GLOBAL_NAME]!.start();
