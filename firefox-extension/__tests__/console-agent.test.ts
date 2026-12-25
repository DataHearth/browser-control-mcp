import type { ConsoleEntriesMessage } from "../console-messages";
import { mockBrowser } from "./setup";

const { runtime } = mockBrowser;
const METHODS = ["log", "warn", "error", "assert", "group"] as const;

let original: Record<string, PropertyDescriptor>;
let native: Record<string, jest.Mock>;
let answer: string | null;
let goesOn: boolean;
let sent: ConsoleEntriesMessage[];

const settle = (ms = 200) => jest.advanceTimersByTimeAsync(ms);
const entries = () => sent.flatMap((message) => message.entries);
const inject = async () => {
  jest.isolateModules(() => require("../console-agent"));
  await settle(0);
};
const installHook = () => jest.isolateModules(() => require("../console-hook"));
const tellAgent = (type: string) => {
  const [listener] = runtime.onMessage.addListener.mock.lastCall!;
  return listener({ type });
};
const stop = () => tellAgent("console-stop");
const isWrapped = () => console.log !== native.log;

beforeAll(() => {
  Object.assign(globalThis, {
    exportFunction: <T>(callback: T) => callback,
    cloneInto: <T>(value: T) => value,
  });
});

beforeEach(async () => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  delete (globalThis as any).browserControlConsoleAgent;
  original = Object.fromEntries(
    METHODS.map((name) => [
      name,
      Object.getOwnPropertyDescriptor(console, name)!,
    ])
  );
  native = {};
  for (const name of METHODS) {
    native[name] = jest.fn(() => `${name} result`);
    console[name] = native[name] as never;
  }
  answer = "capture-1";
  goesOn = true;
  sent = [];
  runtime.getURL.mockReturnValue("moz-extension://x/");
  runtime.sendMessage.mockImplementation(async (message) => {
    if (message.type === "console-hello") {
      return answer;
    }
    sent.push(message);
    return goesOn;
  });
});

afterEach(() => {
  if (runtime.onMessage.addListener.mock.lastCall) {
    stop();
  }
  for (const name of METHODS) {
    Object.defineProperty(console, name, original[name]);
  }
  jest.useRealTimers();
});

describe.each([
  ["with the hook", true],
  ["without the hook", false],
])("a call to the console, %s", (_name, hasHook) => {
  beforeEach(async () => {
    if (hasHook) {
      installHook();
    }
    await inject();
  });

  it("goes on unchanged", () => {
    const value = { a: 1 };
    const self = {};
    expect(console.log.call(self, value, "b")).toBe("log result");
    expect(native.log.mock.calls).toEqual([[value, "b"]]);
    expect(native.log.mock.calls[0][0]).toBe(value);
    expect(native.log.mock.contexts[0]).toBe(self);
    const { log } = console;
    expect(log.name).toBe(native.log.name);
    expect(log.length).toBe(native.log.length);
  });

  it("gives the page its own errors", () => {
    const failure = new Error("own");
    native.warn.mockImplementation(() => {
      throw failure;
    });
    expect(() => console.warn("x")).toThrow(failure);
  });

  it("is captured, masked", async () => {
    console.log("total: %d", 5, { password: "x1", list: [1, "a"] });
    console.warn("token=abc");
    console.assert(true, "no");
    console.assert(false, "yes");
    await settle();
    expect(entries()).toMatchObject([
      {
        method: "log",
        level: "log",
        text: 'total: 5 {password: "(hidden)", list: [1, "a"]}',
      },
      { method: "warn", level: "warning", text: "token=(hidden)" },
      { method: "assert", level: "error", text: "yes" },
    ]);
    expect(JSON.stringify(sent)).not.toMatch(/x1|abc/);
  });

  it("is captured no more after the stop, which puts the console back", async () => {
    const wrapper = console.log;
    stop();
    expect(isWrapped()).toBe(false);
    // The page kept the wrapper
    expect(wrapper("late")).toBe("log result");
    await settle();
    expect(sent).toEqual([]);
    // Nor by the next capture
    await inject();
    await settle();
    expect(sent).toEqual([]);
  });
});

it("takes the hook away from the page", async () => {
  installHook();
  await inject();
  expect(
    Object.getOwnPropertyNames(window).filter((it) => /Hook/.test(it))
  ).toEqual([]);
});

it("leaves at once, and erases all, in a tab without a capture", async () => {
  answer = null;
  await inject();
  expect(isWrapped()).toBe(false);
  console.log("x");
  window.dispatchEvent(new Event("pagehide"));
  await settle();
  expect(sent).toEqual([]);
});

it("leaves when the capture does not go on", async () => {
  await inject();
  goesOn = false;
  console.log("x");
  await settle();
  expect(isWrapped()).toBe(false);
});

it("leaves a method that the page replaced meanwhile", async () => {
  await inject();
  const theirs = jest.fn();
  console.log = theirs;
  stop();
  expect(console.log).toBe(theirs);
  expect(console.warn).toBe(native.warn);
});

