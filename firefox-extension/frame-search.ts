/**
 * Searches the frames of a page as the page itself was, one after the other: only those that the
 * user already gave access to, since a search must not open a dialog for each advertisement
 */
import type {
  SearchedFrame,
  SearchPageServerMessage,
} from "@browser-control-mcp/common";
import { callPageAgent, getValue, injectPageAgent } from "./agent-calls";
import { checkFrameAccess, type ReachedPage } from "./frames";
import { SiteAccessError } from "./page-access";
import type { PageSnapshot } from "./page-agent-types";

const MAX_FRAMES = 20;
// The MCP server waits longer: see PAGE_RESPONSE_TIMEOUT_MS in mcp-server/browser-api.ts
const TIMEOUT_MS = 5000;
// A frame that still loads does not answer
const FRAME_TIMEOUT_MS = 1500;
const MIN_TREE_LENGTH = 1000;

type InnerFrame = NonNullable<PageSnapshot["frames"]>[number];

/**
 * @param frames Those that the page has, and that those hold in turn
 * @param maxLength What all the trees may take together
 */
export async function searchFrames(
  tabId: number,
  frames: InnerFrame[],
  { filter, text, role }: SearchPageServerMessage,
  maxLength: number
): Promise<{ frames: SearchedFrame[]; unsearchedFrameCount: number }> {
  const deadline = Date.now() + TIMEOUT_MS;
  const waiting = [...frames];
  const searched: SearchedFrame[] = [];
  let left = maxLength;
  for (let next = waiting.shift(); next; next = waiting.shift()) {
    const { ref, url } = next;
    const skip = (reason: SearchedFrame["skipped"]) =>
      searched.push({
        ref,
        // Nothing names a domain of the deny list
        url: reason === "denied" ? undefined : url,
        tree: "",
        elementCount: 0,
        skipped: reason,
      });
    if (
      searched.length >= MAX_FRAMES ||
      Date.now() >= deadline ||
      left < MIN_TREE_LENGTH
    ) {
      // Not named: nothing was checked, and a page can have any number of them
      return {
        frames: searched,
        unsearchedFrameCount: waiting.length + 1,
      };
    }
    const search = async (page: ReachedPage): Promise<PageSnapshot> => {
      await injectPageAgent(page);
      const options = {
        expectedOrigin: page.origin,
        filter,
        text,
        role,
        maxLength: left,
      };
      return getValue(page, await callPageAgent(page, "readPage", options));
    };
    try {
      const frame = { tabId, frameId: next.frameId };
      const snapshot = await inTime(
        checkFrameAccess(frame, url, false).then(search),
        Math.min(FRAME_TIMEOUT_MS, deadline - Date.now())
      );
      left -= snapshot.tree.length;
      waiting.push(...(snapshot.frames ?? []));
      searched.push({
        ref,
        url: snapshot.url,
        tree: snapshot.tree,
        elementCount: snapshot.elementCount,
        nextOffset: snapshot.nextOffset,
        isTruncated: snapshot.isTruncated || undefined,
      });
    } catch (error) {
      skip(error instanceof SiteAccessError ? error.reason : "unreadable");
    }
  }
  return { frames: searched, unsearchedFrameCount: 0 };
}

function inTime<T>(answer: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: number | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = window.setTimeout(
      () => reject(new Error("The frame did not answer")),
      timeoutMs
    );
  });
  return Promise.race([answer, timeout]).finally(() =>
    window.clearTimeout(timer)
  );
}
