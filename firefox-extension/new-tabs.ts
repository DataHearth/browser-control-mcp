/**
 * Opens the tabs that Firefox does not let a page open for a click of the MCP server
 */
import type { OpenedTab } from "@browser-control-mcp/common";
import { executeFunction } from "./agent-calls";
import type { ReachedPage } from "./frames";
import { addOwnTab, isOwnTab } from "./own-tabs";
import type { BlockedTabMessage, NewTab } from "./page-agent-types";
import { checkUrlToLoad, getWebOrigin } from "./url-policy";

const START_TIMEOUT_MS = 3000;
const START_CHECK_INTERVAL_MS = 50;
// A little longer than the page agent: see page-popups.ts
const LATE_TAB_TIMEOUT_MS = 6000;
// For Firefox to tell of a tab that it did open: a page gets nothing of it with "noopener"
const NATIVE_TAB_DELAY_MS = 200;

export interface TabOutcome {
  tab?: OpenedTab;
  note?: string;
  // An address that is left to the assistant
  unopenedUrl?: string;
}

const POPUP_ADVICE =
  "Firefox only allows it on the sites whose pop-ups the user accepts: they can allow them for this site, with the icon that Firefox shows in the address bar, then you can do it again.";

/**
 * Opens a tab as the page would, on the same conditions as open-browser-tab
 */
