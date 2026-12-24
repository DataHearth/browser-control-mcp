import type {
  NavigateTabServerMessage,
  OpenTabServerMessage,
  TabNavigatedExtensionMessage,
} from "@browser-control-mcp/common";
import { isDomainInDenyList } from "./extension-config";
import { addOwnTab, isOwnTab } from "./own-tabs";
import { isErrorPage, waitForIcon } from "./page-access";
import { checkUrlToLoad } from "./url-policy";

// The MCP server waits longer than this: see NAVIGATION_RESPONSE_TIMEOUT_MS in
// mcp-server/browser-api.ts.
const LOAD_TIMEOUT_MS = 20000;
// Firefox says nothing when there is no history entry to go to. Otherwise, the first event
// comes within milliseconds.
const NO_NAVIGATION_DELAY_MS = 1000;
// "complete" is not always the end: it comes first for the load that this one interrupts, and
// a page that redirects from a script or a meta tag starts to load again right after it.
const SETTLE_DELAY_MS = 250;

type NavigationResult = Omit<
  TabNavigatedExtensionMessage,
  "resource" | "correlationId"
>;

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
}: NavigateTabServerMessage): Promise<NavigationResult> {
  if (!isOwnTab(tabId)) {
    throw new Error(
      `Tab ${tabId} was not opened by the MCP server, so it must not be navigated. ` +
        "Open the page in a new tab with open-browser-tab instead."
    );
  }
  const navigate = await getNavigation(tabId, action, url);
  const { mayBeErrorPage, ...outcome } = await waitForNavigation(
    tabId,
    navigate
  );

  // Its URL and its title are read together: the check of one covers the other
  const getTab = mayBeErrorPage ? waitForIcon : browser.tabs.get;
  const tab = await getTab(tabId).catch(() => {
    throw createClosedTabError(tabId);
  });
  if (tab.url && (await isDomainInDenyList(tab.url))) {
    throw new Error(
      `Tab ${tabId} is now on a domain of the user defined deny list, so nothing is returned about it`
    );
  }
  return {
    tabId,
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
 * Starts a navigation and waits for the page to load, or for the time to run out.
 *
 * Every move, hash changes and history.pushState() included, gives an event with a URL. An
 * answer without a page (a download, "204 No Content") gives a "loading" and a "complete"
 * without one. The URL of a page comes while it loads, but that of an error page, or of a move
 * within the document, comes once it is complete.
 */
function waitForNavigation(
  tabId: number,
  navigate: () => Promise<unknown>
): Promise<{
  hasMoved: boolean;
  isComplete: boolean;
  mayBeErrorPage: boolean;
}> {
  return new Promise((resolve, reject) => {
    let hasMoved = false;
    let hasEvent = false;
    let mayBeErrorPage = false;
    let settleTimer: number | undefined;
    let isSettling = false;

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
        settleTimer = window.setTimeout(() => finish(true), SETTLE_DELAY_MS);
      }
    };
    const onRemoved = (removedTabId: number) => {
      if (removedTabId === tabId) {
        fail(createClosedTabError(tabId));
      }
    };
    const finishWithoutEvent = async () => {
      try {
        const { status } = await browser.tabs.get(tabId);
        // The tab may still be loading the page it was opened with
        if (!hasEvent && status === "complete") {
          finish(true);
        }
      } catch {
        fail(createClosedTabError(tabId));
      }
    };

    const deadline = window.setTimeout(() => finish(false), LOAD_TIMEOUT_MS);
    browser.tabs.onUpdated.addListener(onUpdated, {
      tabId,
      properties: ["status", "url"],
    });
    browser.tabs.onRemoved.addListener(onRemoved);

    navigate().then(() => {
      if (!hasEvent) {
        settleTimer = window.setTimeout(
          finishWithoutEvent,
          NO_NAVIGATION_DELAY_MS
        );
      }
    }, fail);
  });
}

function createClosedTabError(tabId: number): Error {
  return new Error(`Tab ${tabId} was closed during the navigation`);
}
