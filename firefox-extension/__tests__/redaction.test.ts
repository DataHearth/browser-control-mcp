import {
  cutText,
  hideDeniedUrls,
  maskHeader,
  maskJson,
  maskText,
  maskUrl,
} from "../redaction";

const JWT =
  "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N";
const TOKEN = "k7m2p9q4w8x3z6b1n5v0";
const SHA = "8f3b2c1d9e4f5a6b7c8d";

describe("maskUrl", () => {
  it.each([
    [
      "https://h.test/a/b?id=5&q=x",
      "https://h.test/a/b?id=(hidden)&q=(hidden)",
    ],
    ["https://user:pw@h.test:8080/a#frag", "https://h.test:8080/a#(hidden)"],
    [`https://h.test/reset/${TOKEN}/new`, "https://h.test/reset/(hidden)/new"],
    [`https://h.test/${JWT}`, "https://h.test/(hidden)"],
    [
      "https://h.test/page;jsessionid=1A2B",
      "https://h.test/page;jsessionid=(hidden)",
    ],
    [`https://h.test/?${TOKEN}`, "https://h.test/?(hidden)"],
    [`https://h.test/?${TOKEN}=1`, "https://h.test/?(hidden)=(hidden)"],
    [
      "blob:https://h.test/550e8400-e29b-41d4-a716-446655440000",
      "blob:https://h.test/(hidden)",
    ],
    ["data:text/plain,secret", "data:(hidden)"],
    ["about:reader?url=https://h.test/x", "about:reader"],
    ["not a url", "(hidden URL)"],
    [
      "http://localhost:3000/static/js/main.chunk.js",
      "http://localhost:3000/static/js/main.chunk.js",
    ],
    ["postgres://ada:pw@db.test:5432/app", "postgres://db.test:5432/app"],
    ["mongodb+srv://a:pw@c.test/x?w=1", "mongodb+srv://c.test/x?w=(hidden)"],
    ["sqlserver://h;user=sa;password=pw", "sqlserver:(hidden)"],
    ["mailto:ada@h.test", "mailto:(hidden)"],
    ["file:///home/ada/x", "file:(hidden)"],
    [
      `https://h.test/${"name-".repeat(25)},${TOKEN}`,
      `https://h.test/${"name-".repeat(25)},(hidden)`,
    ],
    ["https://h.test/a/token=abc/b", "https://h.test/a/token=(hidden)/b"],
    [`https://h.test/x-${SHA}.png`, "https://h.test/(hidden).png"],
    [`https://h.test/${TOKEN}-abcdef12.js`, "https://h.test/(hidden).js"],
  ])("%s", (url, masked) => expect(maskUrl(url)).toBe(masked));
});

it.each([
  `app/layout-${SHA}.js`,
  "AuthProvider-BxK9z1fQ.js",
  "vendor-react-DkX3b9aZ.js",
  `main.${SHA}.js`,
  `main.${SHA}.chunk.css`,
  `main.${SHA}.js.map`,
])("leaves the name that a bundler gave to a file: %s", (file) => {
  const url = `https://h.test/static/${file}`;
  expect(maskUrl(url)).toBe(url);
  expect(maskText(`f@${url}:3:14`)).toBe(`f@${url}:3:14`);
});

