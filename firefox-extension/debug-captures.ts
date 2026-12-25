/**
 * The captures of the console and of the requests of tabs: who may have them, and when they end.
 *
 * What a capture holds only exists in its object, in memory. Every way for it to end goes through
 * endCapture(), which drops that object.
 */
import type {
  CaptureStateExtensionMessage,
  ConsoleEntriesExtensionMessage,
  PageState,
  ReadRequestBodyServerMessage,
  ReadTabConsoleServerMessage,
  ReadTabRequestsServerMessage,
  RequestBodyExtensionMessage,
  RequestDetailsExtensionMessage,
  TabRequestsExtensionMessage,
} from "@browser-control-mcp/common";
import {
  forgetConsents,
  hasDebuggingConsent,
  markTabAsAwaitingConsent,
  markTabAsCaptured,
  revokeDebuggingConsent,
} from "./capture-consent";
import { ConsoleCapture } from "./console-capture";
import type { ConsoleAgentMessage } from "./console-messages";
import {
  getDomainDenyList,
  isDeniedBy,
  isToolEnabled,
  toolStorageKey,
} from "./extension-config";
import { HiddenMarks } from "./hidden-marks";
import { navigateTab } from "./navigation";
import { isOwnTab } from "./own-tabs";
import { checkTabAccess, openPermissionDialog } from "./page-access";
import { maskUrl } from "./redaction";
import { RequestCapture } from "./request-capture";
import {
  getHostPattern,
  getSite,
  getWebOrigin,
  isLoopbackHost,
} from "./url-policy";

const IDLE_TIMEOUT_MS = 30 * 60 * 1000;
// A page that is busy, or waits for a dialog, answers nothing
const PAGE_ANSWER_TIMEOUT_MS = 1000;
const MAX_OTHER_HOSTS = 50;

type CaptureKind = CaptureStateExtensionMessage["capture"];
type Capture = ConsoleCapture | RequestCapture;
type StartRequest = ReadTabConsoleServerMessage | ReadTabRequestsServerMessage;

const TOOL_IDS: Record<CaptureKind, string> = {
  console: "read-tab-console",
  requests: "read-tab-requests",
};
const BODY_TOOL_ID = "read-request-body";
const CONTENTS: Record<CaptureKind, string> = {
  console: "the console messages",
  requests: "the network requests",
};

const captures = {
  console: new Map<number, ConsoleCapture>(),
  requests: new Map<number, RequestCapture>(),
};
const KINDS = Object.keys(captures) as CaptureKind[];
const idleTimers = new Map<Capture, number>();
// Why the last capture of a tab ended, by itself or by the user
const endReasons = new Map<string, string>();

const reasonKey = (kind: CaptureKind, tabId: number) => `${kind}:${tabId}`;

type Answer<T> = Omit<T, "correlationId">;

export async function readTabConsole(
  message: ReadTabConsoleServerMessage
): Promise<
  Answer<CaptureStateExtensionMessage> | Answer<ConsoleEntriesExtensionMessage>
> {
  const { tabId, action } = message;
  if (action !== "read") {
    return changeCapture("console", message);
  }
  const { capture, url } = await useCapture("console", tabId);
  await waitForPage(capture.flush());
  checkUnderWay("console", capture);
  return {
    resource: "console-entries",
    tabId,
    url,
    ...capture.read(message),
  };
}

export async function readTabRequests(
  message: ReadTabRequestsServerMessage
): Promise<
  | Answer<CaptureStateExtensionMessage>
  | Answer<TabRequestsExtensionMessage>
  | Answer<RequestDetailsExtensionMessage>
> {
  const { tabId, action, requestId, host } = message;
  if (action !== "read") {
    const state = await changeCapture("requests", message);
    if (action === "start" && host !== undefined) {
      await askForHost(tabId, getCapture("requests", tabId).origin, host);
    }
    return state;
  }
  const { capture, url } = await useCapture("requests", tabId);
  if (requestId !== undefined) {
    return {
      resource: "request-details",
      tabId,
      ...capture.readDetails(requestId),
    };
  }
  const otherHosts = await getOtherHosts(tabId, capture.origin);
  checkUnderWay("requests", capture);
  return {
    resource: "tab-requests",
    tabId,
    url,
    otherHosts,
    ...capture.read(message),
  };
}

export async function readCapturedBody(
  message: ReadRequestBodyServerMessage
): Promise<Answer<RequestBodyExtensionMessage>> {
  const { tabId } = message;
  const { capture } = await useCapture("requests", tabId);
  if (!isLoopbackHost(new URL(capture.origin).hostname)) {
    throw new Error(
      `Bodies are only read in the pages of this computer (localhost, *.localhost, 127.0.0.1 and [::1]), which tab ${tabId} does not show`
    );
  }
  await checkPermission("webRequestBlocking", "Read Request Body");
  checkUnderWay("requests", capture);
  return {
    resource: "request-body",
    tabId,
    ...capture.readBody(message),
  };
}

