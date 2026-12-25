import type {
  ActionDoneExtensionMessage,
  CheckUploadServerMessage,
  ClickElementServerMessage,
  DragElementServerMessage,
  HoverElementServerMessage,
  OpenedTab,
  PressKeyServerMessage,
  ScrollPageServerMessage,
  SelectOptionsServerMessage,
  TypeTextServerMessage,
  InsertTextServerMessage,
  UploadFilesServerMessage,
} from "@browser-control-mcp/common";
import { isDomainInDenyList } from "./extension-config";
import { copyHoverStyles } from "./hover-styles";
import { ClosedTabError, getPageState, waitForNavigation } from "./navigation";
import { addOwnTab, checkOwnTab } from "./own-tabs";
import { checkTabAccess } from "./page-access";
import type {
  ActionResult,
  ElementOptions,
  PageAgent,
  PageAgentResult,
  ScrollResult,
  TargetInfo,
} from "./page-agent-types";
import { callPageAgent, injectPageAgent } from "./page-reader";
import { checkUrlToLoad, isLoopbackHost } from "./url-policy";

// The time for all that comes before the action, then for its effect, then for the last answer
// of the page. The MCP server waits longer than their sum: see ACTION_RESPONSE_TIMEOUT_MS in
// mcp-server/browser-api.ts.
const PREPARATION_TIMEOUT_MS = 10000;
const EFFECT_TIMEOUT_MS = 10000;
const NO_EFFECT_DELAY_MS = 300;
const LATE_ANSWER_TIMEOUT_MS = 1000;

const MAX_NAMED_HOSTS = 5;

type ActionServerMessage =
  | ClickElementServerMessage
  | HoverElementServerMessage
  | DragElementServerMessage
  | TypeTextServerMessage
  | InsertTextServerMessage
  | SelectOptionsServerMessage
  | PressKeyServerMessage
  | UploadFilesServerMessage;

type ActionOutcome = Omit<
  ActionDoneExtensionMessage,
  "resource" | "correlationId" | "tabId"
>;

type ActionMethod =
  | "click"
  | "hover"
  | "drag"
  | "typeText"
  | "selectOptions"
  | "pressKey"
  | "upload";

/**
 * Acts on an element of an own tab, on the same conditions as reading its page
 */
export async function performAction(
  request: ActionServerMessage
): Promise<ActionOutcome> {
  const { tabId } = request;
  const deadline = Date.now() + PREPARATION_TIMEOUT_MS;
  const { origin: expectedOrigin, hostname } = await reachPage(tabId, deadline);
  // Users test their own applications there
  const allowSecretFields = isLoopbackHost(hostname);

  switch (request.cmd) {
    case "click-element": {
      const { target, button, count } = request;
      const options = { expectedOrigin, target, button };
      const info = await inspectTarget(tabId, options, deadline);
      return act(
        tabId,
        "click",
        {
          ...options,
          count,
          expectedRef: info.ref,
          expectedTargetUrl: info.targetUrl,
        },
        info
      );
    }
    case "hover-element":
      return act(tabId, "hover", { expectedOrigin, target: request.target });
    case "drag-element":
      return act(tabId, "drag", {
        expectedOrigin,
        from: request.from,
        to: request.to,
      });
    case "press-key": {
      const { ref, key, modifiers, repeat } = request;
      const press = { key, modifiers, repeat };
      const options = { expectedOrigin, ref, press };
      const info = await inspectTarget(tabId, options, deadline);
      return act(
        tabId,
        "pressKey",
        { ...options, allowSecretFields, expectedTargetUrl: info.targetUrl },
        info
      );
    }
    case "type-text":
    case "insert-text":
      return act(tabId, "typeText", {
        expectedOrigin,
        ref: request.ref,
        text: request.text,
        mode: request.cmd === "insert-text" ? "insert" : request.mode,
        allowSecretFields,
      });
    case "select-options":
      return act(tabId, "selectOptions", {
        expectedOrigin,
        ref: request.ref,
        options: request.options,
        allowSecretFields,
      });
    case "upload-files": {
      const { ref, files } = request;
      const info = await inspectUpload(request, expectedOrigin, deadline);
      return act(tabId, "upload", { expectedOrigin, ref, files }, info);
    }
  }
}

