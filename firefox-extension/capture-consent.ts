/**
 * What the user allows on a tab with the toolbar button: screenshots, and debugging (its console
 * and its network requests). The two are separate: a click gives what was asked for on that tab,
 * and a screenshot when nothing was. The button shows it for as long as it holds, and another click
 * withdraws it. On the other tabs, it shows how many are allowed.
 *
 * Screenshots go through browser.tabs.captureVisibleTab(), which Firefox gates on either
 * the <all_urls> host permission or "activeTab". This extension deliberately uses activeTab:
 * the browser grants it only for the tab the user clicked the toolbar button on, and revokes
 * it as soon as that tab loads another page or closes. Consent is therefore enforced by the
 * browser, per tab, rather than by a broad host permission. Only the click that withdraws it is
 * enforced here: Firefox takes it for another grant.
 *
 * There is no API to ask whether an activeTab grant is still held, so this module mirrors its
 * lifetime: consentByTabId is a prediction of what the browser will allow, used to fail fast
 * with an actionable message instead of a raw permission error. The browser stays the
 * enforcer -- if the prediction is wrong, captureVisibleTab() throws.
 *
 * Nothing but this module enforces the consent to debugging. It holds for a tab and an origin, and
 * survives a reload.
 */
import { getWebOrigin } from "./url-policy";

const CONSENT_BADGE_TEXT = "✓";
const REQUEST_BADGE_TEXT = "!";
const CAPTURE_BADGE_TEXT = "●";
const CONSENT_BADGE_COLOR = "#2b8a3e";
const REQUEST_BADGE_COLOR = "#e8590c";
const CAPTURE_BADGE_COLOR = "#c92a2a";
const COUNT_BADGE_COLOR = "#5c5f66";

interface CaptureConsent {
  // URL of the document that it covers. activeTab does not survive a load, so another one means
  // that the grant is gone even if we never saw the tabs.onUpdated event.
  url?: string;
  // Whether the tab started to load something since, which gave no page yet
  hasStartedLoad: boolean;
}

export type ConsentUse = "screenshot" | "debugging";

interface AwaitedConsent {
  // Undefined for a page that is not a web page
  origin?: string;
  uses: Set<ConsentUse>;
}

const consentByTabId = new Map<number, CaptureConsent>();
const debuggedOriginByTabId = new Map<number, string>();
const awaitedByTabId = new Map<number, AwaitedConsent>();
// What the captures under way read, as the title of the button says it
const capturedByTabId = new Map<number, string>();
const markedTabIds = new Set<number>();
let shownCount = 0;

export function grantCaptureConsent(tabId: number, url?: string): void {
  consentByTabId.set(tabId, { url, hasStartedLoad: false });
}

export function revokeCaptureConsent(tabId: number): void {
  consentByTabId.delete(tabId);
}

export function hasCaptureConsent(tabId: number, currentUrl?: string): boolean {
  const consent = consentByTabId.get(tabId);
  if (!consent) {
    return false;
  }
  if (currentUrl && consent.url && currentUrl !== consent.url) {
    consentByTabId.delete(tabId);
    return false;
  }
  return true;
}

export function hasDebuggingConsent(tabId: number, origin: string): boolean {
  return debuggedOriginByTabId.get(tabId) === origin;
}

export function revokeDebuggingConsent(tabId: number): void {
  debuggedOriginByTabId.delete(tabId);
}

/**
 * Marks the toolbar button on a specific tab so the user can see which tab is waiting
 * for authorization, and what the click will allow.
 */
export async function markTabAsAwaitingConsent(
  { id: tabId, url }: browser.tabs.Tab,
  use: ConsentUse
): Promise<void> {
  if (tabId === undefined) {
    return;
  }
  const origin = getWebOrigin(url);
  const awaited = awaitedByTabId.get(tabId);
  const uses = awaited?.origin === origin ? awaited?.uses : undefined;
  awaitedByTabId.set(tabId, { origin, uses: new Set(uses).add(use) });
  await showButton(tabId);
}

/**
 * Shows on the button of a tab that captures are under way there
 * @param what What they read, or undefined when there are none
 */
export async function markTabAsCaptured(
  tabId: number,
  what: string | undefined
): Promise<void> {
  if (what === undefined) {
    capturedByTabId.delete(tabId);
  } else {
    capturedByTabId.set(tabId, what);
  }
  await showButton(tabId);
}

/**
 * Follows a click on the toolbar button
 * @param stopCaptures Ends the captures of the tab: what the click does when some are under way
 * and nothing is awaited. Without any, it withdraws what an earlier click allowed.
 */
export async function handleButtonClick(
  { id: tabId, url }: browser.tabs.Tab,
  stopCaptures: (tabId: number) => Promise<void>
): Promise<void> {
  if (tabId === undefined) {
    return;
  }
  const origin = getWebOrigin(url);
  const awaited = awaitedByTabId.get(tabId);
  const uses = awaited?.origin === origin ? awaited?.uses : undefined;
  awaitedByTabId.delete(tabId);
  if (!uses && capturedByTabId.has(tabId)) {
    await stopCaptures(tabId);
    return;
  }
  if (
    !uses &&
    (hasCaptureConsent(tabId, url) || debuggedOriginByTabId.has(tabId))
  ) {
    revokeCaptureConsent(tabId);
    revokeDebuggingConsent(tabId);
    await showButton(tabId);
    return;
  }
  if (!uses || uses.has("screenshot")) {
    grantCaptureConsent(tabId, url);
  }
  if (uses?.has("debugging") && origin) {
    debuggedOriginByTabId.set(tabId, origin);
  }
  await showButton(tabId);
}