export async function openForPage(
  { tabId, site }: ReachedPage,
  newTab: NewTab
): Promise<TabOutcome> {
  const { url, isBackground, form, hasName, isForm, isIsolated } = newTab;
  if (url === "about:blank") {
    return {
      note: `The page tried to open an empty tab to fill it in itself. ${POPUP_ADVICE}`,
    };
  }
  if (form?.hasFiles) {
    return {
      note: `The form was to be sent to another tab with files. ${POPUP_ADVICE}`,
    };
  }
  if (isForm && hasName) {
    // Sending it again could pay twice
    return {
      note: `The form goes to a tab that has a name: when that tab is open already, the form was sent there. Otherwise, it was not sent. ${POPUP_ADVICE}`,
    };
  }
  try {
    const checkedUrl = await checkUrlToLoad(url);
    // What the extension loads has all the cookies of its site, even those that are kept from the
    // other sites (SameSite=Strict), wherever a redirect leads. So the load starts from a page of
    // the same site, of which this one is the cheapest. An isolated page would get the rights of
    // that site there.
    if (!isIsolated && getWebOrigin(site)) {
      const { windowId } = await browser.tabs.get(tabId);
      const { id } = await browser.tabs.create({
        url: `${site}/robots.txt`,
        active: !isBackground,
        openerTabId: tabId,
        windowId,
      });
      addOwnTab(id!);
      if (await startLoad(id!, site, { ...newTab, url: checkedUrl })) {
        // The query of a form can hold what the user typed
        const shown = isForm ? checkedUrl.split("?", 1)[0] : checkedUrl;
        return { tab: { tabId: id!, url: shown, isDenied: false } };
      }
      await browser.tabs.remove(id!).catch(() => {});
    }
    return {
      note: "The page tried to open a new tab, but the extension could not do it in its name, so nothing was opened. Load the address with open-browser-tab only if it is what you expected: that site would take it for a visit of the user.",
      unopenedUrl: isForm ? undefined : checkedUrl,
    };
  } catch (error) {
    return {
      note: `The action was to open another tab, which was not done. ${(error as Error).message}`,
    };
  }
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

async function startLoad(
  tabId: number,
  origin: string,
  newTab: NewTab
): Promise<boolean> {
  const deadline = Date.now() + START_TIMEOUT_MS;
  const run = <A extends unknown[], T>(script: (...args: A) => T, args: A) =>
    Promise.race([
      // Once it is loaded: Firefox drops a load that starts before, in a tab that is behind
      executeFunction({ tabId, frameId: 0 }, script, args).catch(
        () => undefined
      ),
      sleep(deadline - Date.now()),
    ]);
  const readOrigin = () => run(() => location.origin, []);
  let shown = await readOrigin();
  while (!shown && Date.now() < deadline && isOwnTab(tabId)) {
    await sleep(START_CHECK_INTERVAL_MS);
    shown = await readOrigin();
  }
  // Only once: when its answer is lost, the load may have started
  return (
    shown === origin && (await run(loadFromPage, [origin, newTab])) !== false
  );
}

// Runs in the page, without anything of this file
function loadFromPage(
  origin: string,
  { url, form, from, hidesReferrer }: NewTab
): boolean {
  if (location.origin !== origin) {
    return false;
  }
  try {
    // The address that the other site is told, as far as the policy of the page allows
    history.replaceState(null, "", from);
  } catch {
    // That of a frame without an address
  }
  const create = <K extends "a" | "form" | "textarea">(tag: K) =>
    document.createElementNS(
      "http://www.w3.org/1999/xhtml",
      tag
    ) as HTMLElementTagNameMap[K];
  if (!form) {
    const link = create("a");
    link.href = url;
    link.rel = hidesReferrer ? "noreferrer" : "";
    document.documentElement.append(link);
    link.click();
    return true;
  }
  const copy = create("form");
  copy.method = "post";
  copy.action = url;
  copy.enctype = form.enctype;
  copy.rel = hidesReferrer ? "noreferrer" : "";
  copy.acceptCharset = "utf-8";
  for (const [name, value] of form.fields) {
    // An input would lose the line breaks
    const field = create("textarea");
    field.name = name;
    field.value = value;
    copy.append(field);
  }
  document.documentElement.append(copy);
  // A field may have the name of this method
  HTMLFormElement.prototype.submit.call(copy);
  return true;
}

/* Those that a page opens once the action was answered */

interface Expected {
  page: ReachedPage;
  deadline: number;
}
const expectedByTab = new Map<number, Expected>();
const lateByTab = new Map<number, Promise<TabOutcome>[]>();

/**
 * Starts or stops waiting for a tab that the page would open later, as the effect of an action
 */
export function expectLateTab(tabId: number, page?: ReachedPage): void {
  if (page) {
    const deadline = Date.now() + LATE_TAB_TIMEOUT_MS;
    expectedByTab.set(tabId, { page, deadline });
  } else {
    expectedByTab.delete(tabId);
  }
}

/**
 * Gets the tabs that a page opened since the answer to the last action there
 */
export async function takeLateTabs(tabId: number): Promise<TabOutcome[]> {
  const late = lateByTab.get(tabId) ?? [];
  lateByTab.delete(tabId);
  return Promise.all(late);
}

export function followLateTabs(): void {
  browser.runtime.onMessage.addListener(handleBlockedTab);
  browser.tabs.onCreated.addListener(({ openerTabId }) => {
    for (const tabId of expectedByTab.keys()) {
      if (openerTabId === undefined || openerTabId === tabId) {
        expectLateTab(tabId);
      }
    }
  });
}

// From the page agent, for the one tab that an action may still open
export function handleBlockedTab(
  message: BlockedTabMessage,
  { id, tab, frameId }: browser.runtime.MessageSender
): undefined {
  if (id !== browser.runtime.id || message?.type !== "blocked-tab") {
    return;
  }
  const tabId = tab?.id;
  const expected = tabId === undefined ? undefined : expectedByTab.get(tabId);
  if (
    !expected ||
    expected.page.frameId !== frameId ||
    Date.now() > expected.deadline ||
    !isOwnTab(tabId)
  ) {
    return;
  }
  const { page } = expected;
  const open = async (): Promise<TabOutcome> => {
    await sleep(NATIVE_TAB_DELAY_MS);
    if (expectedByTab.get(page.tabId) !== expected) {
      return {};
    }
    expectLateTab(page.tabId);
    // The user may be at something else by now
    const isBackground = message.newTab.isBackground || !tab?.active;
    return openForPage(page, { ...message.newTab, isBackground });
  };
  const late = lateByTab.get(page.tabId) ?? [];
  lateByTab.set(page.tabId, [...late, open()]);
}

export function forgetLateTabs(tabId: number): void {
  expectedByTab.delete(tabId);
  lateByTab.delete(tabId);
}
