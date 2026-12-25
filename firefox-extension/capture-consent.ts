/**
 * What the user allows on a tab with the toolbar button: screenshots, and debugging (its console
 * and its network requests). The two are separate: a click gives what was asked for on that tab,
 * and a screenshot when nothing was.
 *
 * Screenshots go through browser.tabs.captureVisibleTab(), which Firefox gates on either
 * the <all_urls> host permission or "activeTab". This extension deliberately uses activeTab:
 * the browser grants it only for the tab the user clicked the toolbar button on, and revokes
 * it as soon as that tab navigates or closes. Consent is therefore enforced by the browser,
 * per tab, rather than by a broad host permission.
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
const CONSENT_BADGE_TIMEOUT_MS = 2500;

interface CaptureConsent {
  // URL at the time of the grant. activeTab does not survive navigation, so a change here
  // means the grant is gone even if we never saw the tabs.onUpdated event.
  url?: string;
  grantedAt: number;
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

export function grantCaptureConsent(tabId: number, url?: string): void {
  consentByTabId.set(tabId, { url, grantedAt: Date.now() });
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
 * and nothing is awaited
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
  if (!uses || uses.has("screenshot")) {
    grantCaptureConsent(tabId, url);
  }
  if (uses?.has("debugging") && origin) {
    debuggedOriginByTabId.set(tabId, origin);
  }
  await showButton(tabId);
  await setBadge(tabId, CONSENT_BADGE_TEXT, CONSENT_BADGE_COLOR);
  setTimeout(() => {
    void showButton(tabId);
  }, CONSENT_BADGE_TIMEOUT_MS);
}

/**
 * Drops what a navigation ends: the screenshots always, as Firefox does, the rest when the tab goes
 * to another site
 */
export function followConsentNavigation(tabId: number, url: string): void {
  revokeCaptureConsent(tabId);
  const origin = getWebOrigin(url);
  if (debuggedOriginByTabId.get(tabId) !== origin) {
    revokeDebuggingConsent(tabId);
  }
  if (awaitedByTabId.get(tabId)?.origin !== origin) {
    awaitedByTabId.delete(tabId);
  }
}

export function forgetConsents(tabId: number): void {
  revokeCaptureConsent(tabId);
  revokeDebuggingConsent(tabId);
  awaitedByTabId.delete(tabId);
  capturedByTabId.delete(tabId);
}

/**
 * Shows the state of a tab again: Firefox resets the button of a tab that loads a page
 */
export async function restoreButton(tabId: number): Promise<void> {
  if (awaitedByTabId.has(tabId) || capturedByTabId.has(tabId)) {
    await showButton(tabId);
  }
}

async function showButton(tabId: number): Promise<void> {
  const awaited = awaitedByTabId.get(tabId)?.uses;
  const captured = capturedByTabId.get(tabId);
  const title = awaited
    ? `allow the assistant to ${[
        awaited.has("screenshot") ? "take a screenshot of this tab" : "",
        awaited.has("debugging")
          ? "read the console messages and the network requests of this tab, until it goes to another site"
          : "",
      ]
        .filter(Boolean)
        .join(", and to ")}`
    : captured &&
      `the assistant reads ${captured} of this tab. Click to stop and erase them`;
  if (awaited) {
    await setBadge(tabId, REQUEST_BADGE_TEXT, REQUEST_BADGE_COLOR);
  } else {
    await setBadge(
      tabId,
      captured ? CAPTURE_BADGE_TEXT : "",
      CAPTURE_BADGE_COLOR
    );
  }
  await updateButton(() =>
    browser.browserAction.setTitle({
      title: title ? `Browser Control MCP: ${title}` : null,
      tabId,
    })
  );
}

async function setBadge(
  tabId: number,
  text: string,
  color: string
): Promise<void> {
  await updateButton(async () => {
    await browser.browserAction.setBadgeText({ text, tabId });
    await browser.browserAction.setBadgeBackgroundColor({ color, tabId });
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
