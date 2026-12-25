/**
 * Hides secrets in what the captures keep: URLs, headers, console messages and bodies.
 *
 * It is best effort: a secret that looks like an ordinary word stays. The texts come from pages, so
 * every step must take a time in proportion to their length. No regular expression here may start
 * over from each position of a long run: they all have a bounded length, or start on a character
 * that cannot be repeated.
 */

export const HIDDEN = "(hidden)";

/**
 * Gives what takes the place of a long random value. Never for the others: a mark that is the same
 * for the same value would let one check a guess, of a password for example.
 */
export type Mark = (value: string) => string;
const hideValue: Mark = () => HIDDEN;

export const DENIED_URL = "(a domain of the deny list)";

const MIN_TOKEN_LENGTH = 20;
const MAX_NAME_LENGTH = 64;
const MAX_URL_PARAMS = 50;

const SENSITIVE_PARTS =
  /passw|passphrase|passcode|pwd|secret|token|api_?key|access_?key|private_?key|secret_?key|encryption_?key|auth(?!or(?!iz))|session|cookie|credential|jwt|csrf|xsrf|bearer|signature|card_?num|security_?code/;
const SENSITIVE_WORDS =
  /(?:^|_)(?:pass|pin|otp|totp|mfa|cvv|cvc|csc|sid|sig|nonce|iban|ssn)(?:_|$)/;

// People choose these, so they may hold spaces and signs
const CHOSEN_SECRETS =
  /passw|passphrase|pwd|secret|credential|(?:^|_)pass(?:_|$)/;
// These also name a part of a program: "[auth]: login failed"
const SUBJECTS = /auth(?!or)|session(?!_?id)|cookie/g;
const COUNTS =
  /(?:^|_)(?:max|min|num|total|input|output|prompt|completion|used|remaining)_(?:\w+_)?tokens$/;

const wordsOf = (name: string): string =>
  name
    .slice(-MAX_NAME_LENGTH)
    .replace(/([a-z\d])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z\d]+/g, "_");

const hasSensitiveWord = (words: string): boolean =>
  SENSITIVE_PARTS.test(words) || SENSITIVE_WORDS.test(words);

export const isSensitiveName = (name: string): boolean =>
  hasSensitiveWord(wordsOf(name));

type CharacterClass = "lower" | "upper" | "digit" | undefined;

function classOf(character: string): CharacterClass {
  if (character >= "a" && character <= "z") {
    return "lower";
  }
  if (character >= "A" && character <= "Z") {
    return "upper";
  }
  return character >= "0" && character <= "9" ? "digit" : undefined;
}

// A UUID, the hash of a commit, the ID of a record
const isHexadecimalId = (run: string): boolean =>
  /^[\da-f-]+$/i.test(run) &&
  /\d/.test(run) &&
  run.replace(/-/g, "").length >= MIN_TOKEN_LENGTH;

/**
 * Tells whether a run of letters, digits and signs without spaces looks random. Digits among the
 * letters, or letters that keep changing case, tell it from names and paths made of words.
 */
export function looksRandom(run: string): boolean {
  if (run.length < MIN_TOKEN_LENGTH) {
    return false;
  }
  if (isHexadecimalId(run)) {
    return true;
  }
  let runs = 0;
  let digitChanges = 0;
  let longestWord = 0;
  let word = 0;
  let previous: CharacterClass;
  for (const character of run) {
    const current = classOf(character);
    word = current ? word + 1 : 0;
    longestWord = Math.max(longestWord, word);
    if (current && current !== previous) {
      runs++;
      if (previous && (current === "digit" || previous === "digit")) {
        digitChanges++;
      }
    }
    previous = current;
  }
  return (
    longestWord >= 64 || digitChanges * 6 >= run.length || runs * 2 > run.length
  );
}

// "users", "v2", "42"
const isOrdinary = (part: string): boolean =>
  /^(?:[a-z_-]*|v?\d{1,9})$/i.test(part) && !looksRandom(part);