/**
 * Drops what a navigation ends: the screenshots with the document, as Firefox does, the rest when
 * the tab goes to another site
 */
export function followConsentNavigation(
  tabId: number,
  { url, status }: { url?: string; status?: string }
): void {
  const consent = consentByTabId.get(tabId);
  if (url === undefined) {
    if (consent && status === "loading") {
      consent.hasStartedLoad = true;
    }
    return;
  }
  // The URL of another page comes with "loading". That of a move within the document
  // (history.pushState(), a fragment) comes with "complete", as does that of an error page, but
  // the latter after a "loading" and a "complete" without one. A download gives these two alone:
  // the next move then ends the consent too, for want of a difference.
  if (consent && status === "complete" && !consent.hasStartedLoad) {
    consent.url = url;
  } else {
    revokeCaptureConsent(tabId);
  }
  const origin = getWebOrigin(url);
  if (debuggedOriginByTabId.get(tabId) !== origin) {
    revokeDebuggingConsent(tabId);
  }
  if (awaitedByTabId.get(tabId)?.origin !== origin) {
    awaitedByTabId.delete(tabId);
  }
}

export async function forgetConsents(tabId: number): Promise<void> {
  revokeCaptureConsent(tabId);
  revokeDebuggingConsent(tabId);
  awaitedByTabId.delete(tabId);
  capturedByTabId.delete(tabId);
  markedTabIds.delete(tabId);
  await showCount();
}

/**
 * Shows the state of a tab again after a navigation: it may have ended a consent, and Firefox
 * resets the button of a tab that loads a page
 */
export async function restoreButton(tabId: number): Promise<void> {
  if (markedTabIds.has(tabId)) {
    await showButton(tabId);
  }
}

const SCREENSHOT_SCOPE = "take screenshots of this tab, until it loads a page";
const DEBUGGING_SCOPE =
  "read the console messages and the network requests of this tab, until it goes to another site";

const describeUses = (screenshot: boolean, debugging: boolean): string =>
  [screenshot && SCREENSHOT_SCOPE, debugging && DEBUGGING_SCOPE]
    .filter(Boolean)
    .join(", and to ");

interface ButtonState {
  badge: string;
  color: string;
  title: string;
}

function getButton(tabId: number): ButtonState | undefined {
  const awaited = awaitedByTabId.get(tabId)?.uses;
  if (awaited) {
    const uses = describeUses(
      awaited.has("screenshot"),
      awaited.has("debugging")
    );
    return {
      badge: REQUEST_BADGE_TEXT,
      color: REQUEST_BADGE_COLOR,
      title: `allow the assistant to ${uses}`,
    };
  }
  const captured = capturedByTabId.get(tabId);
  if (captured) {
    return {
      badge: CAPTURE_BADGE_TEXT,
      color: CAPTURE_BADGE_COLOR,
      title: `the assistant reads ${captured} of this tab. Click to stop and erase them`,
    };
  }
  const uses = describeUses(
    consentByTabId.has(tabId),
    debuggedOriginByTabId.has(tabId)
  );
  if (uses) {
    return {
      badge: CONSENT_BADGE_TEXT,
      color: CONSENT_BADGE_COLOR,
      title: `you allow the assistant to ${uses}. Click to withdraw this`,
    };
  }
}

async function showButton(tabId: number): Promise<void> {
  const state = getButton(tabId);
  if (state) {
    markedTabIds.add(tabId);
  } else {
    markedTabIds.delete(tabId);
  }
  await setButton(state, tabId);
  await showCount();
}

/**
 * Tells on the tabs without a state of their own how many others are allowed: with an empty button
 * there, what the user allowed looks withdrawn as soon as they switch tabs
 */
async function showCount(): Promise<void> {
  const { size: count } = new Set([
    ...consentByTabId.keys(),
    ...debuggedOriginByTabId.keys(),
  ]);
  if (count === shownCount) {
    return;
  }
  shownCount = count;
  await setButton(
    count > 0
      ? {
          badge: String(count),
          color: COUNT_BADGE_COLOR,
          title:
            `allow a screenshot of this tab. You already allow the assistant on ` +
            (count === 1 ? "another tab" : `${count} other tabs`),
        }
      : undefined
  );
}

/**
 * @param state Undefined to go back to the default: the count for a tab, the manifest without one.
 * An empty text would hide the count.
 * @param tabId Every tab without a state of its own when left out
 */
async function setButton(state?: ButtonState, tabId?: number): Promise<void> {
  await updateButton(async () => {
    await browser.browserAction.setBadgeText({
      text: state?.badge ?? null,
      tabId,
    });
    await browser.browserAction.setBadgeBackgroundColor({
      color: state?.color ?? null,
      tabId,
    });
    await browser.browserAction.setTitle({
      title: state ? `Browser Control MCP: ${state.title}` : null,
      tabId,
    });
  });
}

async function updateButton(update: () => Promise<void>): Promise<void> {
  try {
    await update();
  } catch (error) {
    // The tab may have closed in the meantime - the button is cosmetic, so don't fail
    // the capture over it.
    console.error("Failed to update the toolbar button:", error);
  }
}