async function changeCapture(
  kind: CaptureKind,
  message: StartRequest
): Promise<Answer<CaptureStateExtensionMessage>> {
  const { tabId, action, reload = false } = message;
  const isUnderWay = captures[kind].has(tabId);
  const answer = {
    resource: "capture-state",
    tabId,
    capture: kind,
    needsUserReload: false,
  } as const;
  if (action === "stop") {
    // It is erased at once: only the page may take long to put its console back
    await waitForPage(endCapture(kind, tabId));
    return { ...answer, state: isUnderWay ? "stopped" : "not-started" };
  }

  await startCapture(kind, tabId);
  let page: PageState | undefined;
  if (reload && isOwnTab(tabId)) {
    page = await navigateTab({ cmd: "navigate-tab", tabId, action: "reload" });
  }
  const { mark } = getCapture(kind, tabId).marks;
  return {
    ...answer,
    state: isUnderWay ? "already-started" : "started",
    page: page && { ...page, url: page.url && maskUrl(page.url, mark) },
    needsUserReload: reload && !page,
  };
}

async function startCapture(kind: CaptureKind, tabId: number): Promise<void> {
  await checkCapturePermission(kind);
  const origin = await checkDebuggingAccess(tabId);
  const known = captures[kind].get(tabId);
  if (known?.origin === origin) {
    postponeEnd(kind, known);
    return;
  }
  await endCapture(kind, tabId);
  const denyList = await getDomainDenyList();

  const marks =
    KINDS.map((other) => captures[other].get(tabId)).find(Boolean)?.marks ??
    new HiddenMarks();
  let capture: Capture;
  if (kind === "console") {
    capture = new ConsoleCapture(tabId, origin, denyList, marks);
    captures.console.set(tabId, capture);
  } else {
    capture = new RequestCapture(tabId, origin, denyList, marks);
    captures.requests.set(tabId, capture);
  }
  endReasons.delete(reasonKey(kind, tabId));
  postponeEnd(kind, capture);
  try {
    await capture.start();
    await updateBodies(tabId);
    // The events that end a capture only find it from here on
    await checkCapturePermission(kind);
    if ((await checkDebuggingAccess(tabId)) !== origin) {
      throw new Error(`Tab ${tabId} went to another site: try again`);
    }
  } catch (error) {
    if (captures[kind].get(tabId) === capture) {
      await endCapture(kind, tabId);
    }
    throw error;
  }
  getCapture(kind, tabId);
  await showCaptures(tabId);
}

/**
 * Gets the capture of a tab, once everything that allowed it is checked again
 */
async function useCapture<K extends CaptureKind>(
  kind: K,
  tabId: number
): Promise<{
  capture: NonNullable<ReturnType<(typeof captures)[K]["get"]>>;
  url: string;
}> {
  getCapture(kind, tabId);
  await checkCapturePermission(kind);
  const origin = await checkDebuggingAccess(tabId);
  const { url = "" } = await browser.tabs.get(tabId);
  const capture = getCapture(kind, tabId);
  if (capture.origin !== origin || getWebOrigin(url) !== origin) {
    await endCapture(kind, tabId, "the tab went to another site");
    getCapture(kind, tabId);
  }
  postponeEnd(kind, capture);
  return { capture: capture as never, url: maskUrl(url, capture.marks.mark) };
}

function getCapture(kind: CaptureKind, tabId: number): Capture {
  const capture = captures[kind].get(tabId);
  if (!capture) {
    const reason = endReasons.get(reasonKey(kind, tabId));
    throw new Error(
      `No capture of ${CONTENTS[kind]} is under way in tab ${tabId}` +
        (reason
          ? `: the last one ended, and all that it held was erased, because ${reason}. `
          : ". ") +
        `Start one with the action "start" of ${TOOL_IDS[kind]}.`
    );
  }
  return capture;
}

// It may end during a wait: what it held must not be given any more
function checkUnderWay(kind: CaptureKind, capture: Capture): void {
  if (getCapture(kind, capture.tabId) !== capture) {
    throw new Error(
      "The capture was replaced by a new one meanwhile: read again"
    );
  }
}

/**
 * Checks that the page of a tab may be debugged: its content may be read, and either the server
 * opened the tab or the user allowed it with the toolbar button
 * @returns A Promise that resolves with the origin that was checked
 */
