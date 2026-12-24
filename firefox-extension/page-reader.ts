import type { ReadPageServerMessage } from "@browser-control-mcp/common";
import { checkTabAccess } from "./page-access";
import type {
  PageAgentResult,
  PageSnapshot,
  ReadPageOptions,
} from "./page-agent-types";

const MAX_TREE_LENGTH = 50_000;

/**
 * Reads the structure of a page through the page agent, on the same conditions as its text
 */
export async function readPage({
  tabId,
  filter,
  ref,
  offset,
}: ReadPageServerMessage): Promise<PageSnapshot> {
  const url = await checkTabAccess(tabId);
  const options: ReadPageOptions = {
    // The tab may navigate from here on: the agent refuses to read another site
    expectedOrigin: new URL(url).origin,
    filter,
    ref,
    offset,
    maxLength: MAX_TREE_LENGTH,
  };

  let results: (PageAgentResult<PageSnapshot> | undefined)[];
  try {
    await browser.tabs.executeScript(tabId, { file: "/dist/page-agent.js" });
    results = await browser.tabs.executeScript(tabId, {
      code: createAgentCall("readPage", options),
    });
  } catch (error) {
    throw new Error(
      `Firefox could not read tab ${tabId}: ${
        error instanceof Error ? error.message : String(error)
      }. Its built-in pages, the PDF viewer and some protected sites are closed to extensions.`
    );
  }

  const [result] = results;
  // The page was replaced between the two calls, and the agent with it
  if (!result) {
    throw new Error(`Tab ${tabId} changed page during the reading: try again`);
  }
  if (!result.ok) {
    throw new Error(result.error);
  }
  return result.value;
}

/**
 * Creates the code of a call to the page agent. The argument only enters it as JSON, so that
 * no part of it can be read as code.
 */
export function createAgentCall(method: "readPage", argument: object): string {
  const json = JSON.stringify(argument)
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
  return `typeof browserControlPageAgent === "undefined" ? undefined : browserControlPageAgent.${method}(${json})`;
}
