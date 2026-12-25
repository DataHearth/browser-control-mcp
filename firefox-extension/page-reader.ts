import type {
  PageElementsExtensionMessage,
  ReadPageServerMessage,
  SearchPageServerMessage,
} from "@browser-control-mcp/common";
import { callPageAgent, getValue, injectPageAgent } from "./agent-calls";
import {
  checkFrameAccess,
  frameIdOf,
  type ReachedPage,
  reachPage,
} from "./frames";
import { searchFrames } from "./frame-search";
import type { ReadPageOptions } from "./page-agent-types";

const MAX_TREE_LENGTH = 50_000;

/**
 * Reads the structure of a page through the page agent, on the same conditions as its text
 */
export async function readPage(
  request: ReadPageServerMessage | SearchPageServerMessage
): Promise<
  Omit<PageElementsExtensionMessage, "resource" | "correlationId" | "tabId">
> {
  const { tabId, filter, ref, offset } = request;
  const page = await reachPage({ tabId, frameId: frameIdOf(ref) });
  await injectPageAgent(page);
  const inner = ref === undefined ? undefined : await openFrame(page, ref);
  const target = inner ?? page;
  const options: ReadPageOptions = {
    // The tab may navigate from here on: the agent refuses to read another site
    expectedOrigin: target.origin,
    filter,
    ref: inner ? undefined : ref,
    ...(request.cmd === "search-page" && {
      text: request.text,
      role: request.role,
    }),
    offset,
    maxLength: MAX_TREE_LENGTH,
  };
  const { frames, ...snapshot } = getValue(
    target,
    await callPageAgent(target, "readPage", options)
  );
  return {
    ...snapshot,
    isFrame: target.frameId !== 0,
    ...(request.cmd === "search-page" &&
      frames &&
      (await searchFrames(
        tabId,
        frames,
        request,
        MAX_TREE_LENGTH - snapshot.tree.length
      ))),
  };
}

// The page in an element, if it is a frame
async function openFrame(
  page: ReachedPage,
  ref: string
): Promise<ReachedPage | undefined> {
  const { tabId, origin: expectedOrigin } = page;
  const found = getValue(
    page,
    await callPageAgent(page, "findFrame", { expectedOrigin, ref })
  );
  if (!found) {
    return undefined;
  }
  const frame = { tabId, frameId: found.frameId };
  const reached = await checkFrameAccess(frame, found.url);
  await injectPageAgent(reached);
  return reached;
}
