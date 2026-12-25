import { followNewTabs, opensNewTab, takeBlockedTab } from "../page-popups";
import { mockBrowser } from "./setup";

// Firefox shows the page its own functions through these
const page = { open: jest.fn((..._: unknown[]): unknown => null) };
const forms = {
  submit: jest.fn(function (this: HTMLFormElement) {
    gather(this);
  }) as jest.Mock<void, [], HTMLFormElement>,
};
const native = page.open;
const nativeSubmit = forms.submit;
const { sendMessage } = mockBrowser.runtime;

const form = (attributes: string, content = "") => {
  document.body.innerHTML = `<form ${attributes}>${content}</form>`;
  return document.querySelector("form")!;
};
// As one of Firefox itself, unlike dispatchEvent()
function dispatch(target: EventTarget, event: Event) {
  const implementationOf = (wrapper: object) => {
    const symbol = Object.getOwnPropertySymbols(wrapper).find(
      ({ description }) => description === "impl"
    )!;
    return (wrapper as Record<symbol, any>)[symbol];
  };
  implementationOf(event).isTrusted = true;
  implementationOf(target)._dispatch(implementationOf(event));
}
// jsdom gathers no data when it sends a form
function gather(sent: HTMLFormElement, submitter?: HTMLElement | null) {
  const formData = new FormData(sent, submitter);
  const event = new Event("formdata", { bubbles: true });
  dispatch(sent, Object.assign(event, { formData }));
}
// What Firefox does for a click, but for the load
async function submit(sent: HTMLFormElement) {
  const submitter = sent.querySelector("button");
  const event = new SubmitEvent("submit", {
    bubbles: true,
    cancelable: true,
    submitter,
  });
  dispatch(sent, event);
  if (!event.defaultPrevented) {
    gather(sent, submitter);
  }
  await Promise.resolve();
}

beforeAll(() => {
  Object.assign(globalThis, { exportFunction: (method: object) => method });
  Object.assign(window, { wrappedJSObject: page });
  Object.assign(HTMLFormElement.prototype, { wrappedJSObject: forms });
});

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ["queueMicrotask"] });
  sendMessage.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  jest.runAllTimers();
  jest.useRealTimers();
  takeBlockedTab();
  native.mockReset().mockReturnValue(null);
  nativeSubmit.mockClear();
  document.head.innerHTML = document.body.innerHTML = "";
});

it("tells the first address that Firefox blocked, once", () => {
  followNewTabs();
  expect(page.open(new URL("https://a.test/b"), "_blank", "noopener")).toBe(
    null
  );
  page.open("/a");
  expect(native).toHaveBeenCalledWith("/a");
  expect(takeBlockedTab()).toEqual({
    url: "https://a.test/b",
    isBackground: false,
    from: location.href,
    isIsolated: false,
    hidesReferrer: false,
  });
  expect(takeBlockedTab()).toBeUndefined();
});

it.each([
  ["/a", `${location.origin}/a`],
  ["", "about:blank"],
  [undefined, "about:blank"],
  [{ toString: () => fail("The code of the page ran") }, "about:blank"],
])("understands %p", (address, url) => {
  followNewTabs();
  page.open(address);
  expect(takeBlockedTab()?.url).toBe(url);
});

it("says nothing of what Firefox opened, and gives it to the page", () => {
  const opened = {};
  native.mockReturnValue(opened);
  followNewTabs();
  expect(page.open("/a")).toBe(opened);
  expect(takeBlockedTab()).toBeUndefined();
});

it("sends a message for a tab that comes later, only one, and for five seconds", () => {
  followNewTabs();
  takeBlockedTab();
  jest.advanceTimersByTime(4000);
  page.open("/a");
  page.open("/b");
  expect(sendMessage).toHaveBeenCalledTimes(1);
  expect(sendMessage).toHaveBeenCalledWith({
    type: "blocked-tab",
    newTab: expect.objectContaining({ url: `${location.origin}/a` }),
  });
  followNewTabs();
  takeBlockedTab();
  const kept = page.open;
  jest.advanceTimersByTime(5000);
  expect([page.open, forms.submit]).toEqual([native, nativeSubmit]);
  kept("/c");
  expect(sendMessage).toHaveBeenCalledTimes(1);
});

