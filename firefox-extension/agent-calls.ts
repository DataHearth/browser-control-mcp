import type { PageAgent, PageAgentResult } from "./page-agent-types";

// The page of a tab, whose frameId is 0, or that of a frame in it
export interface PageFrame {
  tabId: number;
  frameId: number;
}

type Script = Omit<browser.extensionTypes.InjectDetails, "frameId">;

export async function injectPageAgent(frame: PageFrame): Promise<void> {
  await executeScript(frame, { file: "/dist/page-agent.js" });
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
  const code = createAgentCall(method, argument, deadline);
  const [result] = await executeScript(frame, { code });
  return result;
}

export async function executeScript(
  { tabId, frameId }: PageFrame,
  script: Script
): Promise<any[]> {
  // Frames without an address of their own are pages of the site that made them
  const details =
    frameId === 0 ? script : { ...script, frameId, matchAboutBlank: true };
  try {
    return await browser.tabs.executeScript(tabId, details);
  } catch (error) {
    throw new Error(
      `Firefox could not access the page of ${frameId === 0 ? "" : "a frame in "}tab ${tabId}: ${
        error instanceof Error ? error.message : String(error)
      }. Its built-in pages, the PDF viewer and some protected sites are closed to extensions.`
    );
  }
}

/**
 * Runs a function in a page as soon as it has a document. The function must not use anything of
 * the file that it is written in.
 */
export async function executeFunction<A extends unknown[], T>(
  frame: PageFrame,
  run: (...args: A) => T,
  args: A
): Promise<T> {
  const [result] = await executeScript(frame, {
    code: `(${run})(...${toCode(args)})`,
    runAt: "document_start",
  });
  return result;
}

const toCode = (value: object): string =>
  JSON.stringify(value)
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");

/**
 * Creates the code of a call to the page agent. The argument only enters it as JSON, so that
 * no part of it can be read as code.
 */
export function createAgentCall(
  method: keyof PageAgent,
  argument: object,
  deadline = Infinity
): string {
  return `typeof browserControlPageAgent === "undefined" || Date.now() > ${deadline} ? null : browserControlPageAgent.${method}(${toCode(argument)})`;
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