async function checkDebuggingAccess(tabId: number): Promise<string> {
  const { origin } = new URL(await checkTabAccess(tabId));
  if (!isOwnTab(tabId) && !hasDebuggingConsent(tabId, origin)) {
    await markTabAsAwaitingConsent(await browser.tabs.get(tabId), "debugging");
    throw new Error(
      `The user has not authorized the reading of the console and of the network requests of tab ${tabId}, which the MCP server did not open. ` +
        `The extension's toolbar button is now marked with a "!" badge on that tab. ` +
        `Ask the user to click the Browser Control MCP button in the Firefox toolbar while that tab is open, then try again. ` +
        `The authorization covers that tab only, until it goes to another site or closes, or until the captures stop.`
    );
  }
  return origin;
}

async function checkCapturePermission(kind: CaptureKind): Promise<void> {
  if (kind === "requests") {
    await checkPermission("webRequest", "Read Tab Requests");
  }
}

async function checkPermission(
  permission: "webRequest" | "webRequestBlocking",
  toolName: string
): Promise<void> {
  if (!(await browser.permissions.contains({ permissions: [permission] }))) {
    throw new Error(
      `The extension no longer has Firefox's permission to observe network requests. Ask the user to turn "${toolName}" off and on again under "Tool Permissions", on the options page of the extension.`
    );
  }
}

function postponeEnd(kind: CaptureKind, capture: Capture): void {
  window.clearTimeout(idleTimers.get(capture));
  idleTimers.set(
    capture,
    window.setTimeout(
      () =>
        void endCapture(kind, capture.tabId, "nobody read it for 30 minutes"),
      IDLE_TIMEOUT_MS
    )
  );
}

/**
 * Ends a capture and erases what it held. The consent of the user goes with the last one.
 * @param reason Told by the next reading. Not needed when the assistant asked for the end
 */
async function endCapture(
  kind: CaptureKind,
  tabId: number,
  reason?: string
): Promise<void> {
  const capture = captures[kind].get(tabId);
  if (!capture) {
    return;
  }
  captures[kind].delete(tabId);
  window.clearTimeout(idleTimers.get(capture));
  idleTimers.delete(capture);
  if (reason) {
    endReasons.set(reasonKey(kind, tabId), reason);
  }
  if (KINDS.every((other) => !captures[other].has(tabId))) {
    revokeDebuggingConsent(tabId);
  }
  await Promise.all([capture.stop(), showCaptures(tabId)]);
}

async function endCaptures(
  reason: string,
  isConcerned: (capture: Capture, kind: CaptureKind) => boolean
): Promise<void> {
  await Promise.all(
    KINDS.flatMap((kind) =>
      [...captures[kind].values()]
        .filter((capture) => isConcerned(capture, kind))
        .map(({ tabId }) => endCapture(kind, tabId, reason))
    )
  );
}

export async function endAllCaptures(reason: string): Promise<void> {
  await endCaptures(reason, () => true);
}

export async function endCapturesOfTab(
  tabId: number,
  reason: string
): Promise<void> {
  await endCaptures(reason, (capture) => capture.tabId === tabId);
}

function showCaptures(tabId: number): Promise<void> {
  const contents = KINDS.filter((kind) => captures[kind].has(tabId)).map(
    (kind) => CONTENTS[kind]
  );
  return markTabAsCaptured(tabId, contents.join(" and ") || undefined);
}

async function updateBodies(tabId?: number): Promise<void> {
  const isWanted =
    (await isToolEnabled(BODY_TOOL_ID)) &&
    (await browser.permissions.contains({
      permissions: ["webRequestBlocking"],
    }));
  for (const capture of captures.requests.values()) {
    if (tabId === undefined || capture.tabId === tabId) {
      capture.keepBodies(isWanted);
    }
  }
}

/**
 * Ends the captures as soon as something that they need goes away
 */
export function followCaptures(): void {
  browser.runtime.onMessage.addListener(handleAgentMessage);

  browser.tabs.onRemoved.addListener((tabId) => {
    void endCapturesOfTab(tabId, "the tab was closed").then(() =>
      forgetConsents(tabId)
    );
  });

  browser.tabs.onUpdated.addListener(
    (tabId, { url }) => {
      if (url !== undefined) {
        void endCaptures(
          "the tab went to another site",
          (capture) =>
            capture.tabId === tabId && capture.origin !== getWebOrigin(url)
        );
      }
    },
    { properties: ["url"] }
  );

  browser.storage.onChanged.addListener((changes) => {
    for (const kind of KINDS) {
      if (changes[toolStorageKey(TOOL_IDS[kind])]?.newValue === false) {
        void endCaptures(
          "the user turned the tool off",
          (_capture, other) => other === kind
        );
      }
    }
    if (changes[toolStorageKey(BODY_TOOL_ID)]) {
      void updateBodies();
    }
    if (changes.domainDenyList) {
      const denyList: string[] = changes.domainDenyList.newValue ?? [];
      void endCaptures(
        "the user added its site to the domain deny list",
        ({ origin }) => isDeniedBy(denyList, origin)
      );
      KINDS.forEach((kind) =>
        captures[kind].forEach((capture) => capture.setDenyList(denyList))
      );
    }
  });

  browser.permissions.onRemoved.addListener(async () => {
    const { origins = [], permissions = [] } =
      await browser.permissions.getAll();
    const lost = await Promise.all(
      [...captures.console.values(), ...captures.requests.values()].map(
        async (capture) => ({
          capture,
          isLost: !(await browser.permissions.contains({
            origins: [getHostPattern(capture.origin)],
          })),
        })
      )
    );
    await endCaptures("the user withdrew the access to its site", (capture) =>
      lost.some((it) => it.isLost && it.capture === capture)
    );
    await Promise.all([...captures.requests.values()].map(forgetLostSites));
    if (!permissions.includes("webRequest")) {
      await endCaptures(
        "the permission to observe network requests was withdrawn",
        (_capture, kind) => kind === "requests"
      );
    }
    await updateBodies();
  });
}