it("keeps the method that the page put there in the meantime", () => {
  followNewTabs();
  const own = jest.fn();
  page.open = own;
  jest.advanceTimersByTime(5000);
  expect(page.open).toBe(own);
  page.open = native;
});

it.each([
  ["rel", () => page.open("/a", "", "popup,noreferrer")],
  [
    "meta",
    () => {
      document.head.innerHTML = `<meta name="referrer" content="no-referrer">`;
      page.open("/a");
    },
  ],
])("tells that the page hides where it comes from: %s", (_name, open) => {
  followNewTabs();
  open();
  expect(takeBlockedTab()?.hidesReferrer).toBe(true);
});

describe("a form", () => {
  const POST = `method="post" action="https://a.test/x" target="_blank"`;
  const BUTTON = `<button name="go" value="1">x</button>`;

  it("is told with all that it sends", async () => {
    followNewTabs();
    await submit(
      form(POST, `<input name="a" value="é"><input name="a">${BUTTON}`)
    );
    expect(takeBlockedTab()).toEqual({
      url: "https://a.test/x",
      isBackground: false,
      from: location.href,
      isIsolated: false,
      hidesReferrer: false,
      isForm: true,
      hasName: false,
      form: {
        enctype: "application/x-www-form-urlencoded",
        fields: [
          ["a", "é"],
          ["a", ""],
          ["go", "1"],
        ],
        hasFiles: false,
      },
    });
  });

  it("is an address when it sends nothing else", async () => {
    followNewTabs();
    await submit(
      form(
        `action="https://a.test/x?old" target="_blank"`,
        `<input name="q" value="a b">`
      )
    );
    expect(takeBlockedTab()).toEqual(
      expect.objectContaining({ url: "https://a.test/x?q=a+b" })
    );
  });

  it("follows what its button says instead", async () => {
    followNewTabs();
    const sent = form(
      `action="/x"`,
      `<button formmethod="post" formtarget="_blank" formaction="https://b.test/y" formenctype="text/plain">x</button>`
    );
    // jsdom does not have it
    Object.assign(sent.querySelector("button")!, {
      formAction: "https://b.test/y",
      formMethod: "post",
      formEnctype: "text/plain",
    });
    await submit(sent);
    expect(takeBlockedTab()).toEqual(
      expect.objectContaining({
        url: "https://b.test/y",
        form: { enctype: "text/plain", fields: [], hasFiles: false },
      })
    );
  });

  it("is told when a script sends it", () => {
    followNewTabs();
    const sent = form(POST);
    forms.submit.call(sent);
    expect(nativeSubmit).toHaveBeenCalled();
    expect(takeBlockedTab()?.url).toBe("https://a.test/x");
  });

  it("counts only when Firefox really sends it", async () => {
    followNewTabs();
    const sent = form(POST);
    sent.dispatchEvent(new SubmitEvent("submit", { bubbles: true }));
    await Promise.resolve();
    // As in a frame that may not send forms
    nativeSubmit.mockImplementationOnce(() => {});
    forms.submit.call(sent);
    dispatch(sent, new SubmitEvent("submit", { bubbles: true }));
    await Promise.resolve();
    gather(sent);
    expect(takeBlockedTab()).toBeUndefined();
  });

  it("is not taken from what the page does itself", async () => {
    const sent = form(POST);
    const formData = new FormData();
    const send = async (handler: () => void, isTrusted: boolean) => {
      followNewTabs();
      sent.addEventListener("submit", handler, { once: true });
      const event = new SubmitEvent("submit", { bubbles: true });
      isTrusted ? dispatch(sent, event) : sent.dispatchEvent(event);
      await Promise.resolve();
      return takeBlockedTab();
    };
    // new FormData(form) makes an event of Firefox itself
    expect(await send(() => gather(sent), false)).toBeUndefined();
    const forged = Object.assign(new Event("formdata", { bubbles: true }), {
      formData,
    });
    const forge = () => void sent.dispatchEvent(forged);
    expect(await send(forge, true)).toBeUndefined();
    const leave = () => {
      gather(sent);
      sent.remove();
    };
    expect(await send(leave, true)).toBeUndefined();
  });

  it("never breaks the page", () => {
    followNewTabs();
    const sent = form(`action="https://[x" target="_blank"`);
    expect(() => forms.submit.call(sent)).not.toThrow();
    expect(nativeSubmit).toHaveBeenCalledTimes(1);
    nativeSubmit.mockImplementationOnce(() => {
      throw new TypeError("Not a form");
    });
    expect(() => forms.submit.call({} as HTMLFormElement)).toThrow(
      "Not a form"
    );
    expect(takeBlockedTab()).toBeUndefined();
  });

  it("tells that it goes to a name", async () => {
    followNewTabs();
    await submit(form(`method="post" action="https://a.test/" target="pay"`));
    expect(takeBlockedTab()?.hasName).toBe(true);
  });

  it("tells that it has files, only when it sends them", async () => {
    const files = [new File(["x"], "a.txt")];
    const has = async (attributes: string) => {
      const sent = form(attributes, `<input type="file" name="f">`);
      Object.defineProperty(sent.querySelector("input"), "files", {
        value: files,
      });
      const { FormData: Native } = globalThis;
      globalThis.FormData = class extends Native {
        constructor() {
          super();
          this.append("f", files[0]);
        }
      };
      followNewTabs();
      await submit(sent);
      globalThis.FormData = Native;
      return takeBlockedTab()?.form;
    };
    expect((await has(`${POST} enctype="multipart/form-data"`))?.hasFiles).toBe(
      true
    );
    expect(await has(POST)).toEqual(
      expect.objectContaining({ hasFiles: false, fields: [["f", "a.txt"]] })
    );
  });

  it.each([
    [`method="post" action="/x"`, false],
    [`method="dialog" target="_blank"`, false],
    [`action="javascript:x" target="_blank"`, false],
    [`${POST} onsubmit="return false"`, true],
  ])("opens nothing with %s", async (attributes, isPrevented) => {
    followNewTabs();
    const sent = form(attributes);
    if (isPrevented) {
      sent.addEventListener("submit", (event) => event.preventDefault());
    }
    await submit(sent);
    expect(takeBlockedTab()).toBeUndefined();
  });

  it.each([false, true])(
    "is dropped when the policy of the page forbids it, late: %s",
    async (isLate) => {
      followNewTabs();
      if (isLate) {
        takeBlockedTab();
      }
      await submit(form(POST));
      document.dispatchEvent(
        Object.assign(new Event("securitypolicyviolation"), {
          effectiveDirective: "form-action",
        })
      );
      expect(takeBlockedTab()).toBeUndefined();
      jest.advanceTimersByTime(1000);
      expect(sendMessage).not.toHaveBeenCalled();
    }
  );

  it("is told later when it is sent later", async () => {
    followNewTabs();
    takeBlockedTab();
    await submit(form(POST));
    jest.advanceTimersByTime(1000);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });
});

it("knows the names that stand for no tab nor frame yet", () => {
  document.body.innerHTML = `<iframe name="known"></iframe>`;
  // jsdom does not take it from the element
  document.querySelector("iframe")!.contentWindow!.name = "known";
  window.name = "own";
  const names = [
    "_blank",
    "_BLANK",
    "new",
    "",
    "_top",
    "_Self",
    "known",
    "own",
  ];
  expect(names.filter(opensNewTab)).toEqual(["_blank", "_BLANK", "new"]);
  // A frame cannot tell what the pages around it hold
  const parent = Object.getOwnPropertyDescriptor(window, "parent")!;
  Object.defineProperty(window, "parent", { ...parent, get: () => ({}) });
  expect(names.filter(opensNewTab)).toEqual(["_blank", "_BLANK"]);
  Object.defineProperty(window, "parent", parent);
  window.name = "";
});