const maskRandomRuns = (text: string, mark: Mark): string =>
  text.replace(/[\w+/=-]{20,}/g, (run) => {
    // An ID alone among words, as in "id=<ID>" or "/users/<ID>", has the mark that it has elsewhere
    const parts = run.split(/([/=])/);
    if (
      parts.some(isHexadecimalId) &&
      parts.every(
        (part) => isHexadecimalId(part) || /[/=]/.test(part) || isOrdinary(part)
      )
    ) {
      return parts
        .map((part) => (isHexadecimalId(part) ? mark(part) : part))
        .join("");
    }
    return looksRandom(run)
      ? mark(run)
      : run
          .split("/")
          .map((part) => (looksRandom(part) ? mark(part) : part))
          .join("/");
  });

// As bundlers name them: a name, a hash of the content, and the type of a script, a style sheet or
// a font. Images are left out: a site may protect those of its users with such a name only.
const BUILT_FILE =
  /^([\w$@~.-]{1,80})[.-](?:[\da-f]{6,64}|[\w-]{6,12})(?:\.[a-z]{2,8})?\.(?:m?js|css|woff2?)(?:\.map)?$/;

function maskPathSegment(segment: string, mark: Mark): string {
  // Matrix parameters, as in "page;jsessionid=1A2B"
  const [name, ...parameters] = segment.split(";");
  const masked = maskCards(maskNamedValues(maskKnownTokens(name)));
  const [, builtName] = BUILT_FILE.exec(masked) ?? [];
  return [
    builtName && !looksRandom(builtName)
      ? masked
      : masked
          .split(".")
          .map((part) =>
            looksRandom(part) ? mark(part) : maskRandomRuns(part, mark)
          )
          .join("."),
    ...parameters.map((parameter) => `${parameter.split("=")[0]}=${HIDDEN}`),
  ].join(";");
}

function maskParameter(parameter: string): string {
  const separator = parameter.indexOf("=");
  // Without "=", it may be the value itself
  if (separator < 0) {
    return parameter.length < MIN_TOKEN_LENGTH && /^[a-z_-]*$/i.test(parameter)
      ? parameter
      : HIDDEN;
  }
  const name = parameter.slice(0, separator);
  const isName =
    name.length <= MAX_NAME_LENGTH &&
    !looksRandom(name) &&
    maskKnownTokens(name) === name;
  return `${isName ? name : HIDDEN}=${HIDDEN}`;
}

/**
 * Hides the credentials of a URL, the values of its parameters, its fragment, and the parts of its
 * path that look like tokens
 */
export function maskUrl(url: string, mark = hideValue): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "(hidden URL)";
  }
  const { protocol, host, pathname, search, hash } = parsed;
  if (protocol === "blob:") {
    return `blob:${maskUrl(pathname, mark)}`;
  }
  if (protocol === "about:") {
    return `about:${/^[a-z]+/.exec(pathname)?.[0] ?? ""}`;
  }
  // The others, such as "postgres:", keep any text as their host
  if (
    /^(?:file|data|javascript|(?:moz|chrome)-extension):$/.test(protocol) ||
    !parsed.href.startsWith(`${protocol}//`) ||
    !/^[\w.:[\]-]*$/.test(host)
  ) {
    return `${protocol}${HIDDEN}`;
  }
  const path = pathname
    .split("/")
    .map((segment) => maskPathSegment(segment, mark))
    .join("/");
  const parameters = search.slice(1).split("&");
  const query = parameters
    .slice(0, MAX_URL_PARAMS)
    .map(maskParameter)
    .concat(parameters.length > MAX_URL_PARAMS ? HIDDEN : [])
    .join("&");
  return `${protocol}//${host}${path}${search && `?${query}`}${hash && `#${HIDDEN}`}`;
}