// A page also makes requests to the other sites that the user granted
async function forgetLostSites(capture: RequestCapture): Promise<void> {
  const sites = capture.getSites();
  const areGranted = await Promise.all(
    sites.map((site) => browser.permissions.contains({ origins: [site] }))
  );
  const lostSites = sites.filter((_, index) => !areGranted[index]);
  if (lostSites.length > 0) {
    capture.forgetSites(lostSites);
  }
}

/**
 * Answers the console agent. Nothing but the agent in the main page of a tab under capture is
 * listened to.
 */
export function handleAgentMessage(
  message: ConsoleAgentMessage,
  sender: browser.runtime.MessageSender
): Promise<string | boolean | null> | undefined {
  if (
    sender.id !== browser.runtime.id ||
    !["console-hello", "console-entries"].includes(message?.type)
  ) {
    return undefined;
  }
  const capture =
    sender.tab?.id !== undefined && sender.frameId === 0
      ? captures.console.get(sender.tab.id)
      : undefined;
  const isExpected =
    capture !== undefined && getWebOrigin(sender.url) === capture.origin;
  if (message.type === "console-hello") {
    return Promise.resolve(isExpected ? capture.id : null);
  }
  if (
    !isExpected ||
    message.captureId !== capture.id ||
    !Array.isArray(message.entries)
  ) {
    return Promise.resolve(false);
  }
  capture.receive(message.entries, message.droppedCount);
  return Promise.resolve(true);
}

const waitForPage = <T>(answer: Promise<T>): Promise<T | undefined> =>
  Promise.race([
    answer,
    new Promise<undefined>((resolve) =>
      setTimeout(() => resolve(undefined), PAGE_ANSWER_TIMEOUT_MS)
    ),
  ]);

/**
 * Lists the sites that a page contacted, as its own Resource Timing entries tell, which Firefox
 * does not show the requests of: the user did not grant access to them
 */
async function getOtherHosts(tabId: number, origin: string): Promise<string[]> {
  const list = browser.tabs
    .executeScript(tabId, {
      // The tab may show another site by now
      code: `location.origin === ${JSON.stringify(origin)} ? [...new Set(performance.getEntriesByType("resource").map(({ name }) => {
        try { const { protocol, host } = new URL(name); return protocol + "//" + host; } catch { return ""; }
      }))].slice(0, 200) : []`,
      runAt: "document_start",
    })
    .then(([sites]) => sites as string[] | undefined)
    .catch(() => undefined);
  const contacted = (await waitForPage(list)) ?? [];

  const denyList = await getDomainDenyList();
  const sites = new Set<string>();
  for (const url of contacted) {
    if (!getWebOrigin(url) || isDeniedBy(denyList, url)) {
      continue;
    }
    const isGranted = await browser.permissions.contains({
      origins: [getHostPattern(url)],
    });
    if (!isGranted) {
      sites.add(getSite(url));
    }
  }
  return [...sites].slice(0, MAX_OTHER_HOSTS);
}

async function askForHost(
  tabId: number,
  origin: string,
  host: string
): Promise<void> {
  const site = (await getOtherHosts(tabId, origin)).find(
    (other) => other === host || new URL(other).hostname === host
  );
  if (!site) {
    throw new Error(
      `The capture is under way, but the page of tab ${tabId} did not contact ${JSON.stringify(host.slice(0, 200))}, or access to it is already granted or denied by the user. Use one of the other hosts that the requests are listed with.`
    );
  }
  await openPermissionDialog(site);
  throw new Error(
    `The capture is under way. A dialog is now being opened to ask the user for access to "${site}", whose requests are not seen until it is granted. If the user grants it, read the requests again after the page made new ones.`
  );
}
