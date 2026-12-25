import type {
  ReadPageServerMessage,
  SearchPageServerMessage,
} from "@browser-control-mcp/common";
import { checkTabAccess } from "./page-access";
import type {
  PageAgent,
  PageSnapshot,
  ReadPageOptions,
} from "./page-agent-types";

const MAX_TREE_LENGTH = 50_000;

/**
 * Reads the structure of a page through the page agent, on the same conditions as its text
 */
export async function readPage(
  request: ReadPageServerMessage | SearchPageServerMessage
): Promise<PageSnapshot> {
  const { tabId, filter, ref, offset } = request;
  const url = await checkTabAccess(tabId);
  const options: ReadPageOptions = {
    // The tab may navigate from here on: the agent refuses to read another site
    expectedOrigin: new URL(url).origin,
    filter,
    ref,
    ...(request.cmd === "search-page" && {
      text: request.text,
      role: request.role,
    }),
    offset,
    maxLength: MAX_TREE_LENGTH,
  };

  await injectPageAgent(tabId);
  const result = await callPageAgent(tabId, "readPage", options);
  // The page was replaced between the two calls, and the agent with it
  if (!result) {
    throw new Error(`Tab ${tabId} changed page during the reading: try again`);
  }
  if (!result.ok) {
    throw new Error(result.error);
  }
  return result.value;
}

export async function injectPageAgent(tabId: number): Promise<void> {
  await executeScript(tabId, { file: "/dist/page-agent.js" });
}

/**
 * Calls the page agent, once it is injected
 * @param deadline The time after which the page must not run the call any more
 * @returns A Promise that resolves with null when the page did not run the call: another one
 * replaced it, or the deadline is over. It resolves with undefined when the result was lost
 */
export async function callPageAgent<M extends keyof PageAgent>(
  tabId: number,
  method: M,
  argument: Parameters<PageAgent[M]>[0],
  deadline?: number
): Promise<Awaited<ReturnType<PageAgent[M]>> | null | undefined> {
  const code = createAgentCall(method, argument, deadline);
  const [result] = await executeScript(tabId, { code });
  return result;
}

async function executeScript(
  tabId: number,
  details: { file: string } | { code: string }
): Promise<any[]> {
  try {
    return await browser.tabs.executeScript(tabId, details);
  } catch (error) {
    throw new Error(
      `Firefox could not access the page of tab ${tabId}: ${
        error instanceof Error ? error.message : String(error)
      }. Its built-in pages, the PDF viewer and some protected sites are closed to extensions.`
    );
  }
}

/**
 * Creates the code of a call to the page agent. The argument only enters it as JSON, so that
 * no part of it can be read as code.
 */
export function createAgentCall(
  method: keyof PageAgent,
  argument: object,
  deadline = Infinity
): string {
  const json = JSON.stringify(argument)
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
  return `typeof browserControlPageAgent === "undefined" || Date.now() > ${deadline} ? null : browserControlPageAgent.${method}(${json})`;
}