/**
 * Checks all that can be before the server sends the content of files
 */
export async function checkUpload(
  request: CheckUploadServerMessage
): Promise<void> {
  const deadline = Date.now() + PREPARATION_TIMEOUT_MS;
  const { origin } = await reachPage(request.tabId, deadline);
  await inspectUpload(request, origin, deadline);
}

async function inspectUpload(
  { tabId, ref, files }: CheckUploadServerMessage | UploadFilesServerMessage,
  expectedOrigin: string,
  deadline: number
): Promise<TargetInfo> {
  const options = {
    expectedOrigin,
    ref,
    files: files.map(({ name, type, lastModified }) => ({
      name,
      type,
      lastModified,
    })),
  };
  return getValue(
    tabId,
    await answerInTime(
      tabId,
      callPageAgent(tabId, "checkUpload", options, deadline),
      deadline
    )
  );
}

/**
 * Scrolls the page of an own tab, or one of its containers
 */
export async function scrollPage({
  tabId,
  ref,
  direction = ref === undefined ? "down" : undefined,
  amount,
}: ScrollPageServerMessage): Promise<ScrollResult> {
  if (amount !== undefined && direction === undefined) {
    throw new Error("amount only applies with direction");
  }
  const deadline = Date.now() + PREPARATION_TIMEOUT_MS;
  const { origin: expectedOrigin } = await reachPage(tabId, deadline);
  const options = { expectedOrigin, ref, direction, amount };
  return getValue(
    tabId,
    await answerInTime(
      tabId,
      callPageAgent(tabId, "scroll", options, deadline),
      deadline
    )
  );
}

// Makes the page agent ready, and gives the URL that was checked
async function reachPage(tabId: number, deadline: number): Promise<URL> {
  checkOwnTab(tabId, "acted on");
  const url = new URL(await checkTabAccess(tabId));
  await answerInTime(tabId, injectPageAgent(tabId), deadline);
  return url;
}

/**
 * Finds what an activation would load, and applies the URL policy to it: a click must not open
 * what navigate-browser-tab refuses. The agent then checks that the page did not change it.
 */
async function inspectTarget(
  tabId: number,
  options: Parameters<PageAgent["inspectTarget"]>[0],
  deadline: number
): Promise<TargetInfo> {
  const target = getValue(
    tabId,
    await answerInTime(
      tabId,
      callPageAgent(tabId, "inspectTarget", options, deadline),
      deadline
    )
  );
  if (target.targetUrl !== undefined) {
    await checkUrlToLoad(target.targetUrl).catch((error: Error) => {
      throw new Error(
        `This element leads to an address that must not be loaded, so nothing was done. ${error.message}`
      );
    });
  }
  return target;
}