it("leaves a frozen console as it is", async () => {
  const frozen = { ...console };
  Object.freeze(frozen);
  const descriptor = Object.getOwnPropertyDescriptor(window, "console")!;
  Object.defineProperty(window, "console", { ...descriptor, value: frozen });
  try {
    await inject();
    expect(window.console.log).toBe(native.log);
  } finally {
    Object.defineProperty(window, "console", descriptor);
  }
});

it("limits what a second costs, and counts the rest", async () => {
  jest.spyOn(performance, "now").mockReturnValue(1000);
  await inject();
  for (let index = 0; index < 1000; index++) {
    console.log(index);
  }
  await settle();
  expect(native.log).toHaveBeenCalledTimes(1000);
  expect(sent).toHaveLength(1);
  expect(entries()).toHaveLength(200);
  expect(sent[0].droppedCount).toBe(800);
  jest.restoreAllMocks();
});

it("limits the length of a message", async () => {
  await inject();
  console.log("word ".repeat(1000), Array(1000).fill({ a: { b: 1 } }));
  await settle();
  const [{ text, isTruncated }] = entries();
  expect(text.length).toBeLessThanOrEqual(2000);
  expect(isTruncated).toBe(true);
});

it("describes cycles, depth and errors", async () => {
  await inject();
  const value: Record<string, unknown> = { deep: { a: { b: { c: 1 } } } };
  value.self = value;
  console.error(value, new TypeError("bad"));
  await settle();
  expect(entries()[0]).toMatchObject({
    text: "{deep: {a: {b: {…}}}, self: (circular)} TypeError: bad",
    stack: expect.stringContaining("console-agent.test"),
  });
});

// What Xray vision shows of an object of the page, and the object itself
const asSeen = (shown: object, real: object) => {
  const prototype = Object.create(Object.getPrototypeOf(shown), {
    wrappedJSObject: { value: real },
  });
  return Object.setPrototypeOf(shown, prototype);
};

it("calls a proxy that the page has in place of a method", async () => {
  const seen = jest.fn(() => {
    throw new Error("Xray vision does not call a proxy");
  });
  console.log = asSeen(seen, native.log) as never;
  await inject();
  expect(console.log("x")).toBe("log result");
  expect(native.log.mock.calls).toEqual([["x"]]);
});

it("tells what it does not read from what is empty", async () => {
  await inject();
  console.log({}, { a: {} }, [], [1, , 2]);
  console.log(asSeen({ b: 2 }, { b: 2, a: 1, f: 1 }));
  // Unlike an empty list, the proxy of a list shows no length
  jest.spyOn(Object, "hasOwn").mockReturnValue(false);
  console.log([]);
  jest.mocked(Object.hasOwn).mockRestore();
  await settle();
  expect(entries().map(({ text }) => text)).toEqual([
    "{} (empty, or not readable) {a: {} (empty, or not readable)} [] [1, (empty, or not readable), 2]",
    "{b: 2, … 2 not readable}",
    "[…] (a proxy, not read)",
  ]);
});

it("gives the own name of an error, and its causes", async () => {
  await inject();
  const cause = new Error("the inner cause");
  const error = asSeen(
    new Error("outer"),
    Object.assign(new Error("outer"), { name: "ApiError", cause })
  );
  console.error(error);
  const all = Object.assign(new Error("many"), {
    errors: [new Error("one"), "two"],
  });
  const endless = Object.assign(new Error("e"), {
    cause: undefined as unknown,
  });
  endless.cause = endless;
  console.error(all, endless);
  await settle();
  expect(entries().map(({ text }) => text)).toEqual([
    "ApiError: outer (cause: Error: the inner cause)",
    "Error: many (errors: Error: one; two) Error: e (cause: Error: e (cause: Error: e (cause: Error: e)))",
  ]);
});

it("keeps the messages with a value that nothing can read", async () => {
  await inject();
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  console.log("a", proxy);
  await settle();
  expect(entries()).toMatchObject([{ text: "a (unreadable)" }]);
});

it("sends what waits when it is asked to, and answers after that", async () => {
  await inject();
  // A tab that is not in front: its timers wait
  let end = (_goesOn: boolean) => {};
  runtime.sendMessage.mockImplementation((message) => {
    sent.push(message);
    return new Promise((resolve) => (end = resolve));
  });
  console.log("x");
  let isAnswered = false;
  void tellAgent("console-flush").then(() => (isAnswered = true));
  await settle(0);
  expect(entries()).toMatchObject([{ text: "x" }]);
  expect(isAnswered).toBe(false);
  end(true);
  await settle(0);
  expect(isAnswered).toBe(true);
});

it("ignores the error events that the page makes up", async () => {
  await inject();
  window.dispatchEvent(new ErrorEvent("error", { message: "forged" }));
  await settle();
  expect(entries()).toEqual([]);
});
