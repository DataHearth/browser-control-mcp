import type {
  ActionDoneExtensionMessage,
  CheckUploadServerMessage,
  ClickElementServerMessage,
  ClickWithModifiersServerMessage,
  DragElementServerMessage,
  HoverElementServerMessage,
  InsertTextServerMessage,
  OpenedTab,
  PressKeyServerMessage,
  ScrollPageServerMessage,
  SelectOptionsServerMessage,
  TypeTextServerMessage,
  UploadFilesServerMessage,
} from "@browser-control-mcp/common";
import { callPageAgent, getValue, injectPageAgent } from "./agent-calls";
import { isDomainInDenyList } from "./extension-config";
import { findObstacle, frameIdOf, type ReachedPage, reachPage } from "./frames";
import { copyHoverStyles } from "./hover-styles";
import { ClosedTabError, getPageState, waitForNavigation } from "./navigation";
import { addOwnTab, checkOwnTab } from "./own-tabs";
import type {
  ActionResult,
  ElementState,
  MouseTarget,
  NewTab,
  PageAgent,
  PageAgentResult,
  ScrollResult,
  TargetInfo,
} from "./page-agent-types";
import { checkUrlToLoad, getWebOrigin, isLoopbackHost } from "./url-policy";

// The time for all that comes before the action, then for its effect, then for the last answer
// of the page. The MCP server waits longer than their sum: see ACTION_RESPONSE_TIMEOUT_MS in
// mcp-server/browser-api.ts.
const PREPARATION_TIMEOUT_MS = 10000;
const EFFECT_TIMEOUT_MS = 10000;
const NO_EFFECT_DELAY_MS = 300;
const LATE_ANSWER_TIMEOUT_MS = 1000;
// Firefox tells nothing of the loads of a frame
const FRAME_LOAD_TIMEOUT_MS = 2000;
const FRAME_LOAD_CHECK_INTERVAL_MS = 100;
// Firefox scrolls the pages around a frame a moment later
const FRAME_SCROLL_DELAY_MS = 300;

const MAX_NAMED_HOSTS = 5;

type ActionServerMessage =
  | ClickElementServerMessage
  | ClickWithModifiersServerMessage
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
  const deadline = Date.now() + PREPARATION_TIMEOUT_MS;
  const { page, allowSecretFields } = await prepare(
    request.tabId,
    refsOf(request),
    deadline
  );
  const { origin: expectedOrigin } = page;

  switch (request.cmd) {
    case "click-element":
    case "click-with-modifiers": {
      const { target, button, count } = request;
      const options = { expectedOrigin, target, button };
      const info = await inspectTarget(page, options, deadline);
      return act(
        page,
        "click",
        {
          ...options,
          count,
          modifiers:
            request.cmd === "click-with-modifiers" ? request.modifiers : [],
          expectedRef: info.ref,
          expectedTargetUrl: info.targetUrl,
        },
        info
      );
    }
    case "hover-element": {
      const { target } = request;
      await checkPointed(page, [target], deadline);
      return act(page, "hover", { expectedOrigin, target });
    }
    case "drag-element": {
      const { from, to } = request;
      await checkPointed(page, [from, to], deadline);
      return act(page, "drag", { expectedOrigin, from, to });
    }
    case "press-key": {
      const { ref, key, modifiers, repeat } = request;
      const press = { key, modifiers, repeat };
      const options = { expectedOrigin, ref, press };
      const info = await inspectTarget(page, options, deadline);
      return act(
        page,
        "pressKey",
        { ...options, allowSecretFields, expectedTargetUrl: info.targetUrl },
        info
      );
    }
    case "type-text":
    case "insert-text":
      await checkFrame(page, deadline);
      return act(page, "typeText", {
        expectedOrigin,
        ref: request.ref,
        text: request.text,
        mode: request.cmd === "insert-text" ? "insert" : request.mode,
        allowSecretFields,
      });
    case "select-options":
      await checkFrame(page, deadline);
      return act(page, "selectOptions", {
        expectedOrigin,
        ref: request.ref,
        options: request.options,
        allowSecretFields,
      });
    case "upload-files": {
      const { ref, files } = request;
      const info = await inspectUpload(page, request, deadline);
      return act(page, "upload", { expectedOrigin, ref, files }, info);
    }
  }
}

function refsOf(request: ActionServerMessage): (string | undefined)[] {
  const refOf = (target: MouseTarget) =>
    "ref" in target ? target.ref : undefined;
  switch (request.cmd) {
    case "click-element":
    case "click-with-modifiers":
    case "hover-element":
      return [refOf(request.target)];
    case "drag-element":
      return [request.from, request.to].map(
        // A point is always one of the page of the tab
        (target) => refOf(target) ?? ""
      );
    default:
      return [request.ref];
  }
}

/**
 * Checks all that can be before the server sends the content of files
 */
export async function checkUpload(
  request: CheckUploadServerMessage
): Promise<void> {
  const deadline = Date.now() + PREPARATION_TIMEOUT_MS;
  const { page } = await prepare(request.tabId, [request.ref], deadline);
  await inspectUpload(page, request, deadline);
}