async function act<M extends ActionMethod>(
  tabId: number,
  method: M,
  options: Parameters<PageAgent[M]>[0],
  target?: TargetInfo
): Promise<ActionOutcome> {
  let answer: Partial<ActionResult> | undefined;
  let failure: Error | undefined;
  let running: Promise<void> | undefined;
  let unreadHosts: string[] = [];
  const run = async () => {
    const result: PageAgentResult<ActionResult> | null | undefined =
      await callPageAgent(
        tabId,
        method,
        options,
        Date.now() + EFFECT_TIMEOUT_MS
      ).catch((error) => {
        failure = error;
        return undefined;
      });
    answer =
      result === undefined
        ? { note: "The page went away before it could confirm the action." }
        : getValue(tabId, result);
    if (answer.unreadStyles) {
      unreadHosts = await copyHoverStyles(tabId, answer.unreadStyles).catch(
        // The page went away
        () => []
      );
    }
  };

  const openedTabIds: number[] = [];
  const onCreated = ({ id, openerTabId }: browser.tabs.Tab) => {
    if (openerTabId === tabId && id !== undefined) {
      addOwnTab(id);
      openedTabIds.push(id);
    }
  };
  browser.tabs.onCreated.addListener(onCreated);
  const page = await waitForNavigation(tabId, () => (running = run()), {
    timeoutMs: EFFECT_TIMEOUT_MS,
    quietDelayMs: NO_EFFECT_DELAY_MS,
    waitsForEarlierLoad: false,
  })
    .finally(() => browser.tabs.onCreated.removeListener(onCreated))
    .then((outcome) => getPageState(tabId, outcome))
    .catch(async (error) => {
      if (!(error instanceof ClosedTabError)) {
        throw error;
      }
      // The answer of a page that closes its own tab can come right after the event
      const deadline = Date.now() + LATE_ANSWER_TIMEOUT_MS;
      await answerInTime(tabId, running!, deadline).catch(() => {});
      if (answer?.element === undefined) {
        throw new Error(
          `${error.message}. Its page did not confirm the action, which may have had its effect all the same.`
        );
      }
      return undefined;
    });

  if (failure && !page?.hasMoved) {
    throw failure;
  }
  if (!answer) {
    throw new Error(
      `The page of tab ${tabId} did not answer within ${
        EFFECT_TIMEOUT_MS / 1000
      } seconds. The action probably opened a dialog in that tab (a message, a confirmation, printing...), ` +
        "which only the user can close: ask them to do it, then read the page again to see what the action did."
    );
  }
  const { ref, element = target?.element } = answer;
  const notes = [
    answer.note,
    method === "hover" ? describeUnreadHosts(unreadHosts) : undefined,
  ];
  const description =
    ref !== undefined && page?.isComplete
      ? await describeAgain(tabId, { ...options, ref })
      : undefined;
  const openedTabs = await describeOpenedTabs(openedTabIds);
  return {
    element: description?.element ?? element,
    note: [...notes, description?.note].filter(Boolean).join(" ") || undefined,
    page,
    openedTabs,
    unopenedUrl:
      !page || page.hasMoved || !page.isComplete || openedTabs.length > 0
        ? undefined
        : target?.targetUrl,
  };
}

function describeUnreadHosts(hosts: string[]): string | undefined {
  if (hosts.length === 0) {
    return undefined;
  }
  const others = hosts.length - MAX_NAMED_HOSTS;
  return (
    `The page has styles that the extension could not read, from ${hosts.slice(0, MAX_NAMED_HOSTS).join(", ")}` +
    (others > 0 ? ` and ${others} more` : "") +
    ". What they show under the pointer may stay hidden. The extension only reads those of the sites that the user granted it access to, when no redirect leads to them."
  );
}

/**
 * Describes an element after the scripts of its page had the time to follow the action: many
 * only update the page once the events are over
 * @returns A Promise that resolves with undefined when the tab went to another page
 */
async function describeAgain(
  tabId: number,
  { expectedOrigin, ref }: ElementOptions
): Promise<Partial<ActionResult> | undefined> {
  const result = await answerInTime(
    tabId,
    callPageAgent(tabId, "describeElement", { expectedOrigin, ref }),
    Date.now() + LATE_ANSWER_TIMEOUT_MS
  ).catch(() => undefined);
  return result?.ok === false
    ? { note: "That element is no longer in the page." }
    : result?.value;
}

async function describeOpenedTabs(tabIds: number[]): Promise<OpenedTab[]> {
  const tabs = await Promise.all(
    // One that is closed already
    tabIds.map((tabId) => browser.tabs.get(tabId).catch(() => undefined))
  );
  return Promise.all(
    tabs
      .filter((tab) => tab !== undefined)
      .map(async ({ id, url }) => {
        const hasPage = !!url && url !== "about:blank";
        const isDenied = hasPage && (await isDomainInDenyList(url));
        return {
          tabId: id!,
          url: hasPage && !isDenied ? url : undefined,
          isDenied,
        };
      })
  );
}

function getValue<T>(
  tabId: number,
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

// Scripts wait for the end of a page's loading, and a busy page answers nothing
async function answerInTime<T>(
  tabId: number,
  answer: Promise<T>,
  deadline: number
): Promise<T> {
  let timer: number | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = window.setTimeout(
      () =>
        reject(
          new Error(
            `The page of tab ${tabId} did not answer within ${
              PREPARATION_TIMEOUT_MS / 1000
            } seconds, so nothing was done. It may still be loading, or the user may have to close a dialog that it opened.`
          )
        ),
      deadline - Date.now()
    );
  });
  return Promise.race([answer, timeout]).finally(() =>
    window.clearTimeout(timer)
  );
}