describe("maskText", () => {
  it.each([
    [
      "db postgres://admin:Hunter2@db.internal:5432/app is down",
      "db postgres://db.internal:5432/app is down",
    ],
    [
      '{url: "redis://:pw@10.0.0.5:6379/0"}',
      '{url: "redis://10.0.0.5:6379/0"}',
    ],
    ["mongodb://a:pw@h1:1,h2:2/db ok", "(hidden URL) ok"],
    [`https://ada:pa"ss@h.test/x ok`, "https://h.test/x ok"],
    [
      '{"url":"http://h.test/?a=1","email":"ada@h.test"}',
      '{"url":"http://h.test/?a=(hidden)","email":"ada@h.test"}',
    ],
    ["from //ada:pw@h.test/x", "from //(hidden)@h.test/x"],
    ["password: correct horse battery staple", "password: (hidden)"],
    ["password: one two user: bob", "password: (hidden) user: bob"],
    [
      "{password: 123, pin: 4, a: 1}",
      "{password: (hidden), pin: (hidden), a: 1}",
    ],
    [
      "login failed, password=Tr0ub4dor&3,x;y ok",
      "login failed, password=(hidden) ok",
    ],
    ['{"q":"password=a&b","r":1}', '{"q":"password=(hidden)","r":1}'],
    ["at data:,f(1):2:3 ok", "at data:(hidden) ok"],
    ["token: abc expired", "token: (hidden) expired"],
    ["auth: Basic abcdefgh", "auth: (hidden)"],
    ["session=user bob", "session=(hidden) bob"],
    ["token=https://h.test/x ok", "token=(hidden) ok"],
    ["https://h.test/p?token=abc:123456789", "https://h.test/p?token=(hidden)"],
    ["maxTokens: abc, tokens: 4", "maxTokens: (hidden), tokens: (hidden)"],
    [`got ${JWT}`, "got (hidden)"],
    ["Bearer abcdef123", "Bearer (hidden)"],
    ["Authorization: Basic YWxhZGRpbjpvcGVu", "Authorization: (hidden)"],
    ["Cookie: a=b; c=d\nHost: x", "Cookie: (hidden)\nHost: x"],
    ["key ghp_abcdefghijklmnop", "key (hidden)"],
    ["key AKIAABCDEFGHIJKLMNOP", "key (hidden)"],
    ["sk-proj-abc123def456ghi", "(hidden)"],
    [`id ${TOKEN} ok`, "id (hidden) ok"],
    ["password=hunter2&user=bob", "password=(hidden)&user=bob"],
    ["{ password: 'x y', a: 1 }", "{ password: '(hidden)', a: 1 }"],
    ['{"apiKey":{"x":"y"},"b":1}', '{"apiKey":(hidden),"b":1}'],
    ['\\"secret\\":\\"shh\\" ok', '\\"secret\\":\\"(hidden)\\" ok'],
    ["session id: 12", "session id: (hidden)"],
    ["card 4111 1111 1111 1111 ok", "card (hidden) ok"],
    [
      "a -----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY----- b",
      "a (private key hidden) b",
    ],
    ["-----BEGIN PRIVATE KEY-----\nMII", "(private key hidden)"],
    [
      "at f (http://localhost:3000/a.js?v=1:12:34)",
      "at f (http://localhost:3000/a.js?v=(hidden):12:34)",
    ],
  ])("hides the secret of %j", (text, masked) =>
    expect(maskText(text)).toBe(masked)
  );

  it.each([
    "TypeError: Cannot read properties of undefined (reading 'session')",
    "token: null, session: undefined",
    "the password is wrong: try again",
    "Basic usage of Token values",
    "author: Bob",
    "sk-button-primary-large",
    "node_modules/react-dom/cjs/react-dom.development.js",
    "card 4111 1111 1111 1112",
    "time 1766666666666",
    "login@https://localhost/src/auth.js:3:33",
    "at login (http://auth.localhost:3000/src/useSession.ts:12:5)",
    "GET http://auth.localhost:3000/api/users failed",
    "src/token.service.ts:42 and auth.js:3:33",
    "webpack-internal:///src/auth.js:3:33",
    "[auth]: login failed for user 42",
    "CookieBanner: loaded in 12 ms, 3 categories",
    "{maxTokens: 4096, a: 1}",
  ])("leaves %j", (text) => expect(maskText(text)).toBe(text));

  it.each([
    ":",
    "a=",
    "http://a/:1",
    'token:"',
    'token:{"',
    "Bearer ",
    "eyJa.",
    "4 ",
    "-----BEGIN PRIVATE KEY-----",
    "\\",
    "api ",
    "sk-",
    "a://",
    "a.",
    "//a",
    'http://"a',
    "http://a/token=",
    "password: a ",
    "password=a;",
    "password=\\",
    "auth: ab ",
    "a-b1.",
  ])("takes a time in proportion to a run of %j", (part) => {
    const text = part.repeat(Math.ceil(400_000 / part.length));
    const start = performance.now();
    maskText(text);
    // Far above what it takes, far below what a quadratic one would
    expect(performance.now() - start).toBeLessThan(3000);
  });
});

it("masks JSON by the names of its properties", () => {
  expect(
    maskJson(
      '{"user":"bob","Password":"x","list":[1,4111111111111111],"m":"token=zz","csrf":null}'
    )
  ).toBe(
    '{"user":"bob","Password":"(hidden)","list":[1,"(hidden)"],"m":"token=(hidden)","csrf":null}'
  );
  expect(maskJson('{"password":"cut of')).toBe('{"password":"(hidden)"');
});

