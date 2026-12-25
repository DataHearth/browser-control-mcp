import type {
  CapturedHeader,
  CapturedRequest,
  ReadRequestBodyServerMessage,
  ReadTabRequestsServerMessage,
  RequestBodyExtensionMessage,
  RequestDetailsExtensionMessage,
  TabRequestsExtensionMessage,
} from "@browser-control-mcp/common";
import { EntryLog } from "./capture-log";
import { isDeniedBy } from "./extension-config";
import type { HiddenMarks } from "./hidden-marks";
import {
  cutText,
  DENIED_URL,
  maskHeader,
  maskText,
  maskUrl,
} from "./redaction";
import {
  type Body,
  BodyStore,
  isTextType,
  readRequestBody,
} from "./request-bodies";
import { getHostPattern, getWebOrigin, isLoopbackHost } from "./url-policy";

const MAX_REQUESTS = 500;
const MAX_URL_LENGTH = 2000;
const MAX_HEADERS = 100;
const MAX_BODY_ANSWER_LENGTH = 50_000;
const ALL_URLS = ["*://*/*"];
const LOOPBACK_URLS = ["localhost", "*.localhost", "127.0.0.1", "[::1]"].map(
  (host) => `*://${host}/*`
);
const BODYLESS_STATUSES = [101, 204, 205, 304];

interface RequestEntry extends Omit<CapturedRequest, "number"> {
  requestHeaders: CapturedHeader[];
  responseHeaders: CapturedHeader[];
  timing: RequestDetailsExtensionMessage["timing"];
  requestBody?: Body;
  responseBody?: Body;
}

type Listener = { remove: () => void };

function listen<D, F, O>(
  event: {
    addListener(listener: (details: D) => void, filter: F, options?: O): void;
    removeListener(listener: (details: D) => void): void;
  },
  listener: (details: D) => void,
  filter: F,
  options?: O
): Listener {
  if (options === undefined) {
    event.addListener(listener, filter);
  } else {
    event.addListener(listener, filter, options);
  }
  // Firefox takes the methods away with the permission, and the listeners with them
  return { remove: () => event.removeListener?.(listener) };
}

const headerOf = (
  headers: browser.webRequest.HttpHeaders | undefined,
  name: string
): string | undefined =>
  headers?.find((header) => header.name.toLowerCase() === name)?.value;

/**
 * Keeps the requests of a tab, as Firefox reports them: they are never changed nor blocked
 */
export class RequestCapture {
  private readonly log = new EntryLog<RequestEntry>(MAX_REQUESTS);
  // By the ID that Firefox gives, which the steps of a redirect share
  private readonly pending = new Map<string, RequestEntry>();
  private readonly stepCounts = new Map<string, number>();
  private readonly bodies: BodyStore;
  private listeners: Listener[] = [];
  private bodyListeners: Listener[] = [];
  private deniedCount = 0;

  constructor(
    readonly tabId: number,
    readonly origin: string,
    private denyList: string[],
    readonly marks: HiddenMarks
  ) {
    this.bodies = new BodyStore(marks.mark);
  }

  start(): void {
    const {
      onBeforeRequest,
      onSendHeaders,
      onHeadersReceived,
      onBeforeRedirect,
      onCompleted,
      onErrorOccurred,
    } = browser.webRequest;
    const filter = { urls: ALL_URLS, tabId: this.tabId };
    this.listeners = [
      listen(onBeforeRequest, this.onStart, filter),
      listen(onSendHeaders, this.onSent, filter, ["requestHeaders"]),
      listen(onHeadersReceived, this.onAnswer, filter, ["responseHeaders"]),
      listen(onBeforeRedirect, this.onRedirect, filter),
      listen(onCompleted, this.onEnd, filter),
      listen(onErrorOccurred, this.onFailure, filter),
    ];
  }

  stop(): void {
    this.keepBodies(false);
    this.listeners.forEach(({ remove }) => remove());
    this.listeners = [];
  }

  /**
   * Starts or stops to keep bodies, which erases those kept so far. Only for requests to this
   * computer made by a page of this computer.
   */
  keepBodies(isWanted: boolean): void {
    const isOn = this.bodyListeners.length > 0;
    if (isWanted && !isOn && isLoopbackHost(new URL(this.origin).hostname)) {
      const { onBeforeRequest, onHeadersReceived } = browser.webRequest;
      const filter = { urls: LOOPBACK_URLS, tabId: this.tabId };
      // After those of start(), which create the entries
      this.bodyListeners = [
        listen(onBeforeRequest, this.onRequestBody, filter, ["requestBody"]),
        // Firefox only lets a "blocking" listener copy a response. It never blocks anything
        listen(onHeadersReceived, this.onResponseBody, filter, [
          "blocking",
          "responseHeaders",
        ]),
      ];
    } else if (!isWanted && isOn) {
      this.bodyListeners.forEach(({ remove }) => remove());
      this.bodyListeners = [];
      this.bodies.clear();
    }
  }