async function inspectUpload(
  page: ReachedPage,
  { ref, files }: CheckUploadServerMessage | UploadFilesServerMessage,
  deadline: number
): Promise<TargetInfo> {
  await checkFrame(page, deadline);
  const options = {
    expectedOrigin: page.origin,
    ref,
    files: files.map(({ name, type, lastModified }) => ({
      name,
      type,
      lastModified,
    })),
  };
  return ask(page, "checkUpload", options, deadline);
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
  const { page } = await prepare(tabId, [ref], deadline);
  const options = { expectedOrigin: page.origin, ref, direction, amount };
  return ask(page, "scroll", options, deadline);
}

// Finds the page that holds the elements, checks its access and makes its agent ready
async function prepare(
  tabId: number,
  refs: (string | undefined)[],
  deadline: number
): Promise<{ page: ReachedPage; allowSecretFields: boolean }> {
  checkOwnTab(tabId, "acted on");
  const tabPage = await reachPage({ tabId, frameId: 0 });
  const frame = { tabId, frameId: frameIdOf(refs) };
  const page =
    frame.frameId === 0
      ? tabPage
      : await answerInTime(tabId, reachPage(frame), deadline);
  await answerInTime(tabId, injectPageAgent(page), deadline);
  // Users test their own applications there
  const allowSecretFields = [tabPage, page].every(({ origin }) =>
    isLoopbackHost(new URL(origin).hostname)
  );
  return { page, allowSecretFields };
}

type Value<M extends keyof PageAgent> =
  Awaited<ReturnType<PageAgent[M]>> extends PageAgentResult<infer T>
    ? T
    : never;

// For what comes before an action, and has no effect of its own
async function ask<M extends keyof PageAgent>(
  page: ReachedPage,
  method: M,
  options: Parameters<PageAgent[M]>[0],
  deadline: number
): Promise<Value<M>> {
  const result = await answerInTime(
    page.tabId,
    callPageAgent(page, method, options, deadline),
    deadline
  );
  return getValue(page, result as PageAgentResult<Value<M>> | null | undefined);
}

async function checkFrame(page: ReachedPage, deadline: number): Promise<void> {
  if (page.frameId !== 0) {
    await answerInTime(page.tabId, findObstacle(page, []), deadline);
  }
}

async function checkPointed(
  page: ReachedPage,
  pointedTargets: MouseTarget[],
  deadline: number
): Promise<void> {
  // The action checks the rest itself
  if (page.frameId !== 0) {
    await inspect(
      page,
      { expectedOrigin: page.origin, pointedTargets },
      deadline
    );
  }
}

/**
 * Inspects the target of an action, and checks that the pages around its frame let the user reach
 * it. The frame can be out of their visible part: scrolling to the element inside also scrolls
 * them.
 */
async function inspect(
  page: ReachedPage,
  options: Parameters<PageAgent["inspectTarget"]>[0],
  deadline: number
): Promise<TargetInfo> {
  const { tabId, origin: expectedOrigin } = page;
  for (let hasScrolled = false; ; hasScrolled = true) {
    const target = await ask(page, "inspectTarget", options, deadline);
    const { ref, points = [] } = target;
    const obstacle =
      page.frameId === 0
        ? undefined
        : await answerInTime(tabId, findObstacle(page, points), deadline);
    if (obstacle === undefined) {
      return target;
    }
    if (hasScrolled) {
      throw new Error(obstacle);
    }
    await ask(page, "scroll", { expectedOrigin, ref }, deadline);
    await sleep(FRAME_SCROLL_DELAY_MS);
  }
}

/**
 * Finds what an activation would load, and applies the URL policy to it: a click must not open
 * what navigate-browser-tab refuses. The agent then checks that the page did not change it.
 */
