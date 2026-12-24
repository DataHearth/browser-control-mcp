import type {
  NavigateTabServerMessage,
  OpenTabServerMessage,
  PageState,
} from "@browser-control-mcp/common";
import { isDomainInDenyList } from "./extension-config";
import { addOwnTab, checkOwnTab } from "./own-tabs";
import { isErrorPage, waitForIcon } from "./page-access";
import { checkUrlToLoad } from "./url-policy";

// The MCP server waits longer than this: see NAVIGATION_RESPONSE_TIMEOUT_MS in
// mcp-server/browser-api.ts.
const LOAD_TIMEOUT_MS = 20000;
// "complete" is not always the end: it comes first for the load that this one interrupts, and
// a page that redirects from a script or a meta tag starts to load again right after it.
const SETTLE_DELAY_MS = 250;

export class ClosedTabError extends Error {
  constructor(tabId: number) {
    super(`Tab ${tabId} was closed in the meantime`);
  }
}

interface WaitOptions {
  timeoutMs: number;
  // Firefox gives the first event of a navigation within milliseconds, and none when there is
  // no navigation: the wait ends after this time without any
  quietDelayMs: number;
  // Whether the tab must also end the load that it was in before
  waitsForEarlierLoad: boolean;
}

interface NavigationOutcome {
  hasMoved: boolean;
  isComplete: boolean;
  mayBeErrorPage: boolean;
}

export async function openTab({
  url: requestedUrl,
  newWindow,
  width,
  height,
}: OpenTabServerMessage): Promise<number | undefined> {
  if (!newWindow && (width !== undefined || height !== undefined)) {
    throw new Error("width and height only apply with newWindow");
  }
  const url = await checkUrlToLoad(requestedUrl);

  const tab = newWindow
    ? (await browser.windows.create({ url, width, height })).tabs?.[0]
    : await browser.tabs.create({ url });
  if (tab?.id !== undefined) {
    addOwnTab(tab.id);
  }
  return tab?.id;
}

export async function navigateTab({
  tabId,
  action,
  url,
}: NavigateTabServerMessage): Promise<PageState> {
  checkOwnTab(tabId, "navigated");
  const navigate = await getNavigation(tabId, action, url);
  const outcome = await waitForNavigation(tabId, navigate, {
    timeoutMs: LOAD_TIMEOUT_MS,
    quietDelayMs: 1000,
    waitsForEarlierLoad: true,
  });
  return getPageState(tabId, outcome);
}

/**
 * Tells where a tab is after a navigation
 * @returns A Promise that rejects when the tab ended on a domain of the deny list
 */
export async function getPageState(
  tabId: number,
  { mayBeErrorPage, ...outcome }: NavigationOutcome
): Promise<PageState> {
  // Its URL and its title are read together: the check of one covers the other
  const getTab = mayBeErrorPage ? waitForIcon : browser.tabs.get;
  const tab = await getTab(tabId).catch(() => {
    throw new ClosedTabError(tabId);
  });
  if (tab.url && (await isDomainInDenyList(tab.url))) {
    throw new Error(
      `Tab ${tabId} is now on a domain of the user defined deny list, so nothing is returned about it`
    );
  }
  return {
    url: tab.url,
    title: tab.title,
    ...outcome,
    isErrorPage: isErrorPage(tab),
  };
}

async function getNavigation(
  tabId: number,
  action: NavigateTabServerMessage["action"],
  url: string | undefined
): Promise<() => Promise<unknown>> {
  if (action !== "goto" && url !== undefined) {
    throw new Error(`The action "${action}" takes no URL`);
  }
  switch (action) {
    case "goto": {
      if (url === undefined) {
        throw new Error('The action "goto" needs a URL');
      }
      const checkedUrl = await checkUrlToLoad(url);
      return () => browser.tabs.update(tabId, { url: checkedUrl });
    }
    case "back":
      return () => browser.tabs.goBack(tabId);
    case "forward":
      return () => browser.tabs.goForward(tabId);
    case "reload":
      return () => browser.tabs.reload(tabId);
    default:
      throw new Error(`Unknown navigation action: ${action satisfies never}`);
  }
}

/**
 * Starts what may navigate a tab, then waits for the page to load, or for the time to run out.
 * It never ends as complete before `navigate` does.
 *
 * Every move, hash changes and history.pushState() included, gives an event with a URL. An
 * answer without a page (a download, "204 No Content") gives a "loading" and a "complete"
 * without one. The URL of a page comes while it loads, but that of an error page, or of a move
 * within the document, comes once it is complete.
 */
export function waitForNavigation(
  tabId: number,
  navigate: () => Promise<unknown>,
  { timeoutMs, quietDelayMs, waitsForEarlierLoad }: WaitOptions
): Promise<NavigationOutcome> {
  return new Promise((resolve, reject) => {
    let hasMoved = false;
    let hasEvent = false;
    let mayBeErrorPage = false;
    let settleTimer: number | undefined;
    let isSettling = false;
    let hasStarted = false;

    const stop = () => {
      window.clearTimeout(settleTimer);
      window.clearTimeout(deadline);
      browser.tabs.onUpdated.removeListener(onUpdated);
      browser.tabs.onRemoved.removeListener(onRemoved);
    };
    const finish = (isComplete: boolean) => {
      stop();
      resolve({ hasMoved, isComplete, mayBeErrorPage });
    };
    const fail = (error: unknown) => {
      stop();
      reject(error);
    };

    const settle = () => {
      window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(() => {
        if (hasStarted) {
          finish(true);
        }
      }, SETTLE_DELAY_MS);
    };
    const onUpdated = (
      _tabId: number,
      { status, url }: browser.tabs._OnUpdatedChangeInfo
    ) => {
      hasEvent = true;
      if (url !== undefined) {
        hasMoved = true;
        mayBeErrorPage = status === "complete";
      }
      // A page that keeps updating its URL gives a "complete" each time: they must not put off
      // the end
      if (status === "complete" && isSettling) {
        return;
      }
      window.clearTimeout(settleTimer);
      isSettling = status === "complete";
      if (isSettling) {
        settle();
      }
    };
    const onRemoved = (removedTabId: number) => {
      if (removedTabId === tabId) {
        fail(new ClosedTabError(tabId));
      }
    };
    const finishWithoutEvent = async () => {
      try {
        const { status } = await browser.tabs.get(tabId);
        const isComplete = status === "complete";
        if (!hasEvent && (isComplete || !waitsForEarlierLoad)) {
          finish(isComplete);
        }
      } catch {
        fail(new ClosedTabError(tabId));
      }
    };

    const deadline = window.setTimeout(() => finish(false), timeoutMs);
    browser.tabs.onUpdated.addListener(onUpdated, {
      tabId,
      properties: ["status", "url"],
    });
    browser.tabs.onRemoved.addListener(onRemoved);

    navigate().then(() => {
      hasStarted = true;
      if (!hasEvent) {
        settleTimer = window.setTimeout(finishWithoutEvent, quietDelayMs);
      } else if (isSettling) {
        settle();
      }
    }, fail);
  });
}