  setDenyList(denyList: string[]): void {
    this.denyList = denyList;
    const isDenied = (url = "") =>
      this.isDenied(url.startsWith("//") ? `https:${url}` : url);
    this.forget(
      ({ url, redirectUrl, initiator, requestHeaders, responseHeaders }) =>
        [url, redirectUrl, initiator].some(isDenied) ||
        [...requestHeaders, ...responseHeaders].some(({ value }) =>
          isDenied(value)
        )
    );
  }

  /**
   * Gets the match patterns of the sites that the requests went to
   */
  getSites(): string[] {
    const urls = [...this.log.list(), ...this.pending.values()]
      .map(({ url }) => url)
      .filter(getWebOrigin);
    return [...new Set(urls.map(getHostPattern))];
  }

  forgetSites(sites: string[]): void {
    this.forget(
      ({ url }) =>
        getWebOrigin(url) !== undefined && sites.includes(getHostPattern(url))
    );
  }

  private forget(isConcerned: (entry: RequestEntry) => boolean): void {
    this.log.remove(isConcerned);
    for (const [requestId, entry] of this.pending) {
      if (isConcerned(entry)) {
        this.pending.delete(requestId);
      }
    }
    this.bodies.clear();
  }

  private isDenied(url: string): boolean {
    return URL.canParse(url) && isDeniedBy(this.denyList, url);
  }

  private readonly showUrl = (url: string): string =>
    this.isDenied(url)
      ? DENIED_URL
      : cutText(maskUrl(url, this.marks.mark), MAX_URL_LENGTH).text;

  private readonly onStart = (
    details: browser.webRequest._OnBeforeRequestDetails
  ): void => {
    const { requestId, url, type, documentUrl, originUrl } = details;
    if (this.isDenied(url)) {
      this.deniedCount++;
      return;
    }
    const step = this.stepCounts.get(requestId) ?? 0;
    this.stepCounts.set(requestId, step + 1);
    const initiator = documentUrl ?? originUrl;
    // That of a document is its own frame, not the one that asked for it
    const frameId =
      type === "sub_frame" ? details.parentFrameId : details.frameId;
    this.pending.set(requestId, {
      id: step === 0 ? requestId : `${requestId}-${step}`,
      time: details.timeStamp,
      method: details.method.slice(0, 20),
      url: this.showUrl(url),
      type,
      state: "pending",
      isFromCache: false,
      initiator: getWebOrigin(initiator) && this.showUrl(initiator!),
      isFromFrame: frameId > 0,
      requestHeaders: [],
      responseHeaders: [],
      timing: {},
    });
    if (this.pending.size > MAX_REQUESTS) {
      const [oldest] = this.pending.keys();
      this.pending.delete(oldest);
      this.stepCounts.delete(oldest);
      this.log.skip(1);
    }
  };

  private readonly onSent = ({
    requestId,
    requestHeaders,
    timeStamp,
  }: browser.webRequest._OnSendHeadersDetails): void => {
    const entry = this.pending.get(requestId);
    if (!entry) {
      return;
    }
    entry.requestHeaders = this.maskHeaders(requestHeaders);
    entry.timing.sentMs = timeStamp - entry.time;
    if (entry.requestBody) {
      const contentType = headerOf(requestHeaders, "content-type");
      entry.requestBody.contentType = contentType;
      if (
        contentType &&
        !isTextType(contentType) &&
        !/^multipart\/form-data/i.test(contentType)
      ) {
        entry.requestBody = undefined;
      }
    }
  };

  private readonly onAnswer = ({
    requestId,
    responseHeaders,
    statusCode,
    timeStamp,
  }: browser.webRequest._OnHeadersReceivedDetails): void => {
    const entry = this.pending.get(requestId);
    if (entry) {
      entry.responseHeaders = this.maskHeaders(responseHeaders);
      entry.status = statusCode;
      // Firefox 162 always tells 0 as "responseSize"
      const size = headerOf(responseHeaders, "content-length");
      entry.size = size && /^\d{1,15}$/.test(size) ? Number(size) : undefined;
      entry.timing.answeredMs = timeStamp - entry.time;
    }
  };

  private readonly onRedirect = ({
    requestId,
    redirectUrl,
    ...details
  }: browser.webRequest._OnBeforeRedirectDetails): void => {
    this.finish(requestId, details, {
      state: "redirected",
      status: details.statusCode,
      redirectUrl: this.showUrl(redirectUrl),
    });
  };

  private readonly onEnd = ({
    requestId,
    ...details
  }: browser.webRequest._OnCompletedDetails): void => {
    this.finish(requestId, details, {
      state: "done",
      status: details.statusCode,
      isFromCache: details.fromCache,
    });
    this.stepCounts.delete(requestId);
  };

  private readonly onFailure = ({
    requestId,
    ...details
  }: browser.webRequest._OnErrorOccurredDetails): void => {
    this.finish(requestId, details, {
      state: "failed",
      error: details.error.slice(0, 200),
    });
    this.stepCounts.delete(requestId);
  };