// What follows a URL in a text without being part of it: the end of a sentence, or the line and the
// column in a stack
function splitUrlEnd(text: string): [string, string] {
  let end = text.length;
  while (end > 0 && ").,;:!?]}".includes(text[end - 1])) {
    end--;
  }
  const url = text.slice(0, end);
  // After parameters, a single number may be the end of a value
  const position =
    (/[?#]/.test(url) ? /(?::\d{1,6}){2}$/ : /(?::\d{1,9}){1,2}$/).exec(
      url.slice(-20)
    )?.[0] ?? "";
  // "http://localhost:3000" ends with its port
  const start = url.length - position.length;
  return url.indexOf("/", url.indexOf("://") + 3) < 0
    ? [url, text.slice(end)]
    : [url.slice(0, start), text.slice(start)];
}

// Any scheme, for connection strings. A password may hold a quote, but not one that ends a string.
const URLS =
  /\b(?:blob:)?[a-z][a-z\d+.-]{1,20}:\/\/(?:(?:[^\s/?#@"'`<>\\]|["'`\\](?![,:;)}\]>\s]|$)){1,256}@)?[^\s"'`<>\\]*|\bdata:(?:[a-z]{1,20}\/|[,;])[^\s"'`<>\\]*/gi;

function replaceUrls(text: string, replace: (url: string) => string): string {
  return text.replace(URLS, (match) => {
    const [url, rest] = splitUrlEnd(match);
    return replace(url) + rest;
  });
}

/**
 * Hides the URLs of a text, masked or not, that lead to a domain of the deny list
 */
export const hideDeniedUrls = (
  text: string,
  isDenied: (url: string) => boolean
): string => replaceUrls(text, (url) => (isDenied(url) ? DENIED_URL : url));

function maskPrivateKeys(text: string): string {
  let result = "";
  let from = 0;
  for (const { 0: header, index } of text.matchAll(
    /-----BEGIN [A-Z\d ]{0,40}PRIVATE KEY(?: BLOCK)?-----/g
  )) {
    if (index < from) {
      continue;
    }
    result += `${text.slice(from, index)}(private key hidden)`;
    const end = text.indexOf("-----END ", index + header.length);
    const lineEnd = end < 0 ? -1 : text.indexOf("KEY", end);
    from = lineEnd < 0 ? text.length : lineEnd + 3;
    while (text[from] === "-") {
      from++;
    }
  }
  return result + text.slice(from);
}

function maskKnownTokens(text: string): string {
  return (
    text
      // JSON Web Tokens
      .replace(/eyJ[\w-]{5,}(?:\.[\w-]*){0,4}/g, HIDDEN)
      .replace(
        /\b(?:gh[oprsu]_|github_pat_|glpat-|gldt-|xox[a-z]-|xapp-|npm_|hf_|ya29\.|dop_v1_|shp(?:at|ca|pa|ss)_|whsec_|AKIA|ASIA|AIza|SG\.|EAA)[\w.-]{10,}/g,
        HIDDEN
      )
      // Many names start like these ones: a key has digits
      .replace(/\b(?:sk|pk|rk)[-_][\w-]{10,}/g, (key) =>
        /\d/.test(key) ? HIDDEN : key
      )
  );
}

const maskSchemes = (text: string): string =>
  text.replace(
    /\b(Bearer|Basic|Digest|Token|Negotiate|NTLM|ApiKey|AWS4-HMAC-SHA256)([ \t]{1,10})([^\s"'`<>\\]+)/gi,
    (match, scheme: string, space: string, value: string) =>
      value.length >= 6 && /[A-Z\d=+/]/.test(value)
        ? `${scheme}${space}${HIDDEN}`
        : match
  );

// Where another value starts, in "a=1&b=2" or "{a: 1, b: 2}"
const NEXT_NAME = "\\s?[\\w%.$[\\]-]{1,64}[\"'`]?[:=]";
const STRUCTURE_END = `[}\\]](?=$|[\\s,;}\\])])|\\\\{0,8}["'\`](?=$|[,;:)}\\]>])`;
const LINE_END = /[\r\n]/g;
const WORD_END = /[\s,;&"'`)}\]<>|\\]/g;
const PASSWORD_END = new RegExp(
  `\\s|[,;&](?=${NEXT_NAME})|${STRUCTURE_END}`,
  "g"
);
const PASSPHRASE_END = new RegExp(
  `[\\r\\n]|[\\s,;&](?=${NEXT_NAME})|${STRUCTURE_END}`,
  "g"
);

/**
 * Finds the end of the value that starts at an index: a string, an object, a list, or what goes
 * up to an expression
 */
function findValueEnd(
  text: string,
  start: number,
  unquotedEnd: RegExp
): number {
  if (text.startsWith(HIDDEN, start)) {
    return start + HIDDEN.length;
  }
  const quote = /^\\*["'`]/.exec(text.slice(start, start + 8))?.[0];
  if (quote) {
    return findStringEnd(text, start + quote.length, quote);
  }
  if (text[start] === "{" || text[start] === "[") {
    let depth = 0;
    for (let index = start; index < text.length; index++) {
      const character = text[index];
      if (character === '"') {
        index = findStringEnd(text, index + 1, '"') - 1;
      } else if (character === "{" || character === "[") {
        depth++;
      } else if (character === "}" || character === "]") {
        depth--;
        if (depth === 0) {
          return index + 1;
        }
      }
    }
    return text.length;
  }
  unquotedEnd.lastIndex = start;
  return unquotedEnd.exec(text)?.index ?? text.length;
}

// Without its closing quote, a string was cut: it goes to the end
function findStringEnd(text: string, from: number, quote: string): number {
  if (quote.length > 1) {
    const end = text.indexOf(quote, from);
    return end < 0 ? text.length : end + quote.length;
  }
  for (let index = from; index < text.length; index++) {
    if (text[index] === "\\") {
      index++;
    } else if (text[index] === quote) {
      return index + 1;
    }
  }
  return text.length;
}

// Tells more than it gives away
const isHarmless = (name: string, value: string): boolean =>
  /^(?:|null|undefined|true|false|\(hidden\)|\{\}|\[\])$/.test(value) ||
  (/^\d{1,9}$/.test(value) && COUNTS.test(wordsOf(name)));

// "auth.js:3:33"
const isFilePosition = (name: string, value: string): boolean =>
  /\.(?:[cm]?[jt]sx?|vue|svelte|css|html?|py|rb|php|go|rs|java)$/i.test(name) &&
  /^\d{1,7}(?::\d{1,7})?(?!\w)/.test(value);

// "CookieBanner: loaded in 12 ms"
const isSentence = (name: string, value: string): boolean =>
  !hasSensitiveWord(wordsOf(name).replace(SUBJECTS, "")) &&
  /^(?!bearer|basic|digest|token|negotiate)[a-z]{2,12} [a-z\d("']/i.test(value);

function getUnquotedEnd(name: string, hasSpace: boolean): RegExp {
  if (/cookie|auth(?:orization)?$/i.test(name)) {
    return LINE_END;
  }
  if (CHOSEN_SECRETS.test(wordsOf(name))) {
    return hasSpace ? PASSPHRASE_END : PASSWORD_END;
  }
  return WORD_END;
}

/**
 * Hides the values that follow a sensitive name, in "name=value", "name: value", JSON and headers
 */
function maskNamedValues(text: string): string {
  const separators = /[:=]/g;
  let result = "";
  let from = 0;
  let match: RegExpExecArray | null;
  while ((match = separators.exec(text))) {
    const before = text.slice(
      Math.max(from, match.index - MAX_NAME_LENGTH - 16),
      match.index
    );
    const [, name = ""] =
      /((?:\b(?:api|access|private|secret|card|security|session)[ ](?=key|id|num|code))?[\w.$-]{1,64})\\{0,4}["'`]?\]?\s{0,3}$/i.exec(
        before
      ) ?? [];
    let start = match.index + 1;
    if (
      !isSensitiveName(name) ||
      isFilePosition(name, text.slice(start, start + 17))
    ) {
      continue;
    }
    // "=>", "==", "::"
    while (/[=>:]/.test(text[start] ?? "") && start < match.index + 3) {
      start++;
    }
    const spaces = /^\s{0,10}/.exec(text.slice(start, start + 10))![0];
    start += spaces.length;
    if (spaces && isSentence(name, text.slice(start, start + 20))) {
      continue;
    }
    const end = findValueEnd(text, start, getUnquotedEnd(name, spaces !== ""));
    const value = text.slice(start, end);
    const quote = /^\\*["'`]/.exec(value)?.[0] ?? "";
    const content = quote
      ? value.slice(quote.length).replace(quote, "")
      : value;
    if (!isHarmless(name, content)) {
      result += `${text.slice(from, start)}${quote}${HIDDEN}${quote}`;
      from = end;
    }
    separators.lastIndex = Math.max(end, start);
  }
  return result + text.slice(from);
}

const maskCards = (text: string): string =>
  text.replace(/\b[2-6]\d(?:[ -]?\d){11,17}\b/g, (match) => {
    const digits = match.replace(/\D/g, "");
    return [digits, digits.slice(0, 16)].some(hasValidChecksum)
      ? HIDDEN
      : match;
  });

// The Luhn algorithm
function hasValidChecksum(digits: string): boolean {
  let sum = 0;
  for (let index = 0; index < digits.length; index++) {
    const digit = Number(digits[digits.length - 1 - index]);
    const doubled = digit * 2;
    sum += index % 2 === 0 ? digit : doubled > 9 ? doubled - 9 : doubled;
  }
  return digits.length >= 13 && sum % 10 === 0;
}

/**
 * Hides what looks like a secret in a free text
 */
export function maskText(text: string, mark = hideValue): string {
  // Set aside, between characters that no text may hold: the other masks would take "auth.js:3" in
  // a URL for a name and its value. A value that is a URL still goes as a whole.
  const urls: string[] = [];
  const withoutUrls = replaceUrls(
    text.replace(/[\ufdd0-\ufdd3]/g, "\ufffd"),
    (url) => `\ufdd0${urls.push(maskUrl(url, mark)) - 1}\ufdd1`
  );
  return [
    maskPrivateKeys,
    maskKnownTokens,
    maskSchemes,
    maskNamedValues,
    // Without a scheme, as in "//user:password@host"
    (it: string) => it.replace(/\/\/[^\s/@"'`<>]{1,256}@/g, `//${HIDDEN}@`),
    maskCards,
    (it: string) => maskRandomRuns(it, mark),
  ]
    .reduce((masked, mask) => mask(masked), withoutUrls)
    .replace(/\ufdd0(\d+)\ufdd1/g, (_match, index) => urls[Number(index)]);
}

/**
 * Cuts a text before it is masked. The word at the cut goes too: a part of a secret might not be
 * recognised.
 */
export function cutText(
  text: string,
  limit: number
): { text: string; isTruncated: boolean } {
  if (text.length <= limit) {
    return { text, isTruncated: false };
  }
  let end = limit;
  while (end > 0 && /[\w.+/=%~ -]/.test(text[end - 1])) {
    // Several words are no secret, unless they are the digits of a card
    if (text[end - 1] === " " && !/\d/.test(text[end - 2] ?? "")) {
      break;
    }
    end--;
  }
  return { text: text.slice(0, end), isTruncated: true };
}

/**
 * Hides secrets in a JSON text, by the names of its properties too. The rest stays as it was
 * written: once parsed, large numbers and properties with the same name would change. A text that
 * is not JSON after all, or that was cut, is masked as a free text.
 */
export function maskJson(text: string, mark = hideValue): string {
  try {
    JSON.parse(text);
  } catch {
    return maskText(text, mark);
  }
  const starts = /["{[\dtfn-]/g;
  let result = "";
  let from = 0;
  // That of the value that comes next
  let name = "";
  let match: RegExpExecArray | null;
  while ((match = starts.exec(text))) {
    const start = match.index;
    const isSecret = isSensitiveName(name);
    if (!isSecret && /[{[]/.test(match[0])) {
      name = "";
      continue;
    }
    const end = findValueEnd(text, start, /[\s,}\]]/g);
    starts.lastIndex = end;
    const source = text.slice(start, end);
    const isString = match[0] === '"';
    const nameEnd = /\s*:/y;
    nameEnd.lastIndex = end;
    let masked: string;
    if (isString && nameEnd.test(text)) {
      name = JSON.parse(source);
      masked = maskJsonString(source, mark);
    } else {
      if (isSecret) {
        const content = isString ? source.slice(1, -1) : source;
        masked = isHarmless(name, content) ? source : `"${HIDDEN}"`;
      } else if (isString) {
        masked = maskJsonString(source, mark);
      } else {
        masked = maskCards(source) === source ? source : `"${HIDDEN}"`;
      }
      name = "";
    }
    if (masked !== source) {
      result += text.slice(from, start) + masked;
      from = end;
    }
  }
  return result + text.slice(from);
}

function maskJsonString(source: string, mark: Mark): string {
  const value: string = JSON.parse(source);
  const masked = maskText(value, mark);
  return masked === value ? source : JSON.stringify(masked);
}

const HARMLESS_HEADERS = new Set([
  "accept",
  "accept-encoding",
  "accept-language",
  "accept-ranges",
  "age",
  "allow",
  "cache-control",
  "connection",
  "content-encoding",
  "content-language",
  "content-length",
  "content-range",
  "content-type",
  "date",
  "expires",
  "last-modified",
  "pragma",
  "range",
  "retry-after",
  "sec-fetch-dest",
  "sec-fetch-mode",
  "sec-fetch-site",
  "server",
  "strict-transport-security",
  "transfer-encoding",
  "upgrade",
  "vary",
  "x-content-type-options",
  "x-frame-options",
]);
const URL_HEADERS = new Set([
  "location",
  "referer",
  "origin",
  "content-location",
  "access-control-allow-origin",
]);
const MAX_HEADER_LENGTH = 500;

/**
 * Hides the value of a header, unless it is known to be harmless
 * @param showUrl Masks the URLs that some headers hold
 */
export function maskHeader(
  { name, value = HIDDEN }: { name: string; value?: string },
  showUrl: (url: string) => string,
  mark = hideValue
): { name: string; value: string } {
  const key = name.toLowerCase();
  const shownName = maskText(cutText(name, 100).text, mark);
  if (URL_HEADERS.has(key)) {
    const isUrl = /^[a-z][a-z\d+.-]{0,20}:/i.test(value);
    const isWord = ["*", "null", "", "/"].includes(value);
    return {
      name: shownName,
      value: isUrl
        ? showUrl(value)
        : isWord
          ? value
          : showRelativeUrl(value, showUrl),
    };
  }
  return {
    name: shownName,
    value:
      HARMLESS_HEADERS.has(key) || key.startsWith("access-control-")
        ? maskText(cutText(value, MAX_HEADER_LENGTH).text, mark)
        : HIDDEN,
  };
}

function showRelativeUrl(
  url: string,
  showUrl: (url: string) => string
): string {
  const base = "https://relative.invalid";
  try {
    const { href, origin } = new URL(url, base);
    // "//host/path" names another host
    return showUrl(href).replace(origin === base ? base : "https:", "");
  } catch {
    return HIDDEN;
  }
}