async function inspectTarget(
  page: ReachedPage,
  options: Parameters<PageAgent["inspectTarget"]>[0],
  deadline: number
): Promise<TargetInfo> {
  const target = await inspect(page, options, deadline);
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
  frame: ReachedPage,
  method: M,
  options: Parameters<PageAgent[M]>[0],
  target?: TargetInfo
): Promise<ActionOutcome> {
  const { tabId } = frame;
  const isInFrame = frame.frameId !== 0;
  let answer: Partial<ActionResult> | undefined;
  let failure: Error | undefined;
  let running: Promise<void> | undefined;
  let unreadHosts: string[] = [];
  const run = async () => {
    const result: PageAgentResult<ActionResult> | null | undefined =
      await callPageAgent(
        frame,
        method,
        options,
        Date.now() + EFFECT_TIMEOUT_MS
      ).catch((error) => {
        // The page around a frame may remove it
        failure = isInFrame ? undefined : error;
        return undefined;
      });
    answer =
      result === undefined
        ? { note: "The page went away before it could confirm the action." }
        : getValue(frame, result);
    if (answer.unreadStyles) {
      unreadHosts = await copyHoverStyles(frame, answer.unreadStyles).catch(
        // The page went away
        () => []
      );
    }
  };

  const openedTabIds: number[] = [];
  let hasNewTab = false;
  const onCreated = ({ id, openerTabId }: browser.tabs.Tab) => {
    hasNewTab = true;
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
  // A page that is still loading can be the one of the action
  const isSamePage = !!page && !page.hasMoved;
  const isStill = isSamePage && page.isComplete;
  const followsInFrame =
    isInFrame && isStill && target?.targetUrl !== undefined && !answer.newTab;
  const state =
    ref !== undefined && (page?.isComplete || isSamePage)
      ? await describeAgain(frame, ref, followsInFrame)
      : undefined;
  const hasFrameMoved = isInFrame && isStill && state === null;
  // The others do not follow the pop-ups: it would be the one of an earlier action
  const popup = ["click", "pressKey"].includes(method)
    ? state?.blockedPopup
    : undefined;
  // One that Firefox let the page open may not say where it comes from
  const opened =
    !isSamePage || hasFrameMoved || hasNewTab
      ? undefined
      : answer.newTab
        ? await openNewTab(tabId, answer.newTab)
        : popup !== undefined
          ? await openPopup(frame, popup)
          : undefined;
  const openedTabs = [
    ...(await describeOpenedTabs(openedTabIds)),
    ...(opened?.tab ? [opened.tab] : []),
  ];
  return {
    element: state?.element ?? element,
    note:
      [
        answer.note,
        method === "hover" ? describeUnreadHosts(unreadHosts) : undefined,
        state && state.element === undefined
          ? "That element is no longer in the page."
          : undefined,
        opened?.note,
      ]
        .filter(Boolean)
        .join(" ") || undefined,
    page,
    hasFrameMoved: hasFrameMoved || undefined,
    openedTabs,
    unopenedUrl:
      opened || !isStill || hasFrameMoved || openedTabs.length > 0
        ? opened?.unopenedUrl
        : target?.targetUrl,
  };
}

interface OpenedByUs {
  tab?: OpenedTab;
  note?: string;
  unopenedUrl?: string;
}

/**
 * Opens the tab that a script of the page asked for. Unlike the address of a link, nobody saw this
 * one before the action, and what an extension loads has all the cookies of its site, even those
 * that are kept from the other sites (SameSite=Strict).
 */
async function openPopup(
  { tabId, origin }: ReachedPage,
  url: string
): Promise<OpenedByUs> {
  const isSafe =
    url === "about:blank" ||
    getWebOrigin(url) === origin ||
    // Refused below
    !(await checkUrlToLoad(url).catch(() => undefined));
  return isSafe
    ? openNewTab(tabId, { url, isBackground: false })
    : {
        note: "The page tried to open another site in a new tab, which is left to you: that site would take it for a visit of the user. Load its address, given below, only if it is what you expected.",
        unopenedUrl: url,
      };
}

/**
 * Opens a tab that Firefox would have opened for a click of the user, on the same conditions as
 * open-browser-tab
 */
async function openNewTab(
  tabId: number,
  { url, isBackground }: NewTab
): Promise<OpenedByUs> {
  if (url === "about:blank") {
    return {
      note: "The page tried to open an empty tab to fill it in itself, which Firefox blocks for a click that is not made by the user: ask them to do it.",
    };
  }
  try {
    const checkedUrl = await checkUrlToLoad(url);
    const { windowId } = await browser.tabs.get(tabId);
    const { id } = await browser.tabs.create({
      url: checkedUrl,
      active: !isBackground,
      openerTabId: tabId,
      windowId,
    });
    addOwnTab(id!);
    return { tab: { tabId: id!, url: checkedUrl, isDenied: false } };
  } catch (error) {
    return {
      note: `The action was to open another tab, which was not done. ${(error as Error).message}`,
    };
  }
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
 * @param isExpectedToMove Whether to wait for a frame to load another page
 * @returns A Promise that resolves with null when the page is gone, with undefined when it did
 * not answer
 */
async function describeAgain(
  frame: ReachedPage,
  ref: string,
  isExpectedToMove: boolean
): Promise<ElementState | null | undefined> {
  const describe = async () => {
    const result = await answerInTime(
      frame.tabId,
      callPageAgent(frame, "describeElement", {
        expectedOrigin: frame.origin,
        ref,
      }).then(
        (result) => result ?? null,
        () => null
      ),
      Date.now() + LATE_ANSWER_TIMEOUT_MS
    ).catch(() => undefined);
    if (result === undefined) {
      return undefined;
    }
    // Refused by the agent of another site
    return result?.ok ? result.value : null;
  };
  const deadline = Date.now() + FRAME_LOAD_TIMEOUT_MS;
  const first = await describe();
  let last = first;
  while (isExpectedToMove && last && Date.now() < deadline) {
    await sleep(FRAME_LOAD_CHECK_INTERVAL_MS);
    last = await describe();
  }
  // Only the first one tells of a pop-up
  return last && { ...last, blockedPopup: first?.blockedPopup };
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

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