  private finish(
    requestId: string,
    { timeStamp }: { timeStamp: number },
    end: Partial<RequestEntry>
  ): void {
    const entry = this.pending.get(requestId);
    if (!entry) {
      return;
    }
    this.pending.delete(requestId);
    // The same object goes to the log: the end of its body may come later
    Object.assign(entry, end, { durationMs: timeStamp - entry.time });
    entry.timing.endedMs = entry.durationMs;
    this.log.add(entry, MAX_REQUESTS - this.pending.size);
  }

  private maskHeaders(
    headers: browser.webRequest.HttpHeaders | undefined
  ): CapturedHeader[] {
    return (headers ?? [])
      .slice(0, MAX_HEADERS)
      .map((header) => maskHeader(header, this.showUrl, this.marks.mark));
  }

  private readonly onRequestBody = ({
    requestId,
    requestBody,
  }: browser.webRequest._OnBeforeRequestDetails): void => {
    const entry = this.pending.get(requestId);
    const body = entry && readRequestBody(requestBody, this.marks.mark);
    if (body) {
      this.bodies.add(entry, "requestBody", body);
    }
  };

  private readonly onResponseBody = ({
    requestId,
    method,
    statusCode,
    responseHeaders,
  }: browser.webRequest._OnHeadersReceivedDetails): void => {
    const entry = this.pending.get(requestId);
    const contentType = headerOf(responseHeaders, "content-type");
    if (
      entry &&
      contentType &&
      isTextType(contentType) &&
      method !== "HEAD" &&
      !BODYLESS_STATUSES.includes(statusCode)
    ) {
      this.bodies.collect(entry, requestId, contentType);
    }
  };

  read({
    failedOnly,
    urlContains,
    after,
    limit = 100,
  }: ReadTabRequestsServerMessage): Omit<
    TabRequestsExtensionMessage,
    "resource" | "correlationId" | "tabId" | "url" | "otherHosts"
  > {
    const query = urlContains?.toLowerCase();
    const matches = ({ url, state, status = 0 }: RequestEntry) =>
      (!failedOnly || state === "failed" || status >= 400) &&
      (!query || url.toLowerCase().includes(query));
    const { entries, ...page } = this.log.read({
      after,
      limit,
      matches,
      show: summarize,
    });
    const pending = [...this.pending.values()].filter(matches);
    const shown = page.hasMore
      ? []
      : pending.slice(0, Math.max(limit - entries.length, 0));
    return {
      ...page,
      requests: [...entries, ...shown.map(summarize)],
      unlistedPendingCount: pending.length - shown.length,
      deniedCount: this.deniedCount,
    };
  }

  private find(id: string): RequestEntry & { number?: number } {
    const isIt = (entry: RequestEntry) => entry.id === id;
    const entry = this.log.find(isIt) ?? [...this.pending.values()].find(isIt);
    if (!entry) {
      throw new Error(
        `There is no request ${JSON.stringify(id.slice(0, 40))} in this capture: it was dropped to make room, or it comes from an earlier capture. Read the requests again.`
      );
    }
    return entry;
  }

  readDetails(
    id: string
  ): Omit<
    RequestDetailsExtensionMessage,
    "resource" | "correlationId" | "tabId"
  > {
    const entry = this.find(id);
    return {
      request: summarize(entry),
      requestHeaders: entry.requestHeaders,
      responseHeaders: entry.responseHeaders,
      timing: entry.timing,
      hasRequestBody: !!entry.requestBody,
      hasResponseBody: !!entry.responseBody,
    };
  }

  readBody({
    requestId,
    part,
    offset = 0,
  }: ReadRequestBodyServerMessage): Omit<
    RequestBodyExtensionMessage,
    "resource" | "correlationId" | "tabId"
  > {
    const entry = this.find(requestId);
    if (
      !URL.canParse(entry.url) ||
      !isLoopbackHost(new URL(entry.url).hostname)
    ) {
      throw new Error(
        "Bodies are only kept for requests to this computer (localhost, *.localhost, 127.0.0.1 and [::1])"
      );
    }
    const body = part === "request" ? entry.requestBody : entry.responseBody;
    if (!body) {
      throw new Error(
        `The ${part} body of that request was not kept. Only texts are, for requests made while "Read Request Body" was on, until newer ones take their place${
          entry.state === "pending" ? ", and this request is not over" : ""
        }.`
      );
    }
    const end = offset + MAX_BODY_ANSWER_LENGTH;
    return {
      requestId,
      part,
      contentType:
        body.contentType &&
        maskText(cutText(body.contentType, 200).text, this.marks.mark),
      text: body.text.slice(offset, end),
      totalLength: body.text.length,
      nextOffset: end < body.text.length ? end : undefined,
      isTruncated: body.isTruncated,
    };
  }
}

function summarize({
  requestHeaders,
  responseHeaders,
  timing,
  requestBody,
  responseBody,
  ...request
}: RequestEntry & { number?: number }): CapturedRequest {
  return request;
}
