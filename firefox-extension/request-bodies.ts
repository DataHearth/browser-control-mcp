/**
 * The bodies of the requests of a capture: texts only, masked, and limited in size
 */
import {
  cutText,
  HIDDEN,
  isSensitiveName,
  type Mark,
  maskJson,
  maskText,
} from "./redaction";

const MAX_BODY_BYTES = 64 * 1024;
const MAX_TOTAL_LENGTH = 2 * 1024 * 1024;
const MAX_BODIES_IN_PROGRESS = 16;
const MAX_FORM_FIELDS = 200;

export interface Body {
  contentType?: string;
  text: string;
  isTruncated: boolean;
}

const typeOf = (contentType: string): string =>
  contentType.split(";")[0].trim().toLowerCase();

export function isTextType(contentType: string): boolean {
  return /^(?:text\/[\w.+-]+|application\/(?:[\w.-]+\+)?(?:json|xml|javascript|x-javascript|ecmascript|graphql|x-ndjson|x-www-form-urlencoded))$/.test(
    typeOf(contentType)
  );
}

// Their lines come one by one, for as long as the page listens
const isLineStream = (contentType: string): boolean =>
  ["text/event-stream", "application/x-ndjson"].includes(typeOf(contentType));

const isJsonType = (contentType: string): boolean =>
  /[/+]json$/.test(typeOf(contentType));

function createDecoder(contentType: string): TextDecoder {
  const charset = /charset\s{0,5}=\s{0,5}"?([\w-]{1,40})/i.exec(contentType);
  try {
    return new TextDecoder(charset?.[1] ?? "utf-8");
  } catch {
    return new TextDecoder();
  }
}

function maskBody(
  text: string,
  isJson: boolean,
  isTruncated: boolean,
  mark: Mark
): string {
  const whole = isTruncated ? cutText(text, text.length - 1).text : text;
  return isJson && !isTruncated ? maskJson(whole, mark) : maskText(whole, mark);
}

/**
 * Reads the body that a page sends
 * @returns Undefined when there is none, or none that is a text
 */
export function readRequestBody(
  requestBody: browser.webRequest._OnBeforeRequestDetails["requestBody"],
  mark: Mark
): Body | undefined {
  if (requestBody?.formData) {
    // Firefox gives the name of a file in place of its content
    const fields = Object.entries(
      requestBody.formData as Record<string, string[]>
    ).flatMap(([name, values]) => values.map((value) => [name, value]));
    const { text, isTruncated } = cutText(
      fields
        .slice(0, MAX_FORM_FIELDS)
        .map(
          ([name, value]) =>
            `${maskText(name, mark)}=${isSensitiveName(name) && value ? HIDDEN : maskText(String(value).slice(0, MAX_BODY_BYTES), mark)}`
        )
        .join("\n"),
      MAX_BODY_BYTES
    );
    return {
      text,
      isTruncated: isTruncated || fields.length > MAX_FORM_FIELDS,
    };
  }

  const chunks = (requestBody?.raw ?? []).map(({ bytes }) => bytes);
  // A chunk without bytes is a file
  if (chunks.length === 0 || !chunks.every(Boolean)) {
    return undefined;
  }
  const decoder = new TextDecoder();
  let text = "";
  let remaining = MAX_BODY_BYTES;
  for (const chunk of chunks as ArrayBuffer[]) {
    const part = new Uint8Array(chunk).subarray(0, remaining);
    text += decoder.decode(part, { stream: true });
    remaining -= part.length;
  }
  const isTruncated =
    chunks.reduce((sum, chunk) => sum + chunk!.byteLength, 0) > MAX_BODY_BYTES;
  // Bytes that are no text, or the parts of a form that Firefox could not read, files included
  if (
    /[\0\ufffd]/.test(isTruncated ? text.slice(0, -1) : text) ||
    /^\s{0,10}--[^\r\n]{1,200}\r?\ncontent-/i.test(text)
  ) {
    return undefined;
  }
  return { text: maskBody(text, true, isTruncated, mark), isTruncated };
}

// The kinds of requests whose bodies the project of the page has already
const SOURCE_TYPES = ["script", "stylesheet"];

interface BodyHolder {
  type: string;
  responseBody?: Body;
  requestBody?: Body;
}

type BodyPart = "requestBody" | "responseBody";

/**
 * Keeps the bodies within their limits, all requests of a tab together. Scripts and style sheets
 * go first, then the oldest.
 */
export class BodyStore {
  private readonly kept: { holder: BodyHolder; part: BodyPart }[] = [];
  private readonly filters = new Set<browser.webRequest.StreamFilter>();

  constructor(private readonly mark: Mark) {}

  add(holder: BodyHolder, part: BodyPart, body: Body): void {
    if (!holder[part]) {
      this.kept.push({ holder, part });
    }
    holder[part] = body;
    let total = this.filters.size * MAX_BODY_BYTES;
    for (const kept of this.kept) {
      total += kept.holder[kept.part]?.text.length ?? 0;
    }
    while (total > MAX_TOTAL_LENGTH && this.kept.length > 0) {
      const source = this.kept.findIndex(({ holder }) =>
        SOURCE_TYPES.includes(holder.type)
      );
      const [oldest] = this.kept.splice(Math.max(source, 0), 1);
      total -= oldest.holder[oldest.part]?.text.length ?? 0;
      oldest.holder[oldest.part] = undefined;
    }
  }

  /**
   * Copies the body of a response on its way to the page, which gets every byte unchanged and at
   * once. The copy is only masked at its end: a secret may be spread over several chunks.
   */
  collect(holder: BodyHolder, requestId: string, contentType: string): void {
    if (this.filters.size >= MAX_BODIES_IN_PROGRESS) {
      return;
    }
    const filter = browser.webRequest.filterResponseData(requestId);
    this.filters.add(filter);
    const decoder = createDecoder(contentType);
    const isStream = isLineStream(contentType);
    let raw = "";
    let masked = "";
    let remaining = MAX_BODY_BYTES;

    const finish = (isTruncated: boolean) => {
      this.filters.delete(filter);
      this.add(holder, "responseBody", {
        contentType,
        text:
          masked +
          maskBody(raw, isJsonType(contentType), isTruncated, this.mark),
        isTruncated,
      });
    };
    const copy = (data: ArrayBuffer): boolean => {
      const part = new Uint8Array(data).subarray(0, remaining);
      remaining -= part.length;
      raw += decoder.decode(part, { stream: true });
      if (isStream) {
        const end = raw.lastIndexOf("\n") + 1;
        masked += maskText(raw.slice(0, end), this.mark);
        raw = raw.slice(end);
        this.add(holder, "responseBody", {
          contentType,
          text: masked,
          isTruncated: true,
        });
      }
      return part.length === data.byteLength;
    };

    filter.ondata = ({ data }) => {
      filter.write(data);
      if (this.filters.has(filter) && !copy(data)) {
        // The rest goes to the page without coming here
        filter.disconnect();
        finish(true);
      }
    };
    filter.onstop = () => {
      filter.close();
      if (this.filters.has(filter)) {
        finish(false);
      }
    };
    filter.onerror = () => {
      this.filters.delete(filter);
    };
  }

  clear(): void {
    for (const filter of this.filters) {
      try {
        filter.disconnect();
      } catch {
        // It is over already
      }
    }
    this.filters.clear();
    for (const { holder, part } of this.kept) {
      holder[part] = undefined;
    }
    this.kept.length = 0;
  }
}
