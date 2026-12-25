import { isDomainInDenyList } from "./extension-config";
import { getHostPattern, getSite } from "./url-policy";

// Firefox 162 gives an error page its icon 0.2 s after its load is complete
const ICON_TIMEOUT_MS = 1500;
const ICON_CHECK_INTERVAL_MS = 50;

/**
 * Checks that the content of a tab may be read: its domain is not in the deny list, and the
 * user granted access to it.
 * @returns A Promise that resolves with the URL that was checked
 */
export async function checkTabAccess(tabId: number): Promise<string> {
  const tab = await browser.tabs.get(tabId);
  const { url } = tab;
  if (!url) {
    throw new Error(`The page of tab ${tabId} is not known yet`);
  }
  if (await isDomainInDenyList(url)) {
    throw new Error(`Domain in tab URL is in the deny list`);
  }
  if (isErrorPage(tab)) {
    throw createErrorPageError(tabId);
  }
  if (tab.discarded) {
    throw new Error(
      `Tab ${tabId} is unloaded, as Firefox does to save memory or after a restart: its page cannot be read. Ask the user to open that tab, ` +
        "or reload it with navigate-browser-tab if it was opened with open-browser-tab."
    );
  }
  await checkForUrlPermission(tabId, url);
  return url;
}

/**
 * Tells whether Firefox shows its own error page in place of a web page, whose URL the tab
 * keeps. Only the icon tells: web pages cannot use one of the browser's.
 */
export function isErrorPage({ url, favIconUrl }: browser.tabs.Tab): boolean {
  return (
    /^https?:/.test(url ?? "") &&
    !!favIconUrl?.startsWith("chrome://global/skin/icons/")
  );
}

/**
 * Waits until the icon of a tab is known, or for a short time: many pages have none. Before
 * that, isErrorPage() cannot tell an error page.
 */
export async function waitForIcon(tabId: number): Promise<browser.tabs.Tab> {
  const deadline = Date.now() + ICON_TIMEOUT_MS;
  let tab = await browser.tabs.get(tabId);
  while (!tab.favIconUrl && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, ICON_CHECK_INTERVAL_MS));
    tab = await browser.tabs.get(tabId);
  }
  return tab;
}

function createErrorPageError(tabId: number): Error {
  return new Error(
    `The page of tab ${tabId} could not be loaded: Firefox shows an error page instead, which cannot be read`
  );
}

// Check that the user has granted permission to access the URL's domain.
// This will open the options page with a URL parameter to request permission
// and throw an error to indicate that the request cannot proceed until permission is granted.
async function checkForUrlPermission(
  tabId: number,
  url: string
): Promise<void> {
  const granted = await browser.permissions.contains({
    origins: [getHostPattern(url)],
  });

  if (!granted) {
    if (isErrorPage(await waitForIcon(tabId))) {
      throw createErrorPageError(tabId);
    }
    await askForAccess(url);
  }
}

export class SiteAccessError extends Error {
  constructor(
    readonly reason: "denied" | "not-granted",
    message: string
  ) {
    super(message);
  }
}

async function askForAccess(url: string): Promise<never> {
  await openPermissionDialog(url);
  throw new Error(
    `The user has not yet granted permission to access "${getSite(
      url
    )}". A dialog is now being opened to request permission. If the user grants permission, you can try the request again.`
  );
}

/**
 * Checks that the content of a site may be read, wherever it shows
 * @param mayAsk Whether to ask the user for the access when it is missing
 */
export async function checkSiteAccess(
  url: string,
  mayAsk = true
): Promise<void> {
  if (await isDomainInDenyList(url)) {
    throw new SiteAccessError(
      "denied",
      "The domain of that frame is in the deny list"
    );
  }
  const origins = [getHostPattern(url)];
  if (!(await browser.permissions.contains({ origins }))) {
    if (!mayAsk) {
      throw new SiteAccessError("not-granted", "The user did not grant access");
    }
    await askForAccess(url);
  }
}

/**
 * Opens the options page on the dialog that asks the user for access to the site of a URL
 */
export async function openPermissionDialog(url: string): Promise<void> {
  const optionsUrl = browser.runtime.getURL("options.html");
  await browser.tabs.create({
    url: `${optionsUrl}?requestUrl=${encodeURIComponent(url)}`,
  });
}
