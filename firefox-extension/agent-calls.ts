import type { PageAgent, PageAgentResult } from "./page-agent-types";

// The page of a tab, whose frameId is 0, or that of a frame in it
export interface PageFrame {
  tabId: number;
  frameId: number;
}

export async function injectPageAgent(frame: PageFrame): Promise<void> {
  await execute(frame, { file: "/dist/page-agent.js" });
}

/**
 * Calls the page agent, once it is injected
 * @param deadline The time after which the page must not run the call any more
 * @returns A Promise that resolves with null when the page did not run the call: another one
 * replaced it, or the deadline is over. It resolves with undefined when the result was lost
 */
export async function callPageAgent<M extends keyof PageAgent>(
  frame: PageFrame,
  method: M,
  argument: Parameters<PageAgent[M]>[0],
  deadline?: number
): Promise<Awaited<ReturnType<PageAgent[M]>> | null | undefined> {
  return executeFunction(frame, callAgent, [
    method,
    argument,
    // Infinity does not go through JSON
    deadline ?? null,
  ]);
}

// Runs in the page, without anything of this file
function callAgent(
  method: string,
  argument: object,
  deadline: number | null
): any {
  const { browserControlPageAgent: agent } = globalThis as any;
  return !agent || (deadline !== null && Date.now() > deadline)
    ? null
    : agent[method](argument);
}

/**
 * Runs a function in a page. The function must not use anything of the file that it is written in.
 * @param isImmediate Whether not to wait for the page to be loaded
 */
export async function executeFunction<A extends unknown[], T>(
  frame: PageFrame,
  run: (...args: A) => T,
  args: A,
  isImmediate = false
): Promise<Awaited<T>> {
  return execute(frame, { run, args, isImmediate });
}

type Script =
  | { file: string }
  | { run: (...args: any[]) => unknown; args: unknown[]; isImmediate: boolean };

async function execute(
  { tabId, frameId }: PageFrame,
  script: Script
): Promise<any> {
  try {
    return frameId === 0
      ? await executeInTab(tabId, script)
      : await executeInFrame({ tabId, frameIds: [frameId] }, script);
  } catch (error) {
    throw new Error(
      `Firefox could not access the page of ${frameId === 0 ? "" : "a frame in "}tab ${tabId}: ${
        error instanceof Error ? error.message : String(error)
      }. Its built-in pages, the PDF viewer and some protected sites are closed to extensions.`
    );
  }
}

async function executeInTab(tabId: number, script: Script): Promise<any> {
  const [result] = await browser.tabs.executeScript(
    tabId,
    "file" in script
      ? script
      : {
          code: `(${script.run})(...${toCode(script.args)})`,
          ...(script.isImmediate && { runAt: "document_start" }),
        }
  );
  return result;
}

// tabs.executeScript() does not reach the isolated documents without an address
async function executeInFrame(
  target: browser.scripting.InjectionTarget,
  script: Script
): Promise<any> {
  const [injection] = await browser.scripting.executeScript(
    "file" in script
      ? { target, files: [script.file] }
      : {
          target,
          func: script.run as () => void,
          args: script.args,
          injectImmediately: script.isImmediate,
        }
  );
  if (injection?.error) {
    throw injection.error;
  }
  return injection?.result;
}

// The arguments only enter the code as JSON, so that no part of them can be read as code
const toCode = (value: object): string =>
  JSON.stringify(value)
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");

/**
 * Adds a style sheet to a page
 * @returns A Promise that resolves with what takes it away
 */
export async function insertStyles(
  { tabId, frameId }: PageFrame,
  code: string
): Promise<() => Promise<void>> {
  if (frameId === 0) {
    const details = {
      code,
      cssOrigin: "author",
      runAt: "document_start",
    } as const;
    await browser.tabs.insertCSS(tabId, details);
    return () => browser.tabs.removeCSS(tabId, details);
  }
  const injection = {
    target: { tabId, frameIds: [frameId] },
    css: code,
    origin: "AUTHOR",
  } as const;
  const { scripting } = browser;
  await scripting.insertCSS(injection as any);
  return () => scripting.removeCSS(injection as any);
}

export function getValue<T>(
  { tabId }: PageFrame,
  result: PageAgentResult<T> | null | undefined
): T {
  if (!result) {
    throw new Error(
      `Tab ${tabId} changed page in the meantime, so nothing was done: read the page again`
    );
  }
  if (!result.ok) {
    throw new Error(result.error);
  }
  return result.value;
}