describe("the rest of a JSON text", () => {
  it.each([
    '{\n  "id": 9007199254740993,\n  "price": 1.0,\n  "max_tokens": 4096\n}',
    '[{"a":1,"a":2,"2":0,"1":-1.5e3}, true, [], {}, "\\u0041"]',
    '{"token":null,"password":""}',
    "12",
  ])("stays as it is in %s", (text) => expect(maskJson(text)).toBe(text));

  it("does not go with what is hidden", () => {
    const id = "3fa85f64-5717-4562-b3fc-2c963f66afa6";
    const other = id.replace("3", "4");
    expect(
      maskJson(`{"${id}": {"name":"first"}, "${other}": {"name":"second"}}`)
    ).toBe('{"(hidden)": {"name":"first"}, "(hidden)": {"name":"second"}}');
    expect(maskJson('{"\\u0070assword" : [{"a":"]"}], "b": 1}')).toBe(
      '{"\\u0070assword" : "(hidden)", "b": 1}'
    );
  });
});

it("hides the addresses of the domains of the deny list", () => {
  const isDenied = (url: string) => url.includes("denied.test");
  expect(
    hideDeniedUrls(
      "f@https://denied.test/a.js:1:9 of https://h.test/b.js:2:3",
      isDenied
    )
  ).toBe("f@(a domain of the deny list):1:9 of https://h.test/b.js:2:3");
});

describe("maskHeader", () => {
  const mask = (name: string, value?: string) =>
    maskHeader({ name, value }, maskUrl).value;

  it("only shows the values of an allow list", () => {
    for (const name of [
      "Cookie",
      "Set-Cookie",
      "Authorization",
      "Proxy-Authorization",
      "X-Custom",
      "ETag",
      "Host",
    ]) {
      expect(mask(name, "abc")).toBe("(hidden)");
    }
    expect(mask("Content-Type", "text/html")).toBe("text/html");
    expect(mask("Cache-Control", `x=${TOKEN}`)).not.toContain(TOKEN);
  });

  it("masks the URLs of the others", () => {
    expect(mask("Location", "/next?code=1")).toBe("/next?code=(hidden)");
    expect(mask("Referer", "https://h.test/?a=1")).toBe(
      "https://h.test/?a=(hidden)"
    );
    expect(mask("Location", "//h.test/x?a=1")).toBe("//h.test/x?a=(hidden)");
  });

  it("asks what to show of an address without a scheme", () => {
    const showUrl = jest.fn(() => "(denied)");
    for (const value of ["//denied.test/x", "\\\\denied.test/x"]) {
      expect(maskHeader({ name: "Location", value }, showUrl).value).toBe(
        "(denied)"
      );
    }
    expect(showUrl).toHaveBeenCalledWith("https://denied.test/x");
  });
});

it("cuts a text before the word at the limit, which may be a part of a secret", () => {
  expect(cutText("short", 10)).toEqual({ text: "short", isTruncated: false });
  expect(cutText(`hello ${TOKEN}`, 12)).toEqual({
    text: "hello ",
    isTruncated: true,
  });
  expect(cutText("card 4111 1111 1111 1111", 20).text).not.toMatch(/\d/);
});

describe("a mark", () => {
  const UUID = "3fa85f64-5717-4562-b3fc-2c963f66afa6";
  const mark = (value: string) => `<${value}>`;

  it.each([
    [`/api/v1/users/${UUID}`, `/api/v1/users/<${UUID}>`],
    [`id=${SHA} is gone`, `id=<${SHA}> is gone`],
    [`user ${UUID} not found`, `user <${UUID}> not found`],
    [
      `GET https://h.test/users/${UUID}/x?id=${UUID}`,
      `GET https://h.test/users/<${UUID}>/x?id=(hidden)`,
    ],
    [`next to ${TOKEN}=${UUID}`, `next to <${TOKEN}=${UUID}>`],
  ])("takes the place of a long random value: %s", (text, masked) =>
    expect(maskText(text, mark)).toBe(masked)
  );

  it.each([
    `password: ${UUID}`,
    `{"session":"${UUID}"}`,
    `Bearer ${UUID}`,
    "token=abc",
    JWT,
    "postgres://ada:pw@h.test/x",
  ])("is never given for a secret with a name: %s", (text) => {
    const marked = jest.fn(mark);
    expect(maskText(text, marked)).toBe(maskText(text));
    expect(maskJson(text, marked)).toBe(maskJson(text));
    expect(marked).not.toHaveBeenCalled();
  });

  it("is given in JSON too", () =>
    expect(maskJson(`{"id": "${UUID}", "n": 1.0}`, mark)).toBe(
      `{"id": "<${UUID}>", "n": 1.0}`
    ));
});
