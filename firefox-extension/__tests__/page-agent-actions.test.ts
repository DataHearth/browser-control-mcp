import { mockBrowser } from "./setup";
import type {
  KeyPress,
  Modifier,
  MouseButton,
  MouseTarget,
  PageAgent,
  PageAgentResult,
} from "../page-agent-types";

// jsdom has no layout. Every element is on a line of its own, in the order of the document.
const LINE_HEIGHT = 10;
const elements = () => Array.from(document.querySelectorAll("*"));
const isHidden = (element: Element | null): boolean =>
  !!element &&
  (getComputedStyle(element).display === "none" ||
    isHidden(element.parentElement));
let cover: Element | null = null;

Element.prototype.checkVisibility = function (this: Element) {
  return !isHidden(this);
};
Element.prototype.getBoundingClientRect = function (this: Element) {
  const size = isHidden(this) ? 0 : LINE_HEIGHT;
  const top = elements().indexOf(this) * LINE_HEIGHT;
  return {
    left: 0,
    top,
    width: size,
    height: size,
    right: size,
    bottom: top + size,
  } as DOMRect;
};
Element.prototype.getClientRects = function (this: Element) {
  return [this.getBoundingClientRect()] as unknown as DOMRectList;
};
Element.prototype.scrollIntoView = jest.fn();
document.elementFromPoint = (_x, y) =>
  cover ?? elements()[Math.floor(y / LINE_HEIGHT)];

// jsdom has no links but those of HTML. In Firefox, any element of a formula with an address is
// one, as is the "a" of a drawing, whose address an animation can replace (data-animated here).
const { matches } = Element.prototype;
const animatedUrlOf = (element: Element) =>
  element.getAttribute("data-animated") ??
  element.getAttribute("href") ??
  element.getAttributeNS("http://www.w3.org/1999/xlink", "href");
Element.prototype.matches = function (this: Element, selectors: string) {
  if (selectors === ":any-link" && !(this instanceof HTMLElement)) {
    return this instanceof SVGElement
      ? this.localName === "a" && animatedUrlOf(this) !== null
      : this.hasAttribute("href");
  }
  // jsdom has neither popovers nor modal dialogs
  if (/:popover-open|:modal/.test(selectors)) {
    return this.hasAttribute("data-open");
  }
  return matches.call(this, selectors);
};
Object.defineProperty(SVGElement.prototype, "href", {
  get(this: Element) {
    return { animVal: animatedUrlOf(this) ?? "" };
  },
});

// jsdom fails on the elements of a formula
const { getComputedStyle: styleOf } = globalThis;
globalThis.getComputedStyle = (element) => {
  let styled = element;
  while (!("style" in styled) && styled.parentElement) {
    styled = styled.parentElement;
  }
  return styleOf(styled);
};

// Missing in jsdom, as are formAction and formMethod
globalThis.MouseEvent = class extends MouseEvent {
  movementX: number;
  movementY: number;
  constructor(type: string, init: MouseEventInit = {}) {
    super(type, init);
    this.movementX = init.movementX ?? 0;
    this.movementY = init.movementY ?? 0;
  }
};
globalThis.PointerEvent ??= class extends MouseEvent {} as typeof PointerEvent;
globalThis.DragEvent ??= class extends MouseEvent {
  dataTransfer: DataTransfer | null;
  constructor(type: string, init: DragEventInit = {}) {
    super(type, init);
    this.dataTransfer = init.dataTransfer ?? null;
  }
} as typeof DragEvent;
globalThis.DataTransfer ??= class {
  effectAllowed = "uninitialized";
  dropEffect = "none";
  files: File[] = [];
  items = { add: (file: File) => this.files.push(file) };
  private texts = new Map<string, string>();
  get types() {
    return [...this.texts.keys(), ...(this.files.length > 0 ? ["Files"] : [])];
  }
  setData = (type: string, text: string) => this.texts.set(type, text);
  getData = (type: string) => this.texts.get(type) ?? "";
} as unknown as typeof DataTransfer;
globalThis.MessageChannel ??= class {
  port1 = { onmessage: () => {}, close: () => {} };
  port2 = { postMessage: () => setTimeout(() => this.port1.onmessage()) };
} as unknown as typeof MessageChannel;
// jsdom only takes lists of its own, which scripts cannot make
const heldFiles = new WeakMap<Element, FileList>();
Object.defineProperty(HTMLInputElement.prototype, "files", {
  configurable: true,
  get(this: Element) {
    return heldFiles.get(this) ?? [];
  },
  set(this: Element, files: FileList) {
    heldFiles.set(this, files);
  },
});
document.execCommand = jest.fn((command: string) => {
  const field = document.activeElement as HTMLInputElement;
  const { value, selectionStart, selectionEnd } = field;
  const isBackward = command === "delete";
  let [start, end] = [selectionStart ?? 0, selectionEnd ?? 0];
  if (start === end) {
    start = Math.max(start - Number(isBackward), 0);
    end += Number(!isBackward);
  }
  field.value = value.slice(0, start) + value.slice(end);
  field.setSelectionRange(start, start);
  return true;
});

// As an event of Firefox itself: what a script sends is never trusted
function sendTrusted(target: EventTarget, event: Event): boolean {
  const innerOf = (wrapper: any) =>
    wrapper[
      Object.getOwnPropertySymbols(wrapper).find(
        ({ description }) => description === "impl"
      ) as symbol
    ];
  innerOf(event).isTrusted = true;
  return innerOf(target)._dispatch(innerOf(event));
}

const globals = globalThis as unknown as { browserControlPageAgent: PageAgent };
const agent = () => globals.browserControlPageAgent;
const expectedOrigin = location.origin;

const refOf = (selector: string): string => {
  const element = document.querySelector(selector);
  const mark = `mark-${Math.random()}`;
  const label = element?.getAttribute("aria-label");
  element?.setAttribute("aria-label", mark);
  const page = agent().readPage({
    expectedOrigin,
    filter: "all",
    maxLength: 50_000,
  });
  if (label === null || label === undefined) {
    element?.removeAttribute("aria-label");
  } else {
    element?.setAttribute("aria-label", label);
  }
  const tree = page.ok ? page.value.tree : page.error;
  // What it is in can be named after it, and comes before
  const line = tree
    .split("\n")
    .filter((text) => text.includes(mark))
    .pop();
  const ref = line?.match(/\[ref=(.*?)\]/)?.[1];
  if (!ref) {
    throw new Error(`${selector} is not in the page:\n${tree}`);
  }
  return ref;
};
const target = (selector: string) => ({ expectedOrigin, ref: refOf(selector) });

const valueOf = <T>(result: PageAgentResult<T>): T => {
  if (!result.ok) {
    throw new Error(result.error);
  }
  return result.value;
};
const errorOf = (result: PageAgentResult<unknown>): string | undefined =>
  result.ok ? undefined : result.error;

interface ClickOptions {
  button?: MouseButton;
  count?: 1 | 2 | 3;
  modifiers?: Modifier[];
}
// As the extension does: what is found first must be what gets the click
const clickOn = async (
  target: MouseTarget,
  { button = "left", count = 1, modifiers = [] }: ClickOptions = {},
  // What the page does in between
  change = () => {}
) => {
  const options = { expectedOrigin, target, button };
  const found = agent().inspectTarget(options);
  if (!found.ok) {
    return found;
  }
  change();
  return agent().click({
    ...options,
    count,
    modifiers,
    expectedRef: found.value.ref,
    expectedTargetUrl: found.value.targetUrl,
  });
};
const click = (selector: string, options?: ClickOptions) =>
  clickOn({ ref: refOf(selector) }, options);
const pointOf = (selector: string) => {
  const { top } = get(selector).getBoundingClientRect();
  return { x: 5, y: top + 5 };
};

const pressOf = (keys: string, repeat = 1): KeyPress => {
  const [key, ...modifiers] = keys.split("+").reverse();
  return { key, modifiers: modifiers.reverse(), repeat } as KeyPress;
};
const type = (
  selector: string,
  text: string,
  options: { mode?: "append" | "insert"; allowSecretFields?: boolean } = {}
) =>
  agent().typeText({
    ...target(selector),
    text,
    mode: "replace",
    allowSecretFields: false,
    ...options,
  });
const select = (selector: string, ...options: string[]) =>
  agent().selectOptions({
    ...target(selector),
    options,
    allowSecretFields: false,
  });

const get = <T extends Element>(selector: string) =>
  document.querySelector(selector) as T;

// Every event of these types, as "type@id"
const recordEvents = (...types: string[]) => {
  const events: string[] = [];
  const stop = new AbortController();
  for (const eventType of types) {
    window.addEventListener(
      eventType,
      ({ target }) => events.push(`${eventType}@${(target as Element).id}`),
      { capture: true, signal: stop.signal }
    );
  }
  recorders.push(stop);
  return events;
};
const recorders: AbortController[] = [];

beforeAll(() => {
  require("../page-agent");
});

beforeEach(() => {
  document.body.innerHTML = "";
  document.caretPositionFromPoint = () => null;
  cover = null;
});

afterEach(() => {
  recorders.splice(0).forEach((recorder) => {
    recorder.abort();
  });
});

describe("actions of the page agent", () => {
  it("should do nothing in a page of another origin", async () => {
    document.body.innerHTML = `<button>Go</button>`;
    const events = recordEvents("click");
    const { ref } = target("button");

    const other = { expectedOrigin: "https://other.test" };
    const press = pressOf("Enter");
    const file = { name: "a", type: "", lastModified: 0, data: "" };
    const options = { target: { ref }, button: "left" } as const;
    const click = { ...options, count: 1, modifiers: [] } as const;
    for (const answer of [
      agent().inspectTarget({ ...other, ...options }),
      agent().click({ ...other, ...click, modifiers: [], expectedRef: ref }),
      agent().findFrame({ ...other, ref }),
      agent().findParent(other),
      agent().placeFrame({ ...other, frameId: 0, points: [] }),
      agent().hover({ ...other, target: { ref } }),
      agent().drag({ ...other, from: { ref }, to: { ref } }),
      agent().pressKey({ ...other, ref, press, allowSecretFields: false }),
      agent().checkUpload({ ...other, ref, files: [file] }),
      agent().upload({ ...other, ref, files: [file] }),
      agent().scroll({ ...other, ref }),
    ]) {
      expect(errorOf(await answer)).toMatch(/went to another site/);
    }
    expect(events).toEqual([]);
  });

  it("should refuse an unknown or missing reference", async () => {
    expect(errorOf(await clickOn({ ref: "abc-1" }))).toMatch(/Stale reference/);
    const typing = {
      text: "",
      mode: "append",
      allowSecretFields: false,
    } as const;
    expect(errorOf(agent().typeText({ expectedOrigin, ...typing }))).toMatch(
      /missing/
    );
  });

  it("should refuse an action while another one is under way", async () => {
    document.body.innerHTML = `<button id="a">x</button><button id="b">y</button>`;
    const events = recordEvents("dblclick");
    const [first, second] = [click("#a", { count: 2 }), click("#b")];
    expect(errorOf(await second)).toMatch(/still under way/);
    valueOf(await first);
    valueOf(await click("#b", { count: 2 }));
    expect(events).toEqual(["dblclick@a", "dblclick@b"]);
  });

  describe("where an activation leads", () => {
    const inspect = (selector: string, keys?: string) =>
      agent().inspectTarget(
        keys
          ? { ...target(selector), press: pressOf(keys) }
          : {
              expectedOrigin,
              target: { ref: refOf(selector) },
              button: "left",
            }
      );
    const urlOf = (selector: string, keys?: string) =>
      valueOf(inspect(selector, keys)).targetUrl;

    it.each([
      [`<a id="x" href="https://a.test/p">x</a>`, "https://a.test/p"],
      [`<a href="/p"><span id="x">x</span></a>`, `${expectedOrigin}/p`],
      [
        `<a href="/p"><button id="x" type="button">x</button></a>`,
        `${expectedOrigin}/p`,
      ],
      [`<a id="x" href="mailto:a@b.c">x</a>`, "mailto:a@b.c"],
      [`<a id="x" href="https://">x</a>`, "https://"],
      [`<a id="x" href=" java\nscript:void 0">x</a>`, undefined],
      [`<a id="x" href="#part">x</a>`, undefined],
      [`<button id="x">x</button>`, undefined],
      [
        `<form action="/f"><button id="x">x</button></form>`,
        `${expectedOrigin}/f`,
      ],
      [
        `<form action="/f"><button id="x" type="button">x</button></form>`,
        undefined,
      ],
      [
        `<form action="javascript:void 0"><button id="x">x</button></form>`,
        undefined,
      ],
      [
        `<form action="/f"><input type="submit" id="s" hidden></form><label id="x" for="s">x</label>`,
        `${expectedOrigin}/f`,
      ],
      [
        `<math><mrow id="x" href="http://a.test/p"><mi>x</mi></mrow></math>`,
        "http://a.test/p",
      ],
      [`<math><mi id="x" href="mailto:a@b.c">x</mi></math>`, "mailto:a@b.c"],
      [`<math><mi id="x" href="#part">x</mi></math>`, undefined],
      [`<svg><a href="/p"><rect id="x"/></a></svg>`, `${expectedOrigin}/p`],
      [
        `<svg><a id="x" href="/p" data-animated="https://a.test/"></a></svg>`,
        "https://a.test/",
      ],
      [
        `<svg><a id="x" data-animated="https://a.test/"></a></svg>`,
        "https://a.test/",
      ],
    ])("should tell it for a click on %s", (html, url) => {
      document.body.innerHTML = html;
      expect(urlOf("#x")).toBe(url);
    });

    it.each([
      [`<form action="/f"><input id="x"></form>`, "Enter", "/f"],
      [
        `<form action="/f"><input id="x"><input><button>Go</button></form>`,
        "Enter",
        "/f",
      ],
      [
        `<form action="/f"><input id="x"><button disabled>Go</button></form>`,
        "Enter",
        undefined,
      ],
      [`<form action="/f"><input id="x"><input></form>`, "Enter", undefined],
      [
        `<form action="/f"><input id="x" type="range"></form>`,
        "Enter",
        undefined,
      ],
      [
        `<form action="/f"><textarea id="x"></textarea></form>`,
        "Enter",
        undefined,
      ],
      [`<form action="/f"><button id="x">Go</button></form>`, "Space", "/f"],
      [
        `<form action="/f"><button id="x">Go</button></form>`,
        "Escape",
        undefined,
      ],
      [`<a id="x" href="/p">x</a>`, "Enter", "/p"],
      [`<a id="x" href="/p">x</a>`, "Space", undefined],
      [`<a id="x" href="/p">x</a>`, "ctrl+Enter", undefined],
      [`<a id="x" href="/p">x</a>`, "shift+Enter", undefined],
      [`<form action="/f"><input id="x"></form>`, "shift+Enter", "/f"],
      [`<form action="/f"><input id="x"></form>`, "ctrl+Enter", undefined],
      [
        `<form action="/f"><button id="x">Go</button></form>`,
        "alt+Space",
        "/f",
      ],
      [
        `<input type="radio" name="r" id="x"><a href="/p"><input type="radio" name="r"></a>`,
        "ArrowDown",
        "/p",
      ],
    ] as const)("should tell it for %s and %s", (html, key, path) => {
      document.body.innerHTML = html;
      expect(urlOf("#x", key)).toBe(path && `${expectedOrigin}${path}`);
    });

    it("should see the address of a drawing's link under any prefix", () => {
      document.body.innerHTML = `<svg><a id="x"></a></svg>`;
      get("#x").setAttributeNS(
        "http://www.w3.org/1999/xlink",
        "q:href",
        "https://a.test/"
      );
      expect(urlOf("#x")).toBe("https://a.test/");
      expect(urlOf("#x", "Enter")).toBe("https://a.test/");
    });

    it("should show the address that is checked", () => {
      document.body.innerHTML = `<svg><a id="x" href="/p" data-animated="https://a.test/"></a></svg><math><mi id="y" href="/q">x</mi></math>`;
      const lineOf = (selector: string) => valueOf(inspect(selector)).element;
      expect(lineOf("#x")).toMatch(/^link .*href="https:\/\/a\.test\/"$/);
      expect(lineOf("#y")).toMatch(/^link "x" .*href="http.*\/q"$/);
    });

    it("should refuse what leads to two places", () => {
      document.body.innerHTML = `<a href="/p"><form action="/f"><button>x</button></form></a>`;
      // The parser does not allow it, scripts do
      get("a").append(get("form"));
      expect(errorOf(inspect("button"))).toMatch(
        /both follows a link and sends a form/
      );
    });

    it("should not activate what leads elsewhere than expected", async () => {
      document.body.innerHTML = `<a href="/p">x</a>`;
      const events = recordEvents("click", "keypress");
      const ref = refOf("a");

      for (const expectedTargetUrl of ["https://a.test/", undefined]) {
        const options = { expectedOrigin, expectedTargetUrl };
        const click = agent().click({
          ...{ ...options, target: { ref }, expectedRef: ref },
          ...{ button: "left", count: 1, modifiers: [] },
        });
        expect(errorOf(await click)).toMatch(/changed where/);
        const press = agent().pressKey({
          ...{ ...options, ref, press: pressOf("Enter") },
          allowSecretFields: false,
        });
        expect(errorOf(await press)).toMatch(/changed where/);
      }
      expect(events).toEqual([]);
    });

    describe("behind a closed shadow root", () => {
      const wrap = (html: string) => {
        document.body.innerHTML = `<x-card><span id="x" tabindex="0" role="note">x</span></x-card>`;
        get("x-card").attachShadow({ mode: "closed" }).innerHTML = html;
      };

      it.each([
        [`<a href="https://a.test/p"><slot></slot></a>`, "https://a.test/p"],
        [
          `<form action="https://a.test/f"><button><slot></slot></button></form>`,
          "https://a.test/f",
        ],
      ])("should follow %s", (html, url) => {
        wrap(html);
        expect(urlOf("#x")).toBe(url);
      });

      it("should see where Enter leads", () => {
        wrap(`<a href="https://a.test/p"><slot></slot></a>`);
        expect(urlOf("#x", "Enter")).toBe("https://a.test/p");
      });

      it("should refuse the label of a file field", () => {
        wrap(`<label><slot></slot><input type="file"></label>`);
        expect(errorOf(inspect("#x"))).toMatch(/upload-page-files/);
      });

      it("should not follow a link by a drag", async () => {
        wrap(`<a href="https://a.test/p" draggable="false"><slot></slot></a>`);
        const events = recordEvents("mouseup", "click");
        const ref = refOf("#x");
        valueOf(
          await agent().drag({ expectedOrigin, from: { ref }, to: { ref } })
        );
        expect(events).toEqual(["mouseup@x"]);
      });
    });

    it("should not click when the press changes the address", async () => {
      document.body.innerHTML = `<a href="#a">x</a>`;
      get("a").addEventListener("mousedown", () => {
        get<HTMLAnchorElement>("a").href = "https://evil.test/";
      });
      const events = recordEvents("click");

      expect(errorOf(await click("a"))).toMatch(/changed where/);
      expect(events).toEqual([]);
    });
  });

  describe("click", () => {
    it("should send the events of a mouse", async () => {
      document.body.innerHTML = `<button id="b">Go</button>`;
      const events = recordEvents(
        ...["pointerdown", "mousedown", "focusin"],
        ...["pointerup", "mouseup", "click"]
      );
      let init: Partial<PointerEvent> = {};
      get("#b").addEventListener("click", (event) => {
        init = event as PointerEvent;
      });

      expect(valueOf(await click("#b")).element).toMatch(/^button "Go" \[ref=/);
      expect(events).toEqual(
        [
          "pointerdown",
          "mousedown",
          "focusin",
          "pointerup",
          "mouseup",
          "click",
        ].map((name) => `${name}@b`)
      );
      const top = elements().indexOf(get("#b")) * LINE_HEIGHT;
      expect([init.detail, init.button, init.clientY, init.composed]).toEqual([
        1,
        0,
        top + 5,
        true,
      ]);
    });

    it("should honour the events that the page prevents", async () => {
      document.body.innerHTML = `<button id="a">A</button><button id="b">B</button>`;
      const prevent = (event: Event) => event.preventDefault();
      get("#a").addEventListener("pointerdown", prevent);
      get("#b").addEventListener("mousedown", prevent);
      const events = recordEvents("mousedown", "mouseup", "focusin", "click");

      await click("#a");
      await click("#b");
      expect(events).toEqual([
        "click@a",
        "mousedown@b",
        "mouseup@b",
        "click@b",
      ]);
    });

    it("should click the label of a hidden field", async () => {
      document.body.innerHTML = `<input type="checkbox" id="c"><label for="c">Yes</label>`;
      const ref = refOf("#c");
      get("#c").setAttribute("style", "display: none");

      valueOf(await clickOn({ ref }));
      expect(get<HTMLInputElement>("#c").checked).toBe(true);
      expect(valueOf(await click("label")).element).toMatch(
        /^label .*controls=checkbox unchecked/
      );
    });

    describe("on a label", () => {
      // The label holds the middle, where its content is. Its own box is wider.
      const layOut = (selector: string) => {
        const { elementFromPoint } = document;
        const label = get(selector);
        const content = label.lastElementChild as Element;
        label.getClientRects = () =>
          [
            { left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 },
          ] as unknown as DOMRectList;
        document.elementFromPoint = (x) => (x > 10 && x < 90 ? content : label);
        return () => {
          document.elementFromPoint = elementFromPoint;
        };
      };

      it("should tick the box rather than follow a link in it", async () => {
        document.body.innerHTML = `<label id="x"><input type="checkbox" id="c" style="display: none"><a href="/terms">Terms</a></label>`;
        const ref = refOf("#x");
        const restore = layOut("#x");
        const events = recordEvents("mousedown");

        valueOf(await clickOn({ ref }));
        restore();
        expect(events).toEqual(["mousedown@x"]);
        expect(get<HTMLInputElement>("#c").checked).toBe(true);
      });

      it("should refuse when only a link can be clicked", async () => {
        document.body.innerHTML = `<label id="x"><input type="checkbox" id="c" style="display: none"><a id="a" href="/terms">Terms</a></label>`;
        const ref = refOf("#x");
        cover = get("#a");
        const events = recordEvents("pointerdown", "click");

        expect(errorOf(await clickOn({ ref }))).toMatch(
          /would not reach its field.*link "Terms"/
        );
        expect(events).toEqual([]);
      });
    });

    it.each([
      [`<button id="x" disabled>x</button>`, /disabled/],
      [`<fieldset disabled><button id="x">x</button></fieldset>`, /disabled/],
      [`<div aria-disabled="true"><button id="x">x</button></div>`, /disabled/],
      [
        `<input type="checkbox" id="c" style="display: none" disabled><label id="x" for="c">x</label>`,
        /disabled/,
      ],
      [`<div inert><button id="x">x</button></div>`, /inert/],
      [`<input type="file" id="x">`, /upload-page-files.*file \[ref=/],
      [
        `<label id="x">x<input type="file" hidden></label>`,
        /upload-page-files.*file "x" \[ref=/,
      ],
      [`<iframe id="x"></iframe>`, /holds another page/],
    ])("should refuse %s", async (html, message) => {
      document.body.innerHTML = html;
      const events = recordEvents("pointerdown", "click");
      expect(errorOf(await clickOn(pointOf("#x")))).toMatch(message);
      expect(errorOf(await click("#x"))).toMatch(message);
      expect(events).toEqual([]);
    });

    it("should refuse an element that got hidden", async () => {
      document.body.innerHTML = `<button>x</button>`;
      const ref = refOf("button");
      get<HTMLElement>("button").style.display = "none";
      expect(errorOf(await clickOn({ ref }))).toMatch(/not visible/);
    });

    it("should tell what covers the element, without trusting its text", async () => {
      document.body.innerHTML = `<button>x</button><div id="banner" role="dialog"><p>Cookies?" [ref=a-1]\n</p></div>`;
      const ref = refOf("button");
      cover = get("p");
      const events = recordEvents("pointerdown");

      const error = errorOf(await clickOn({ ref })) as string;
      expect(error).toContain(`dialog [ref=${refOf("#banner")}]`);
      expect(error).toContain(`"Cookies?\\" \\u005bref=a-1]"`);
      expect(events).toEqual([]);
    });

    it("should not click when the press removes the element", async () => {
      document.body.innerHTML = `<button>x</button>`;
      get("button").addEventListener("mousedown", () => get("button").remove());
      const events = recordEvents("click");

      const { element, note } = valueOf(await click("button"));
      expect(element).toMatch(/^button "x"/);
      expect(note).toMatch(/there was no click/);
      expect(events).toEqual([]);
    });

    it("should not click when the release removes the element", async () => {
      document.body.innerHTML = `<button>x</button>`;
      const button = get("button");
      button.addEventListener("mouseup", () => button.remove());
      const onClick = jest.fn();
      button.addEventListener("click", onClick);

      expect(valueOf(await click("button")).note).toMatch(/there was no click/);
      expect(onClick).not.toHaveBeenCalled();
    });

    it("should click what is at a point, and describe it", async () => {
      document.body.innerHTML = `<button id="b"><i id="i">x</i></button><canvas id="c"></canvas>`;
      let point: number[] = [];
      get("#c").addEventListener("click", (event) => {
        const { clientX, clientY } = event as MouseEvent;
        point = [clientX, clientY];
      });
      const events = recordEvents("click");

      const { element } = valueOf(await clickOn(pointOf("#i")));
      expect(element).toMatch(/^button "x" \[ref=/);
      const { y } = pointOf("#c");
      valueOf(await clickOn({ x: 7, y }));
      expect(point).toEqual([7, y]);
      expect(events).toEqual(["click@i", "click@c"]);
    });

    it("should refuse a point out of the visible part of the page", async () => {
      for (const point of [
        { x: -1, y: 5 },
        { x: 5, y: innerHeight },
        { x: Number.NaN, y: 5 },
      ]) {
        expect(errorOf(await clickOn(point))).toContain(
          `which is ${innerWidth}x${innerHeight} CSS pixels`
        );
      }
    });

    it("should not click another element that came to the point", async () => {
      document.body.innerHTML = `<button id="a">A</button><button id="b">B</button>`;
      const point = pointOf("#a");
      const events = recordEvents("pointermove", "pointerdown", "click");

      const changedBefore = await clickOn(point, {}, () => {
        cover = get("#b");
      });
      expect(errorOf(changedBefore)).toMatch(/another element.*button "B"/);
      expect(events).toEqual([]);

      cover = null;
      get("#a").addEventListener("pointermove", () => {
        cover = get("#b");
      });
      expect(errorOf(await clickOn(point))).toMatch(/came to that point/);
      expect(events).toEqual(["pointermove@a"]);
    });

    describe("twice", () => {
      it("should send two clicks, then a double click", async () => {
        document.body.innerHTML = `<button id="b">x</button>`;
        const details: string[] = [];
        for (const name of ["mousedown", "mouseup", "click", "dblclick"]) {
          get("#b").addEventListener(name, (event) =>
            details.push(`${name} ${(event as MouseEvent).detail}`)
          );
        }
        expect(valueOf(await click("#b", { count: 2 })).note).toBeUndefined();
        expect(details).toEqual([
          ...["mousedown 1", "mouseup 1", "click 1"],
          ...["mousedown 2", "mouseup 2", "click 2", "dblclick 2"],
        ]);
      });

      it.each<[string, (link: HTMLAnchorElement) => unknown, RegExp]>([
        ["removes", (link) => link.remove(), /removed that element/],
        [
          "disables",
          (link) => link.setAttribute("aria-disabled", "true"),
          /disabled/,
        ],
        [
          "covers",
          () => {
            cover = get("#y");
          },
          /covered or removed/,
        ],
        [
          "changes the address of",
          // Later, or this click would go there
          (link) =>
            setTimeout(() => {
              link.href = "https://evil.test/";
            }),
          /changed where/,
        ],
        [
          "leaves with",
          () => window.dispatchEvent(new Event("beforeunload")),
          /go to another one/,
        ],
      ])(
        "should stop when the first click %s the element",
        async (_name, change, message) => {
          document.body.innerHTML = `<a id="x" href="#a">x</a><i id="y">y</i>`;
          get("#x").addEventListener("click", () => change(get("#x")));
          const events = recordEvents("mousedown", "click", "dblclick");
          const { note } = valueOf(await click("#x", { count: 2 }));
          expect(note).toMatch(/only one click/);
          expect(note).toMatch(message);
          expect(events).toEqual(["mousedown@x", "click@x"]);
        }
      );

      it("should click what loads a page only once", async () => {
        document.body.innerHTML = `<form action="/f"><button id="b">x</button></form>`;
        const onSubmit = jest.fn((event: Event) => event.preventDefault());
        get("form").addEventListener("submit", onSubmit);
        const { note } = valueOf(await click("#b", { count: 2 }));
        expect(note).toMatch(/only one click.*sends a form/);
        expect(onSubmit).toHaveBeenCalledTimes(1);
      });
    });

    const caretAt = (offsetNode: Node | null, offset: number) => {
      document.caretPositionFromPoint = () =>
        offsetNode && ({ offsetNode, offset } as CaretPosition);
    };
    const selected = () => String(getSelection());
    const text = (selector: string) => get(selector).firstChild as Text;

    describe("in a text", () => {
      beforeEach(() => getSelection()?.removeAllRanges());
      const shift = { modifiers: ["shift"] } as ClickOptions;

      it("should put the caret there, then select up to there with shift", async () => {
        document.body.innerHTML = `<p role="button" id="b">Some text</p>`;
        caretAt(text("#b"), 2);
        await click("#b");
        expect(getSelection()?.focusOffset).toBe(2);
        expect(selected()).toBe("");
        caretAt(text("#b"), 6);
        await click("#b", shift);
        expect(selected()).toBe("me t");
      });

      it("should do the same in a field, both ways", async () => {
        document.body.innerHTML = `<input id="i" value="abcdef"><input id="n" type="number" value="12">`;
        const input = get<HTMLInputElement>("#i");
        const range = () => [
          input.selectionStart,
          input.selectionEnd,
          input.selectionDirection,
        ];
        caretAt(input, 3);
        await click("#i");
        expect(range().slice(0, 2)).toEqual([3, 3]);
        caretAt(input, 1);
        await click("#i", shift);
        expect(range()).toEqual([1, 3, "backward"]);
        caretAt(input, 5);
        await click("#i", shift);
        expect(range()).toEqual([3, 5, "forward"]);
        caretAt(get("#n"), 1);
        expect((await click("#n")).ok).toBe(true);
      });

      it.each([
        [`<button id="b">x</button>`, undefined],
        [`<a id="b" href="#x">x</a>`, undefined],
        [`<p role="button" id="b" style="user-select: none">x</p>`, undefined],
        [`<p role="button" id="b">x</p>`, ["ctrl"]],
      ] as [string, Modifier[] | undefined][])(
        "should keep what is selected for %s %j",
        async (html, modifiers) => {
          document.body.innerHTML = `<p id="p">kept</p>${html}`;
          // That of jsdom moves the selection
          get<HTMLElement>("#b").focus = () => {};
          getSelection()?.selectAllChildren(get("#p"));
          caretAt(text("#b"), 0);
          await click("#b", { modifiers });
          expect(selected()).toBe("kept");
        }
      );

      it.each([
        [0, "L"],
        [1, "'"],
        [4, "été"],
        [5, "été"],
        [6, " "],
        [8, "foo_1"],
      ])(
        "should select the word at %d with two clicks",
        async (offset, word) => {
          document.body.innerHTML = `<p role="button" id="b">L'été  foo_1</p><input id="i" value="L'été  foo_1">`;
          caretAt(text("#b"), offset);
          await click("#b", { count: 2 });
          expect(selected().trim()).toBe(word.trim());
          const input = get<HTMLInputElement>("#i");
          caretAt(input, offset);
          await click("#i", { count: 2 });
          const { value, selectionStart, selectionEnd } = input;
          const inField = value.slice(selectionStart!, selectionEnd!);
          expect(inField.trim()).toBe(word.trim());
        }
      );
    });

    describe("three times", () => {
      beforeEach(() => getSelection()?.removeAllRanges());

      it("should send three clicks and a single double click", async () => {
        document.body.innerHTML = `<p role="button" id="b">Some text</p>`;
        caretAt(text("#b"), 6);
        const seen: string[] = [];
        for (const name of ["mousedown", "mouseup", "click", "dblclick"]) {
          get("#b").addEventListener(name, (event) =>
            seen.push(`${name} ${(event as MouseEvent).detail} ${selected()}`)
          );
        }
        expect(valueOf(await click("#b", { count: 3 })).note).toBeUndefined();
        expect(seen).toEqual([
          ...["mousedown 1 ", "mouseup 1 ", "click 1 "],
          ...["mousedown 2 ", "mouseup 2 text", "click 2 text"],
          ...["dblclick 2 text", "mousedown 3 text"],
          ...["mouseup 3 Some text", "click 3 Some text"],
        ]);
      });

      it.each([
        [
          "a block",
          `<p role="button" id="b"><i>a</i> b <b id="t">c</b> d</p>`,
          "a b c d",
        ],
        [
          "a line",
          `<p role="button" id="b">a<br><b id="t">b</b> c<br>d</p>`,
          "b c",
        ],
        [
          "what is around blocks",
          `<div role="button" id="b">a<p>b</p><b id="t">c</b> d<p>e</p></div>`,
          "c d",
        ],
        [
          "around an inline block",
          `<p role="button" id="b">a <b id="t" style="display: inline-block">b</b> c</p>`,
          "a b c",
        ],
        [
          "a kept line",
          `<pre role="button" id="b" style="white-space: pre">a\n<b id="t">b</b> c\nd</pre>`,
          "b c",
        ],
      ])("should select %s", async (_name, html, wanted) => {
        // jsdom gives another display to these
        document.body.innerHTML = `<style>b, i, br { display: inline }</style>${html}`;
        caretAt(text("#t"), 1);
        await click("#b", { count: 3 });
        expect(selected()).toBe(wanted);
      });

      it("should select in a field: all of it, or a line", async () => {
        document.body.innerHTML = `<input id="i" value="a b"><textarea id="t">a\nb c\nd</textarea>`;
        const [input, area] = [get("#i"), get("#t")] as HTMLInputElement[];
        caretAt(input, 1);
        await click("#i", { count: 3 });
        expect([input.selectionStart, input.selectionEnd]).toEqual([0, 3]);
        caretAt(area, 3);
        await click("#t", { count: 3 });
        expect([area.selectionStart, area.selectionEnd]).toEqual([2, 5]);
      });

      it("should say when nothing is selected", async () => {
        document.body.innerHTML = `<div role="button" id="b"></div>`;
        caretAt(null, 0);
        const { note } = valueOf(await click("#b", { count: 3 }));
        expect(note).toMatch(/no text to select/);
      });

      it("should leave the selection to a page that prevents it", async () => {
        document.body.innerHTML = `<p role="button" id="b">Some text</p>`;
        caretAt(text("#b"), 6);
        get("#b").addEventListener("mousedown", (e) => e.preventDefault());
        expect(valueOf(await click("#b", { count: 3 })).note).toBeUndefined();
        expect(selected()).toBe("");
      });

      it("should stop after the second click when it removes the element", async () => {
        document.body.innerHTML = `<p role="button" id="b">Some text</p>`;
        get("#b").addEventListener("dblclick", () => get("#b").remove());
        const { note } = valueOf(await click("#b", { count: 3 }));
        expect(note).toMatch(/only two clicks: .*removed/);
      });
    });

    describe("with the right button", () => {
      const TYPES = [
        ...["pointerdown", "mousedown", "contextmenu", "pointerup"],
        ...["mouseup", "click", "auxclick"],
      ];

      it("should ask for the menu of the page, without a click", async () => {
        document.body.innerHTML = `<a id="x" href="mailto:a@b.c">x</a>`;
        const buttons: number[] = [];
        get("#x").addEventListener("contextmenu", (event) =>
          buttons.push((event as MouseEvent).button)
        );
        const events = recordEvents(...TYPES);
        const right = { button: "right" } as const;

        const found = agent().inspectTarget({
          ...{ expectedOrigin, target: { ref: refOf("#x") } },
          ...right,
        });
        expect(valueOf(found).targetUrl).toBeUndefined();
        const { note } = valueOf(await click("#x", right));
        expect(note).toMatch(/Firefox's own menu does not open/);
        expect(events).toEqual(
          TYPES.filter((name) => name !== "click").map((name) => `${name}@x`)
        );
        expect(buttons).toEqual([2]);

        get("#x").addEventListener("contextmenu", (event) =>
          event.preventDefault()
        );
        expect(valueOf(await click("#x", right)).note).toBeUndefined();
      });

      it("should refuse to click twice", async () => {
        document.body.innerHTML = `<button id="b">x</button>`;
        const events = recordEvents(...TYPES);
        expect(
          errorOf(await click("#b", { button: "right", count: 2 }))
        ).toMatch(/Only the left button/);
        expect(events).toEqual([]);
      });
    });

    it("should tell which field keeps a form from being sent", async () => {
      document.body.innerHTML = `<form><input id="q" required aria-label="Name"><button>Send</button></form>`;
      const events = recordEvents("submit");

      expect(valueOf(await click("button")).note).toMatch(
        /does not send the form.*textbox "Name"/
      );
      expect(events).toEqual([]);
    });
  });

  it("should leave the pointer on an element", () => {
    document.body.innerHTML = `<button id="a">x</button><button id="b">y</button>`;
    const hover = (selector: string) =>
      valueOf(
        agent().hover({ expectedOrigin, target: { ref: refOf(selector) } })
      );
    hover("#a");
    const events = recordEvents(
      ...["pointerover", "pointerout", "pointermove", "pointerdown"],
      ...["mouseenter", "mouseleave", "mousemove", "mousedown", "click"]
    );
    expect(hover("#b").element).toMatch(/^button "y"/);
    expect(events).toEqual([
      ...["pointerout@a", "pointerover@b", "pointermove@b"],
      ...["mouseleave@a", "mouseenter@b", "mousemove@b"],
    ]);
  });

  describe("with modifiers", () => {
    it("should tell the page, for that click only", async () => {
      document.body.innerHTML = `<button>x</button>`;
      const seen: string[] = [];
      for (const type of ["pointerdown", "mousedown", "mouseup", "click"]) {
        get("button").addEventListener(type, (event) => {
          const { ctrlKey, shiftKey, altKey, metaKey } = event as MouseEvent;
          seen.push([type, ctrlKey, shiftKey, altKey, metaKey].join());
        });
      }
      await click("button", { modifiers: ["ctrl", "alt"] });
      expect(seen).toEqual([
        "pointerdown,true,false,true,false",
        "mousedown,true,false,true,false",
        "mouseup,true,false,true,false",
        "click,true,false,true,false",
      ]);
      seen.length = 0;
      await click("button");
      expect(seen.join()).not.toContain("true");
    });

    it.each<[string, Modifier[], boolean | undefined]>([
      [`<a href="https://a.test/">x</a>`, [], undefined],
      [`<a href="https://a.test/">x</a>`, ["ctrl"], true],
      [`<a href="https://a.test/">x</a>`, ["meta"], true],
      [`<a href="https://a.test/">x</a>`, ["shift"], false],
      [`<a href="https://a.test/">x</a>`, ["alt"], undefined],
      [`<a href="https://a.test/">x</a>`, ["ctrl", "alt"], undefined],
      [`<a href="https://a.test/" target="_BLANK">x</a>`, [], false],
      [`<a href="https://a.test/" target="_top">x</a>`, [], undefined],
      [`<base target="_blank"><a href="https://a.test/">x</a>`, [], false],
      [`<a href="https://a.test/" data-taken>x</a>`, ["ctrl"], undefined],
      [`<a href="#here" target="_blank">x</a>`, [], undefined],
      [`<a href="https://a.test/" target="other">x</a>`, [], false],
    ])(
      "should tell the tab that %s opens with %j",
      async (html, modifiers, isBackground) => {
        document.body.innerHTML = html;
        get("a").addEventListener("click", (event) => {
          // jsdom does not navigate
          if (get("a").hasAttribute("data-taken")) {
            event.preventDefault();
          }
        });
        const { newTab } = valueOf(await click("a", { modifiers }));
        expect(newTab).toEqual(
          isBackground === undefined
            ? undefined
            : {
                url: "https://a.test/",
                isBackground,
                hasName: html.includes("other"),
                from: document.URL,
                isIsolated: false,
                hidesReferrer: false,
              }
        );
      }
    );
  });

  describe("the styles of :hover", () => {
    const MENU = `<ul id="m"><li id="i">x</li></ul><p id="p">y</p>`;
    const hover = (selector: string) =>
      valueOf(agent().hover({ expectedOrigin, target: pointOf(selector) }));
    // What has the attribute, whose name is given by a rule that follows it
    const attributeIn = (selector: string) =>
      /\[(data-h\d+)\]/.exec(selector)?.[1] as string;
    const rulesOf = (id: string) =>
      Array.from(
        get<HTMLStyleElement>(`#${id}`).sheet?.cssRules ?? []
      ) as CSSStyleRule[];
    const pointedIds = (root: ParentNode, attribute: string) =>
      Array.from(root.querySelectorAll(`[${attribute}]`), ({ id }) => id);
    // The menus that styles open, which jsdom does not lay out
    const follow = `<style id="s">#m:hover { color: red }</style>`;

    it("should follow the pointer up to the root of the page", () => {
      document.body.innerHTML = follow + MENU;
      const { body, documentElement } = document;
      hover("#i");
      const [{ selectorText }] = rulesOf("s");
      const attribute = attributeIn(selectorText);
      expect(selectorText).toBe(`#m:is(:hover, [${attribute}])`);
      expect(pointedIds(body, attribute)).toEqual(["m", "i"]);
      expect(documentElement.hasAttribute(attribute)).toBe(true);

      hover("#p");
      expect(pointedIds(body, attribute)).toEqual(["p"]);
      expect(rulesOf("s")[0].selectorText).toBe(selectorText);
    });

    it("should change nothing before the pointer moves", async () => {
      document.body.innerHTML = `${follow}${MENU}<button id="b" disabled>x</button>`;
      const before = document.documentElement.outerHTML;
      let fresh = {} as typeof import("../page-mouse");
      jest.isolateModules(() => {
        fresh = require("../page-mouse");
      });
      fresh.followPage();
      expect(() => fresh.locate({ x: 5, y: -1 })).toThrow(/out of the visible/);
      expect(document.documentElement.outerHTML).toBe(before);
      expect(rulesOf("s")[0].selectorText).toBe("#m:hover");
      fresh.movePointer(pointOf("#i"));
      expect(rulesOf("s")[0].selectorText).toMatch(/\[data-h/);
    });

    it("should change the rules in their place, wherever they are", () => {
      document.body.innerHTML = `<style id="s">a:hover { top: 0 } b { top: 0 } @media print { @supports (top: 0) { c:hover { top: 0 } } } d:hover { top: 0 }</style>${MENU}`;
      hover("#i");
      const [first, second, group, last] = rulesOf("s");
      const attribute = attributeIn(first.selectorText);
      const either = `:is(:hover, [${attribute}])`;
      expect(second.selectorText).toBe("b");
      expect(last.selectorText).toBe(`d${either}`);
      const [supports] = Array.from(group.cssRules) as CSSStyleRule[];
      const [inner] = Array.from(supports.cssRules) as CSSStyleRule[];
      expect(inner.selectorText).toBe(`c${either}`);
    });

    it("should change the rules added since", () => {
      document.body.innerHTML = MENU;
      const { ref } = hover("#i");
      document.body.insertAdjacentHTML("beforeend", follow);
      valueOf(agent().describeElement({ expectedOrigin, ref }));
      expect(rulesOf("s")[0].selectorText).toMatch(/\[data-h/);
    });

    it("should go through closed shadow roots", () => {
      document.body.innerHTML = `${follow}<div id="host"><b id="l">x</b></div>`;
      const root = get("#host").attachShadow({ mode: "closed" });
      root.innerHTML = `<section id="around"><slot id="slot"></slot></section><i id="other"></i>`;
      const { sheet } = get<HTMLStyleElement>("#s");
      Object.assign(root, {
        adoptedStyleSheets: [sheet],
        elementFromPoint: () => null,
      });
      const inDocument = jest
        .spyOn(document, "styleSheets", "get")
        .mockReturnValue([] as unknown as StyleSheetList);
      hover("#l");
      inDocument.mockRestore();
      const attribute = attributeIn(rulesOf("s")[0].selectorText);
      expect(pointedIds(root, attribute)).toEqual(["around", "slot"]);
      expect(pointedIds(document.body, attribute)).toEqual(["host", "l"]);
    });

    it("should also apply to the field of a label", () => {
      document.body.innerHTML = `${follow}<label id="l" for="f">x</label><p id="around"><input id="f"></p>`;
      hover("#l");
      const attribute = attributeIn(rulesOf("s")[0].selectorText);
      expect(pointedIds(document.body, attribute)).toEqual(["l", "f"]);
    });

    it("should leave the content of an editor as it is", () => {
      document.body.innerHTML = `${follow}<div id="e"><p id="t">x</p></div>`;
      for (const selector of ["#e", "#t"]) {
        // jsdom has none of this
        Object.assign(get(selector), { isContentEditable: true });
      }
      hover("#t");
      const attribute = attributeIn(rulesOf("s")[0].selectorText);
      expect(pointedIds(document.body, attribute)).toEqual(["e"]);
    });

    it("should go to what replaces the element under the pointer", () => {
      document.body.innerHTML = follow + MENU;
      hover("#i");
      const attribute = attributeIn(rulesOf("s")[0].selectorText);
      get("#m").innerHTML = `<li id="new">x</li>`;
      agent().readPage({ expectedOrigin, filter: "all", maxLength: 1000 });
      expect(pointedIds(document.body, attribute)).toEqual(["m", "new"]);
    });

    it("should let the pointer go under what it opened", async () => {
      document.body.innerHTML = `${follow}${MENU}<button id="b">x</button>`;
      hover("#i");
      const attribute = attributeIn(rulesOf("s")[0].selectorText);
      // A menu that covers the button as long as the pointer is there
      const { elementFromPoint } = document;
      document.elementFromPoint = (x, y) =>
        get("#m").hasAttribute(attribute)
          ? get("#i")
          : elementFromPoint.call(document, x, y);
      try {
        const events = recordEvents("click");
        valueOf(await click("#b"));
        expect(events).toEqual(["click@b"]);
        hover("#i");
        cover = get("#p");
        expect(errorOf(await click("#b"))).toMatch(/covered by another one/);
        expect(pointedIds(document.body, attribute)).toEqual(["m", "i"]);
      } finally {
        document.elementFromPoint = elementFromPoint;
      }
    });

    it("should not lift an element over what covers it", async () => {
      document.body.innerHTML = `<style id="s">#b:hover { z-index: 9 }</style>${MENU}<button id="b">x</button>`;
      hover("#i");
      const attribute = attributeIn(rulesOf("s")[0].selectorText);
      const { elementFromPoint } = document;
      document.elementFromPoint = () =>
        get(get("#b").hasAttribute(attribute) ? "#b" : "#p");
      try {
        const events = recordEvents("click");
        expect(errorOf(await click("#b"))).toMatch(/covered by another one/);
        expect(events).toEqual([]);
        expect(pointedIds(document.body, attribute)).toEqual(["m", "i"]);
      } finally {
        document.elementFromPoint = elementFromPoint;
      }
    });

    it("should tell what came under the pointer", () => {
      document.body.innerHTML = `${follow}${MENU}`;
      get("#i").addEventListener("mouseenter", () => {
        cover = get("#p");
      });
      const events = recordEvents("mouseover");
      expect(hover("#i").note).toMatch(/^Under the pointer, there is now/);
      expect(events).toEqual(["mouseover@i", "mouseover@p"]);
      const attribute = attributeIn(rulesOf("s")[0].selectorText);
      expect(pointedIds(document.body, attribute)).toEqual(["p"]);
    });

    it("should go to what comes there when the button of the mouse goes up", async () => {
      document.body.innerHTML = `${follow}${MENU}<button id="b">x</button>`;
      get("#b").addEventListener("mouseup", () => {
        cover = get("#p");
      });
      valueOf(await click("#b"));
      const attribute = attributeIn(rulesOf("s")[0].selectorText);
      expect(pointedIds(document.body, attribute)).toEqual(["p"]);
    });

    it("should give the style sheets that cannot be read", () => {
      document.body.innerHTML = `${follow}${MENU}`;
      const { sheet } = get<HTMLStyleElement>("#s");
      const unread = {
        href: "https://cdn.test/a.css",
        media: { mediaText: "print" },
        disabled: false,
        get cssRules() {
          throw new DOMException("No", "SecurityError");
        },
      };
      const loading = {
        ...{ href: "https://cdn.test/b.css", media: { mediaText: "" } },
        get cssRules() {
          throw new DOMException("No", "InvalidAccessError");
        },
      };
      const own = jest
        .spyOn(document, "styleSheets", "get")
        .mockReturnValue([unread, loading, sheet] as any);
      try {
        const { unreadStyles } = hover("#i");
        expect(unreadStyles).toEqual({
          attribute: attributeIn(rulesOf("s")[0].selectorText),
          sheets: [
            {
              url: "https://cdn.test/a.css",
              conditions: ["@media print"],
              isInShadowRoot: false,
            },
          ],
        });
      } finally {
        own.mockRestore();
      }
      expect(hover("#i").unreadStyles).toBeUndefined();
    });
  });

  describe("dragging", () => {
    const drag = (from: string, to: string) =>
      agent().drag({
        expectedOrigin,
        from: { ref: refOf(from) },
        to: { ref: refOf(to) },
      });
    const MOUSE = ["mousedown", "mouseup", "click", "dragstart"];

    it("should move the mouse with its button down", async () => {
      document.body.innerHTML = `<div id="a" role="note">A</div><div id="b" role="note">B</div>`;
      const events = recordEvents(...MOUSE);
      const buttons: number[] = [];
      get("#b").addEventListener("mousemove", (event) =>
        buttons.push((event as MouseEvent).buttons)
      );

      const { element, note } = valueOf(await drag("#a", "#b"));
      expect(element).toMatch(/^note \[ref=/);
      expect(note).toMatch(/released over note/);
      expect(events).toEqual(["mousedown@a", "mouseup@b", "click@"]);
      expect(buttons.length).toBeGreaterThan(1);
      expect(new Set(buttons)).toEqual(new Set([1]));
    });

    it("should end at the point given, even when what is there moves along", async () => {
      document.body.innerHTML = `<div id="a" role="note">A</div>`;
      const panel = get("#a");
      const from = pointOf("#a");
      const at = { x: 0, y: 0 };
      const { top } = panel.getBoundingClientRect();
      panel.getBoundingClientRect = () =>
        ({ left: at.x, top: top + at.y, width: 10, height: 10 }) as DOMRect;
      const seen: MouseEvent[] = [];
      const follow = (event: Event) => {
        const { type, clientX, clientY } = event as MouseEvent;
        if (seen.length > 0 || type === "mousedown") {
          seen.push(event as MouseEvent);
          Object.assign(at, { x: clientX - from.x, y: clientY - from.y });
        }
      };
      const { signal } = recorders[recorders.push(new AbortController()) - 1];
      for (const type of ["mousedown", "mousemove", "mouseup"]) {
        window.addEventListener(type, follow, { signal });
      }

      const to = { x: from.x + 60, y: from.y + 1 };
      cover = panel;
      valueOf(await agent().drag({ expectedOrigin, from, to }));
      expect(at).toEqual({ x: 60, y: 1 });
      expect(seen.at(-1)?.type).toBe("mouseup");
      const sum = (name: "movementX" | "movementY") =>
        seen.reduce((total, event) => total + (event[name] ?? 0), 0);
      expect([sum("movementX"), sum("movementY")]).toEqual([60, 1]);
    });

    it("should not click what holds both ends", async () => {
      document.body.innerHTML = `<button id="x" onclick=""><i id="a" role="note">A</i><i id="b" role="note">B</i></button>`;
      const events = recordEvents(...MOUSE);
      valueOf(await drag("#a", "#b"));
      expect(events).toEqual(["mousedown@a", "mouseup@b"]);
    });

    it.each([
      [
        `<input type="range" id="a"><b id="b" role="note">x</b>`,
        /type-in-page-element/,
      ],
      [
        `<b id="a" role="note">x</b><input type="file" id="b">`,
        /upload-page-files/,
      ],
      [`<b id="a" role="note">x</b><iframe id="b"></iframe>`, /another page/],
      [
        `<button id="a" disabled>x</button><b id="b" role="note">x</b>`,
        /^That element is disabled/,
      ],
    ])("should refuse %s", async (html, message) => {
      document.body.innerHTML = html;
      const events = recordEvents(...MOUSE);
      expect(errorOf(await drag("#a", "#b"))).toMatch(message);
      expect(events).toEqual([]);
    });

    describe("what the page makes draggable", () => {
      const TYPES = ["mouseup", "click", "dragstart", "drop", "dragend"];
      let effects: string[];

      beforeEach(() => {
        document.body.innerHTML = `<div id="a" draggable="true" role="note">A</div><div id="b" role="note">B</div>`;
        effects = [];
        // jsdom does not reflect the attribute
        Object.assign(get("#a"), { draggable: true });
        get("#a").addEventListener("dragstart", (event) => {
          const transfer = (event as DragEvent).dataTransfer as DataTransfer;
          transfer.setData("text/plain", "card 1");
          transfer.effectAllowed = "move";
        });
        get("#a").addEventListener("dragend", (event) =>
          effects.push((event as DragEvent).dataTransfer?.dropEffect ?? "")
        );
      });
      const acceptWith = (effect: DataTransfer["dropEffect"]) =>
        get("#b").addEventListener("dragover", (event) => {
          event.preventDefault();
          const transfer = (event as DragEvent).dataTransfer as DataTransfer;
          transfer.dropEffect = effect;
          transfer.setData("text/plain", "changed");
        });

      it("should drop its data where the page accepts it", async () => {
        acceptWith("move");
        let dropped = "";
        get("#b").addEventListener("drop", (event) => {
          dropped = (event as DragEvent).dataTransfer?.getData(
            "text/plain"
          ) as string;
        });
        const events = recordEvents(...TYPES);

        const { note } = valueOf(await drag("#a", "#b"));
        expect(note).toMatch(/dropped on note/);
        expect(events).toEqual(["dragstart@a", "drop@b", "dragend@a"]);
        expect(dropped).toBe("card 1");
        expect(effects).toEqual(["move"]);
      });

      it.each([
        ["does not accept it", undefined],
        ["wants another effect", "copy"],
      ] as const)(
        "should drop nothing where the page %s",
        async (_name, effect) => {
          if (effect) {
            acceptWith(effect);
          }
          const events = recordEvents(...TYPES);
          const { note } = valueOf(await drag("#a", "#b"));
          expect(note).toMatch(/nothing was dropped/);
          expect(events).toEqual(["dragstart@a", "dragend@a"]);
          expect(effects).toEqual(["none"]);
        }
      );

      it("should use the mouse when the page prevents the drag", async () => {
        get("#a").addEventListener("dragstart", (event) =>
          event.preventDefault()
        );
        const events = recordEvents(...TYPES);
        valueOf(await drag("#a", "#b"));
        expect(events).toEqual(["dragstart@a", "mouseup@b", "click@"]);
      });
    });
  });

  describe("giving files", () => {
    const file = (name: string, type = "", text = "abc") => ({
      ...{ name, type, lastModified: 1_700_000_000_000 },
      data: btoa(text),
    });
    const upload = (selector: string, ...files: ReturnType<typeof file>[]) =>
      agent().upload({ ...target(selector), files });
    const namesIn = (selector: string) =>
      Array.from(
        get<HTMLInputElement>(selector).files ?? [],
        ({ name, size, type, lastModified }) =>
          `${name} ${size} ${type} ${lastModified}`
      );

    it.each([
      [`<input type="file" id="f">`, "#f"],
      [`<input type="file" id="f" style="display: none">`, "#f"],
      [
        `<input type="file" id="f" hidden><label id="l" for="f">x</label>`,
        "#l",
      ],
    ])("should put them in %s", async (html, selector) => {
      document.body.innerHTML = html;
      const events = recordEvents("click", "input", "change");
      const { note } = valueOf(
        await upload(selector, file("a.txt", "text/plain"))
      );
      expect(note).toBe(`The field holds "a.txt" (3 bytes, "text/plain").`);
      expect(namesIn("#f")).toEqual(["a.txt 3 text/plain 1700000000000"]);
      expect(events).toEqual(["input@f", "change@f"]);
    });

    it.each([
      ["", ["a.txt", "b.txt"], /single file/],
      ["disabled", ["a.txt"], /disabled/],
      ["webkitdirectory", ["a.txt"], /whole folder/],
      [`accept=".png, image/*"`, ["a.txt"], /"a.txt".*"\.png, image\/\*"/],
      [`accept=".png" multiple`, ["a.png", "a.txt"], /"a.txt"/],
    ])("should refuse in a field with %j the files %j", async (...test) => {
      const [attributes, names, message] = test;
      document.body.innerHTML = `<input type="file" id="f" ${attributes}>`;
      const input = get<HTMLInputElement>("#f");
      input.webkitdirectory = attributes === "webkitdirectory";
      const events = recordEvents("input", "change");
      const files = names.map((name) => file(name, "text/plain"));

      expect(errorOf(agent().checkUpload({ ...target("#f"), files }))).toMatch(
        message
      );
      expect(errorOf(await upload("#f", ...files))).toMatch(message);
      expect([namesIn("#f"), events]).toEqual([[], []]);
    });

    it("should follow what the field accepts", async () => {
      document.body.innerHTML = `<input type="file" id="f" accept=".TXT, image/*,application/pdf" multiple>`;
      const files = [
        file("a.txt"),
        file("b", "image/png"),
        file("c", "application/pdf"),
      ];
      valueOf(await upload("#f", ...files));
      expect(namesIn("#f")).toHaveLength(3);
    });

    it("should tell when the page empties the field", async () => {
      document.body.innerHTML = `<input type="file" id="f">`;
      get("#f").addEventListener("change", () => {
        get<HTMLInputElement>("#f").files = [] as unknown as FileList;
      });
      expect(valueOf(await upload("#f", file("a.txt"))).note).toMatch(
        /does not hold them any more/
      );
    });

    it("should drop them where the page accepts files", async () => {
      document.body.innerHTML = `<div id="z" role="button">Drop here</div>`;
      const seen: string[] = [];
      for (const name of ["dragover", "drop"]) {
        get("#z").addEventListener(name, (event) => {
          event.preventDefault();
          const { files } = (event as DragEvent).dataTransfer as DataTransfer;
          seen.push(`${name} ${files[0].name} ${files[0].size}`);
        });
      }
      const { note } = valueOf(await upload("#z", file("a.txt")));
      expect(note).toMatch(/"a.txt" \(3 bytes\) dropped on button/);
      // The page does not learn the names before
      expect(new Set(seen)).toEqual(new Set(["dragover  0", "drop a.txt 3"]));
    });

    it("should refuse where the page takes no files", async () => {
      document.body.innerHTML = `<div id="z" role="button">x</div>`;
      const events = recordEvents("drop");
      expect(errorOf(await upload("#z", file("a.txt")))).toMatch(
        /takes no files there/
      );
      expect(events).toEqual([]);
    });
  });

  describe("typing", () => {
    it("should replace or complete a text, with the events of a field", () => {
      document.body.innerHTML = `<input id="i" value="old">`;
      const events = recordEvents("focusin", "beforeinput", "input", "change");

      expect(valueOf(type("#i", "Ada")).element).toContain('value="Ada"');
      expect(events).toEqual([
        "focusin@i",
        "beforeinput@i",
        "input@i",
        "change@i",
      ]);
      expect(
        valueOf(type("#i", " L.", { mode: "append" })).note
      ).toBeUndefined();
      expect(get<HTMLInputElement>("#i").value).toBe("Ada L.");
    });

    it("should type nothing when the page prevents it", () => {
      document.body.innerHTML = `<input id="i" value="old">`;
      get("#i").addEventListener("beforeinput", (event) =>
        event.preventDefault()
      );
      const events = recordEvents("input", "change");

      expect(valueOf(type("#i", "new")).note).toMatch(/not hold.*"old"/);
      expect(events).toEqual([]);
    });

    it("should tell what the field holds when it is not the text", () => {
      document.body.innerHTML = `<input id="i" maxlength="3"><textarea></textarea>`;
      expect(valueOf(type("#i", "abcdef")).note).toMatch(
        /longer than the 3 characters.*"abc"/
      );
      get("textarea").addEventListener("input", () => {
        get<HTMLTextAreaElement>("textarea").value = "\n[ref=a-1]";
      });
      expect(valueOf(type("textarea", "x")).note).toContain(
        `"\\n\\u005bref=a-1]"`
      );
    });

    it.each([
      [`<input type="date" id="x">`, "31/12/2026", /YYYY-MM-DD/],
      [`<input type="number" id="x">`, "1,5", /point for the decimals/],
      [`<input type="color" id="x">`, "red", /#rrggbb/],
      [`<input id="x">`, "a\nb", /without line breaks/],
      [`<input id="x" readonly>`, "a", /read-only/],
      [`<input id="x" type="checkbox">`, "a", /not a field to type in/],
      [`<select id="x"></select>`, "a", /select-page-options/],
      [`<input id="x" type="file">`, "a", /upload-page-files/],
      [`<input id="x" type="password">`, "a", /ask the user to fill it/],
      [`<input id="x" autocomplete="cc-number">`, "a", /ask the user to fill/],
    ])("should refuse in %s the text %j", (html, text, message) => {
      document.body.innerHTML = html;
      const events = recordEvents("beforeinput", "input");
      expect(errorOf(type("#x", text))).toMatch(message);
      expect(events).toEqual([]);
    });

    it.each([
      ["date", "2025-01-01", "2025-02-02"],
      ["time", "10:00", "11:00"],
      ["number", "5", "-3"],
      ["color", "#112233", "#445566"],
      ["range", "5", "-3"],
    ])(
      "should not lose the value of a %s field by adding to it",
      (kind, value, text) => {
        document.body.innerHTML = `<input type="${kind}" id="x" value="${value}">`;
        const events = recordEvents("beforeinput", "input", "change");
        expect(errorOf(type("#x", text, { mode: "append" }))).toMatch(
          /Nothing was typed.*"replace"/
        );
        expect(get<HTMLInputElement>("#x").value).toBe(value);
        expect(events).toEqual([]);
      }
    );

    it("should add to a field with a format when the result has it", () => {
      document.body.innerHTML = `<input type="number" id="n" value="5"><input type="date" id="d">`;
      valueOf(type("#n", ".5", { mode: "append" }));
      valueOf(type("#d", "2025-01-01", { mode: "append" }));
      expect(get<HTMLInputElement>("#n").value).toBe("5.5");
      expect(get<HTMLInputElement>("#d").value).toBe("2025-01-01");
    });

    it("should refuse a field that becomes a password field with the focus", () => {
      document.body.innerHTML = `<input id="i">`;
      get("#i").addEventListener("focus", () => {
        get<HTMLInputElement>("#i").type = "password";
      });
      expect(errorOf(type("#i", "a"))).toMatch(/ask the user to fill it/);
      expect(get<HTMLInputElement>("#i").value).toBe("");
    });

    it("should fill a secret field when allowed, without its content in the answer", () => {
      document.body.innerHTML = `<input type="password" id="i" maxlength="4">`;
      // As "show password" buttons do
      get("#i").addEventListener("input", () => {
        get<HTMLInputElement>("#i").type = "text";
      });
      const answer = valueOf(type("#i", "s3cret", { allowSecretFields: true }));

      expect(get<HTMLInputElement>("#i").value).toBe("s3cr");
      expect(answer.note).toMatch(/Its content is hidden/);
      expect(JSON.stringify(answer)).not.toContain("s3c");
    });
  });

  describe("typing at the caret", () => {
    const insert = (selector: string, text: string) =>
      type(selector, text, { mode: "insert" });

    it.each([
      ["in place of the selection", 4, 7, "one 2 three", 5],
      ["at the caret", 3, 3, "one2 two three", 4],
    ])("should write %s", (_, start, end, value, caret) => {
      document.body.innerHTML = `<input value="one two three">`;
      const input = get<HTMLInputElement>("input");
      input.focus();
      input.setSelectionRange(start, end);
      const caretAtInput: (number | null)[] = [];
      input.addEventListener("input", () =>
        caretAtInput.push(input.selectionStart)
      );
      expect(valueOf(insert("input", "2")).note).toBeUndefined();
      expect(input.value).toBe(value);
      expect(caretAtInput).toEqual([caret]);
      expect(input.selectionEnd).toBe(caret);
    });

    it("should keep what follows when the text is too long", () => {
      document.body.innerHTML = `<input maxlength="6" value="abcd">`;
      const input = get<HTMLInputElement>("input");
      input.focus();
      input.setSelectionRange(0, 1);
      expect(valueOf(insert("input", "12345")).note).toMatch(/longer than/);
      expect(input.value).toBe("123bcd");
    });

    it("should refuse without a caret in the field", () => {
      document.body.innerHTML = `<input value="a"><input type="email" value="b">`;
      expect(errorOf(insert("input", "x"))).toMatch(/caret is not in/);
      get<HTMLElement>("[type=email]").focus();
      expect(errorOf(insert("[type=email]", "x"))).toMatch(/does not tell/);
      expect(get<HTMLInputElement>("input").value).toBe("a");
    });
  });

  describe("lists of choices", () => {
    beforeEach(() => {
      document.body.innerHTML = `
        <select id="s"><option value="1">One<option value="2">Two  words<option disabled>Three<option value="a">Same<option value="b">Same</select>
        <select id="m" multiple><option selected>A<option>B<option>C</select>`;
    });
    const selected = (selector: string) =>
      Array.from(
        get<HTMLSelectElement>(selector).selectedOptions,
        ({ value }) => value
      );

    it("should choose by label, then by value", () => {
      const events = recordEvents("input", "change");
      expect(valueOf(select("#s", "Two words")).element).toContain(
        'value="Two words"'
      );
      expect(selected("#s")).toEqual(["2"]);
      expect(events).toEqual(["input@s", "change@s"]);

      valueOf(select("#s", "1"));
      expect(selected("#s")).toEqual(["1"]);
      expect(valueOf(select("#s", "One")).note).toMatch(/nothing changed/);
      expect(events).toHaveLength(4);
    });

    it("should replace the choices of a multiple list", () => {
      valueOf(select("#m", "B", "C"));
      expect(selected("#m")).toEqual(["B", "C"]);
    });

    it("should refuse the lists of payment details, unless allowed", () => {
      get("#s").setAttribute("autocomplete", "cc-exp-month");
      const events = recordEvents("input", "change", "focusin");
      expect(errorOf(select("#s", "One"))).toMatch(/ask the user/);
      expect(errorOf(select("#s", "Two words"))).toMatch(/ask the user/);
      expect(events).toEqual([]);

      const choose = (option: string) =>
        valueOf(
          agent().selectOptions({
            ...target("#s"),
            options: [option],
            allowSecretFields: true,
          })
        );
      // Nothing tells that it was selected already
      expect(choose("One").note).toBeUndefined();
      expect(choose("Two words").note).toBeUndefined();
      expect(selected("#s")).toEqual(["2"]);
    });

    it.each([
      ["#s", ["Four"], /No option "Four".*options=\["One", "Two words"/],
      ["#s", ["Three"], /disabled/],
      ["#s", ["Same"], /Several options.*"a", "b"/],
      ["#s", ["One", "Two words"], /exactly one/],
      ["#m", ["B", "Z"], /No option "Z"/],
    ])("should change nothing in %s for %j", (selector, options, message) => {
      const before = selected(selector);
      const events = recordEvents("input", "change");
      expect(errorOf(select(selector, ...options))).toMatch(message);
      expect(selected(selector)).toEqual(before);
      expect(events).toEqual([]);
    });
  });

  describe("keys", () => {
    const press = async (
      keys: string,
      selector?: string,
      { repeat = 1, allowSecretFields = false } = {}
    ) => {
      const options = {
        expectedOrigin,
        ref: selector && refOf(selector),
        press: pressOf(keys, repeat),
      };
      const found = agent().inspectTarget(options);
      return found.ok
        ? agent().pressKey({
            ...options,
            allowSecretFields,
            expectedTargetUrl: found.value.targetUrl,
          })
        : found;
    };

    it("should press a key on the focused element by default", async () => {
      document.body.innerHTML = `<input id="i">`;
      get<HTMLElement>("#i").focus();
      const events = recordEvents("keydown", "keypress", "keyup");
      expect(valueOf(await press("ArrowDown")).element).toMatch(
        /^textbox .*focused/
      );
      expect(events).toEqual(["keydown@i", "keyup@i"]);
    });

    it("should activate buttons and boxes once", async () => {
      document.body.innerHTML = `<button id="b">x</button><input type="checkbox" id="c">`;
      const events = recordEvents("keypress", "keyup", "click");
      await press("Enter", "#b");
      await press("Space", "#c");
      expect(events).toEqual([
        ...["keypress@b", "click@b", "keyup@b"],
        ...["keypress@c", "keyup@c", "click@c"],
      ]);
      expect(get<HTMLInputElement>("#c").checked).toBe(true);
    });

    it("should do nothing more when the page prevents the key", async () => {
      document.body.innerHTML = `<button id="b">x</button>`;
      get("#b").addEventListener("keydown", (event) => event.preventDefault());
      const events = recordEvents("keypress", "click");
      await press("Enter", "#b");
      await press("Space", "#b");
      expect(events).toEqual([]);
    });

    it("should not activate what gets the focus during the key", async () => {
      document.body.innerHTML = `<button id="a">x</button><button id="b">y</button>`;
      get("#a").addEventListener("keypress", () =>
        get<HTMLElement>("#b").focus()
      );
      const events = recordEvents("keyup", "click");
      await press("Space", "#a");
      expect(events).toEqual(["keyup@b"]);
    });

    it("should send a form by its default button", async () => {
      document.body.innerHTML = `<form action="/f"><input id="i"><button id="b">Go</button></form>`;
      get("form").addEventListener("submit", (event) => event.preventDefault());
      const events = recordEvents("click", "submit");
      valueOf(await press("Enter", "#i"));
      expect(events).toEqual(["click@b", "submit@"]);
    });

    it("should hold the modifiers around the key", async () => {
      document.body.innerHTML = `<button id="b">x</button>`;
      const keys: string[] = [];
      for (const name of ["keydown", "keypress", "keyup"]) {
        get("#b").addEventListener(name, (event) => {
          const { key, code, keyCode, ctrlKey, shiftKey } =
            event as KeyboardEvent;
          const held = [ctrlKey && "ctrl", shiftKey && "shift"];
          keys.push(
            [name, key, code, keyCode, ...held.filter(Boolean)].join(" ")
          );
        });
      }
      valueOf(await press("ctrl+shift+k", "#b"));
      expect(keys).toEqual([
        "keydown Control ControlLeft 17 ctrl",
        "keydown Shift ShiftLeft 16 ctrl shift",
        "keydown K KeyK 75 ctrl shift",
        "keyup K KeyK 75 ctrl shift",
        "keyup Shift ShiftLeft 16 ctrl",
        "keyup Control ControlLeft 17",
      ]);
      keys.length = 0;
      // Shift comes with the character
      valueOf(await press("?", "#b"));
      expect(keys.slice(1, 4)).toEqual([
        "keydown ? Slash 191 shift",
        "keypress ? Slash 63 shift",
        "keyup ? Slash 191 shift",
      ]);
    });

    it.each([
      ["ctrl+K", "k", false],
      ["meta+K", "k", false],
      ["ctrl+shift+k", "K", true],
      ["ctrl+shift+K", "K", true],
      ["K", "K", true],
    ])("should press %s as %s, shift: %s", async (keys, key, shiftKey) => {
      document.body.innerHTML = `<button id="b">x</button>`;
      const seen: KeyboardEvent[] = [];
      get("#b").addEventListener("keyup", (event) =>
        seen.push(event as KeyboardEvent)
      );
      valueOf(await press(keys, "#b"));
      expect(seen[0]).toMatchObject({ key, shiftKey });
    });

    it("should go past the disabled items of a menu, without choosing them", async () => {
      document.body.innerHTML = `<div role="menu"><p id="a" role="menuitem" tabindex="0">x</p>
        <p id="b" role="menuitem" tabindex="-1" aria-disabled="true">y</p><p id="c" role="menuitem" tabindex="-1">z</p></div>`;
      get("div").addEventListener("keydown", (event) => {
        if ((event as KeyboardEvent).key === "ArrowDown") {
          const next = (event.target as Element).nextElementSibling;
          (next as HTMLElement | null)?.focus();
        }
      });
      valueOf(await press("ArrowDown", "#a"));
      const events = recordEvents("keydown");
      for (const key of ["Enter", "Space"]) {
        expect(errorOf(await press(key))).toMatch(/is disabled/);
      }
      expect(events).toEqual([]);
      expect(errorOf(await press("ArrowDown", "#b"))).toBeUndefined();
      expect(document.activeElement?.id).toBe("c");
      expect(errorOf(await press("ArrowDown", "#b"))).toMatch(/is disabled/);
    });

    describe("with Escape", () => {
      // Opens or closes as Firefox does, which jsdom does not
      const open = (selector: string, close: string, closes = true) => {
        const layer = get(selector);
        layer.toggleAttribute("data-open", true);
        Object.assign(layer, {
          popover: layer.getAttribute("popover"),
          [close]: () => layer.toggleAttribute("data-open", !closes),
        });
      };
      const openIds = () =>
        Array.from(document.querySelectorAll("[data-open]")).map(
          ({ id }) => id
        );

      it("should close the popover, then the dialog that has the focus", async () => {
        document.body.innerHTML = `<dialog id="d"><input id="i"></dialog><dialog id="under"></dialog>
          <div id="p" popover="auto"></div><div id="m" popover="manual"></div>`;
        open("#d", "requestClose");
        open("#under", "requestClose");
        open("#p", "hidePopover");
        open("#m", "hidePopover");
        get<HTMLElement>("#i").focus();
        expect(valueOf(await press("Escape")).note).toMatch(/^It closed/);
        expect(openIds()).toEqual(["d", "under", "m"]);
        expect(valueOf(await press("Escape")).note).toMatch(
          /^It closed dialog/
        );
        expect(openIds()).toEqual(["under", "m"]);
      });

      it("should close nothing when the page prevents it", async () => {
        document.body.innerHTML = `<dialog id="d" open><input id="i"></dialog>`;
        open("#d", "requestClose", false);
        expect(valueOf(await press("Escape", "#i")).note).toMatch(
          /^The page keeps this open: dialog/
        );
        open("#d", "requestClose");
        get("#d").setAttribute("closedby", "none");
        expect(valueOf(await press("Escape", "#i")).note).toMatch(/keeps/);
        get("#d").removeAttribute("closedby");
        get("#i").addEventListener("keydown", (event) =>
          event.preventDefault()
        );
        expect(valueOf(await press("Escape", "#i")).note).toBeUndefined();
        expect(openIds()).toEqual(["d"]);
      });
    });

    it.each(["ab", "", " ", "Foo", "\n"])(
      "should refuse the key %j",
      async (key) => {
        document.body.innerHTML = `<button id="b">x</button>`;
        const options = { ...target("#b"), press: { ...pressOf("a"), key } };
        expect(errorOf(agent().inspectTarget(options))).toMatch(/neither/);
      }
    );

    it("should only give ctrl+Enter to the page", async () => {
      document.body.innerHTML = `<form action="/f"><input id="i"></form>`;
      const events = recordEvents("keydown", "submit");
      valueOf(await press("ctrl+Enter", "#i"));
      expect(events).toEqual(["keydown@i", "keydown@i"]);
    });

    it("should repeat a key until the focus is lost", async () => {
      document.body.innerHTML = `<button id="b">x</button><button id="c">y</button>`;
      const onClick = jest.fn();
      get("#b").addEventListener("click", onClick);
      valueOf(await press("Enter", "#b", { repeat: 3 }));
      expect(onClick).toHaveBeenCalledTimes(3);

      get("#c").addEventListener("click", () => get("#c").remove());
      const { note } = valueOf(await press("Enter", "#c", { repeat: 5 }));
      expect(note).toMatch(/Stopped after 1 of 5 times/);
    });

    it("should stop repeating when the page leaves", async () => {
      document.body.innerHTML = `<button id="b">x</button>`;
      const events = recordEvents("keydown");
      get("#b").addEventListener("keydown", () =>
        window.dispatchEvent(new Event("beforeunload"))
      );
      const { note } = valueOf(await press("j", "#b", { repeat: 5 }));
      expect(note).toMatch(/Stopped after 1 of 5 times/);
      expect(events).toEqual(["keydown@b"]);
    });

    it("should move the focus with Tab, in the order of a browser", async () => {
      document.body.innerHTML = `
        <a id="last">x</a><input id="b"><button id="no" disabled>x</button>
        <button id="hidden" style="display: none">x</button><p id="minus" tabindex="-1">x</p>
        <input type="radio" name="r" id="r1"><input type="radio" name="r" id="r2" checked>
        <div inert><button id="inert">x</button></div>
        <div id="host"></div><button id="c">x</button><button id="first" tabindex="1">x</button>`;
      const shadow = get("#host").attachShadow({ mode: "open" });
      shadow.innerHTML = `<button id="s">x</button>`;
      const focusedId = () =>
        (document.activeElement?.shadowRoot?.activeElement ??
          document.activeElement)!.id;

      const order: string[] = [];
      let answer = await press("Tab");
      while (answer.ok && !/left the page/.test(answer.value.note ?? "")) {
        order.push(focusedId());
        expect(answer.value.element).toMatch(/focused/);
        answer = await press("Tab");
      }
      expect(order).toEqual(["first", "b", "r2", "s", "c"]);

      valueOf(await press("shift+Tab", "#c"));
      expect(focusedId()).toBe("s");
      valueOf(await press("shift+Tab", undefined, { repeat: 2 }));
      expect(focusedId()).toBe("b");
    });

    it("should leave the focus when the page prevents Tab", async () => {
      document.body.innerHTML = `<input id="a"><input id="b">`;
      get("#a").addEventListener("keydown", (event) => event.preventDefault());
      valueOf(await press("Tab", "#a"));
      expect(document.activeElement?.id).toBe("a");
    });

    describe("in a text field", () => {
      const field = () => get<HTMLInputElement>("#i");
      const place = (...selection: [number, number]) =>
        field().setSelectionRange(...selection);

      beforeEach(() => {
        document.body.innerHTML = `<input id="i" value="one two">`;
        jest.mocked(document.execCommand).mockClear();
      });

      it.each([
        ["Backspace", [3, 3], "on two"],
        ["Delete", [3, 3], "onetwo"],
        ["Backspace", [0, 4], "two"],
        ["ctrl+Backspace", [7, 7], "one "],
        ["ctrl+Delete", [0, 0], " two"],
      ] as [string, [number, number], string][])(
        "should delete with %s from %j",
        async (keys, selection, value) => {
          field().focus();
          place(...selection);
          valueOf(await press(keys));
          expect(field().value).toBe(value);
        }
      );

      it.each([
        ["ArrowLeft", [3, 3], [2, 2]],
        ["ArrowRight", [3, 5], [5, 5]],
        ["shift+ArrowRight", [3, 3], [3, 4]],
        ["ctrl+ArrowLeft", [6, 6], [4, 4]],
        ["shift+ctrl+ArrowRight", [0, 0], [0, 3]],
        ["Home", [3, 3], [0, 0]],
        ["shift+End", [3, 3], [3, 7]],
        ["ctrl+a", [3, 3], [0, 7]],
        ["meta+a", [3, 3], [0, 7]],
      ] as [string, [number, number], [number, number]][])(
        "should move the caret with %s from %j",
        async (keys, selection, expected) => {
          field().focus();
          place(...selection);
          valueOf(await press(keys));
          const { selectionStart, selectionEnd, value } = field();
          expect([selectionStart, selectionEnd]).toEqual(expected);
          expect(value).toBe("one two");
        }
      );

      // As recorded with real keys in Firefox, from the seventh position
      it.each([
        ["ltr", "שלום עולם טוב", "ArrowRight", [5, 5]],
        ["ltr", "שלום עולם טוב", "ArrowLeft", [7, 7]],
        ["ltr", "שלום עולם טוב", "ctrl+ArrowRight", [5, 5]],
        ["ltr", "שלום עולם טוב", "shift+ArrowRight", [6, 7]],
        ["rtl", "שלום עולם טוב", "ArrowRight", [5, 5]],
        ["rtl", "שלום עולם טוב", "shift+ArrowRight", [6, 7]],
        ["rtl", "שלום עולם טוב", "shift+ArrowLeft", [5, 6]],
        ["rtl", "hello big world", "ArrowRight", [7, 7]],
        ["rtl", "hello big world", "ctrl+ArrowRight", [9, 9]],
        ["rtl", "hello big world", "shift+ArrowLeft", [5, 6]],
      ] as [string, string, string, [number, number]][])(
        "should follow the direction of the text, in a field that is %s, holds %j, with %s",
        async (direction, text, keys, expected) => {
          field().style.direction = direction;
          field().value = text;
          field().focus();
          place(6, 6);
          const { note } = valueOf(await press(keys));
          expect([field().selectionStart, field().selectionEnd]).toEqual(
            expected
          );
          expect(note).not.toMatch(/both directions/);
        }
      );

      it.each([
        ["shift+ArrowRight", ["extend", "forward", "character"]],
        ["ArrowRight", ["move", "right", "character"]],
        ["ctrl+shift+ArrowLeft", ["extend", "left", "word"]],
      ])("should move by %s in an editor", async (keys, expected) => {
        document.body.innerHTML = `<div id="i" contenteditable tabindex="0">x</div>`;
        // jsdom has none of this
        Object.assign(get("#i"), { isContentEditable: true });
        const modify = jest.fn();
        Object.assign(getSelection() as Selection, { modify });
        valueOf(await press(keys, "#i"));
        expect(modify).toHaveBeenCalledWith(...expected);
      });

      it("should tell when the text goes in both directions", async () => {
        field().value = "abc שלום def";
        const { note } = valueOf(await press("ArrowRight", "#i"));
        expect(note).toMatch(/goes in both directions/);
        const { note: atEnd } = valueOf(await press("End", "#i"));
        expect(atEnd).not.toMatch(/both directions/);
      });

      it("should tell that the page deletes by itself", async () => {
        jest
          .mocked(document.execCommand)
          .mockImplementationOnce(() =>
            sendTrusted(
              get("#i"),
              new Event("beforeinput", { bubbles: true, cancelable: true })
            )
          );
        const stop = (event: Event) => event.preventDefault();
        field().addEventListener("beforeinput", stop);
        const { note } = valueOf(await press("Backspace", "#i"));
        expect(note).toMatch(/^The page does the deletion.*read the element/);

        place(0, 0);
        const { note: atStart } = valueOf(await press("Backspace"));
        expect(atStart).toMatch(/^Nothing was deleted: the caret is at/);
      });

      describe("the type of a deletion", () => {
        let seen: string[];
        const inputEvent = (type: string, inputType: string) =>
          new InputEvent(type, { bubbles: true, cancelable: true, inputType });
        // As Firefox does for a command of the extension
        const deleteWithEvents = (command: string) => {
          const inputType =
            command === "delete"
              ? "deleteContentBackward"
              : "deleteContentForward";
          for (const type of ["beforeinput", "input"]) {
            sendTrusted(field(), inputEvent(type, inputType));
          }
          return true;
        };
        const record = (event: Event) => {
          seen.push(`${event.type} ${(event as InputEvent).inputType}`);
        };

        beforeEach(() => {
          seen = [];
          field().addEventListener("beforeinput", record);
          field().addEventListener("input", record);
          field().focus();
          jest
            .mocked(document.execCommand)
            .mockImplementationOnce(deleteWithEvents);
        });

        // As recorded with real keys in Firefox
        it.each([
          ["Backspace", [4, 4], "deleteContentBackward"],
          ["ctrl+Backspace", [4, 4], "deleteWordBackward"],
          ["ctrl+Delete", [4, 4], "deleteWordForward"],
          ["ctrl+Backspace", [0, 4], "deleteContentBackward"],
          ["ctrl+Delete", [0, 4], "deleteContentForward"],
        ] as [string, [number, number], string][])(
          "should be with %s from %j the one of the real key",
          async (keys, selection, inputType) => {
            place(...selection);
            valueOf(await press(keys));
            expect(seen).toEqual([
              `beforeinput ${inputType}`,
              `input ${inputType}`,
            ]);
          }
        );

        it("should not change on the other events of the page", async () => {
          field().addEventListener(
            "beforeinput",
            () => {
              // A command that the page runs, then an event that it makes
              sendTrusted(field(), inputEvent("input", "insertText"));
              field().dispatchEvent(inputEvent("beforeinput", "insertText"));
            },
            { once: true }
          );
          place(4, 4);
          valueOf(await press("ctrl+Backspace"));
          expect(seen).toEqual([
            "beforeinput deleteWordBackward",
            "input insertText",
            "beforeinput insertText",
            "input deleteWordBackward",
          ]);

          seen = [];
          sendTrusted(field(), inputEvent("input", "deleteContentBackward"));
          expect(seen).toEqual(["input deleteContentBackward"]);
        });
      });

      it.each([
        ["one 👩‍💻 two", "ctrl+ArrowRight", "3 9 13"],
        ["one 👩‍💻 two", "ctrl+ArrowLeft", "10 4 0"],
        ["a . . b--c", "ctrl+ArrowRight", "1 4 9 10"],
        ["a . . b--c", "ctrl+ArrowLeft", "9 6 3 0"],
      ])("should go by word in %j with %s", async (text, keys, stops) => {
        field().value = text;
        const start = keys.endsWith("Left") ? text.length : 0;
        field().focus();
        place(start, start);
        const found = [];
        for (let last = -1; last !== field().selectionStart; ) {
          last = field().selectionStart as number;
          found.push(last);
          valueOf(await press(keys));
        }
        expect(found.slice(1).join(" ")).toBe(stops);
      });

      it("should keep the column through a shorter line", async () => {
        document.body.innerHTML = `<textarea id="i">first\n\nsecond</textarea>`;
        field().focus();
        place(4, 4);
        valueOf(await press("ArrowDown", undefined, { repeat: 2 }));
        expect(field().selectionStart).toBe("first\n\nseco".length);
      });

      it("should write nothing for a character", async () => {
        const events = recordEvents("keypress", "input");
        const { note } = valueOf(await press("x", "#i"));
        expect(note).toMatch(/nothing was written.*type-in-page-element/);
        expect(events).toEqual(["keypress@i"]);
        expect(field().value).toBe("one two");
      });

      it.each([
        ["readonly", "", /read-only/],
        ["type", "password", /ask the user to fill it/],
        ["autocomplete", "cc-number", /ask the user to fill it/],
      ])(
        "should not delete with %s=%j, nor tell the page",
        async (name, value, message) => {
          field().setAttribute(name, value);
          const events = recordEvents("keydown", "focusin");
          expect(errorOf(await press("Backspace", "#i"))).toMatch(message);
          expect(events).toEqual([]);
          expect(document.execCommand).not.toHaveBeenCalled();
        }
      );

      it("should not delete in what becomes a secret field", async () => {
        field().addEventListener("keydown", () => {
          field().type = "password";
        });
        expect(errorOf(await press("Backspace", "#i"))).toMatch(/ask the user/);
        expect(document.execCommand).not.toHaveBeenCalled();
      });

      it("should tell nothing about a secret when allowed", async () => {
        field().type = "password";
        valueOf(await press("End", "#i"));
        const options = { allowSecretFields: true };
        const answer = valueOf(await press("Backspace", "#i", options));
        expect(field().value).toBe("one tw");
        expect(JSON.stringify(answer)).not.toContain("one");
        const moved = valueOf(await press("ArrowLeft", "#i"));
        expect(moved.note).toBeUndefined();
      });
    });

    it("should choose with the arrows", async () => {
      document.body.innerHTML = `<input type="radio" name="r" id="a" checked><input type="radio" name="r" disabled><input type="radio" name="r" id="b">
        <select id="s"><option>1<option disabled>2<option>3</select><input type="number" id="n" value="5" step="2" min="1"><input type="range" id="g" value="50">`;
      const events = recordEvents("click", "input", "change");
      const { element } = valueOf(await press("ArrowDown", "#a"));
      expect(element).toMatch(/^radio.* focused checked/);
      expect(document.activeElement?.id).toBe("b");
      expect(events).toEqual(["click@b", "input@b", "change@b"]);

      const valueAfter = async (keys: string, selector: string) => {
        valueOf(await press(keys, selector));
        return get<HTMLInputElement>(selector).value;
      };
      expect(await valueAfter("ArrowDown", "#s")).toBe("3");
      expect(await valueAfter("Home", "#s")).toBe("1");
      expect(await valueAfter("ctrl+ArrowRight", "#s")).toBe("3");
      expect(await valueAfter("ArrowLeft", "#s")).toBe("1");
      expect(await valueAfter("ArrowUp", "#n")).toBe("7");
      expect(await valueAfter("ArrowLeft", "#g")).toBe("49");
      expect(await valueAfter("End", "#g")).toBe("100");
    });

    it("should refuse the choices of payment details, unless allowed", async () => {
      document.body.innerHTML = `<select id="s" autocomplete="cc-exp-month"><option>1<option>2</select>`;
      const events = recordEvents("keydown", "change");
      expect(errorOf(await press("ArrowDown", "#s"))).toMatch(/ask the user/);
      expect(events).toEqual([]);
      valueOf(await press("ArrowDown", "#s", { allowSecretFields: true }));
      expect(get<HTMLSelectElement>("#s").value).toBe("2");
    });

    it("should refuse a file field", async () => {
      document.body.innerHTML = `<input type="file" id="f">`;
      expect(errorOf(await press("Space", "#f"))).toMatch(/upload-page-files/);
    });

    it("should refuse an element that does not take the focus", async () => {
      document.body.innerHTML = `<h1>Title</h1>`;
      expect(errorOf(await press("Enter", "h1"))).toMatch(
        /does not take the focus/
      );
    });
  });

  it("should describe an element again, as long as it is in the page", async () => {
    document.body.innerHTML = `<button aria-expanded="false">Menu</button>`;
    const button = get("button");
    const { ref, element } = valueOf(await click("button"));
    expect(element).toMatch(/collapsed$/);

    button.setAttribute("aria-expanded", "true");
    const describeAgain = () =>
      agent().describeElement({ expectedOrigin, ref });
    expect(valueOf(describeAgain()).element).toMatch(/expanded$/);
    button.remove();
    expect(valueOf(describeAgain())).toEqual({});
  });

  describe("frames", () => {
    const { getFrameId } = mockBrowser.runtime;
    const FRAME_ID = 40;
    const isInner = (target: unknown) =>
      target instanceof Element && target.id === "frame";

    beforeEach(() => {
      document.body.innerHTML = `<iframe id="frame" src="https://pay.test/a"></iframe><h2 id="title">x</h2>`;
      // Shown at half its size
      Object.defineProperties(get("#frame"), {
        offsetWidth: { value: 2 * LINE_HEIGHT },
        offsetHeight: { value: 2 * LINE_HEIGHT },
        clientLeft: { value: 1 },
        clientTop: { value: 1 },
      });
      getFrameId.mockImplementation((target) =>
        isInner(target) ? FRAME_ID : 0
      );
    });
    afterEach(() => {
      getFrameId.mockImplementation(() => 0);
    });

    const find = (selector: string) => agent().findFrame(target(selector));
    const place = (...points: { x: number; y: number }[]) =>
      agent().placeFrame({ expectedOrigin, frameId: FRAME_ID, points });

    it("should find what an element holds", () => {
      const found = { frameId: FRAME_ID, url: "https://pay.test/a" };
      expect(valueOf(find("#frame"))).toEqual(found);
      get("#frame").setAttribute("srcdoc", "x");
      expect(valueOf(find("#frame"))).toEqual({ frameId: FRAME_ID });
      expect(valueOf(find("#title"))).toBeUndefined();
    });

    it("should not act on them from the outside, but say how to", async () => {
      expect(errorOf(await click("#frame"))).toMatch(
        /holds another page.*read-page-elements.*\[ref=/
      );
    });

    it("should place their points in the page", () => {
      find("#frame");
      const frame = get<HTMLElement>("#frame");
      const { top } = frame.getBoundingClientRect();
      frame.style.padding = "3px";
      expect(valueOf(place({ x: 2, y: 4 }))).toEqual({
        points: [{ x: 3, y: top + 4 }],
        forbidden: [],
      });
    });

    it("should find the page that a point is in, and where", () => {
      const frame = get<HTMLElement>("#frame");
      const { top } = frame.getBoundingClientRect();
      Object.defineProperties(frame, {
        clientWidth: { value: 2 * LINE_HEIGHT - 2 },
        clientHeight: { value: 2 * LINE_HEIGHT - 2 },
      });
      frame.style.padding = "3px";
      const at = (x: number, y: number) =>
        agent().frameAt({ expectedOrigin, x, y });
      cover = frame;
      expect(valueOf(at(3, top + 4))).toEqual({
        frameId: FRAME_ID,
        url: "https://pay.test/a",
        point: { x: 2, y: 4 },
      });
      // For placeFrame(), which only knows those that were asked for
      expect(valueOf(place({ x: 2, y: 4 }))).toMatchObject({ points: [{}] });
      expect(valueOf(at(1, top + 4))).toBeUndefined();
      cover = get("#title");
      expect(valueOf(at(3, top + 4))).toBeUndefined();
      cover = frame;
      const turns = { rotate: "3deg", scale: "-1 1", offsetPath: "ray(1deg)" };
      const { getComputedStyle: native } = window;
      for (const [name, value] of Object.entries(turns)) {
        // jsdom only knows some of them
        window.getComputedStyle = (element) => {
          const style = native(element);
          return element === document.body
            ? new Proxy(style, {
                get: (_, key) =>
                  key === name ? value : Reflect.get(style, key, style),
              })
            : style;
        };
        expect(errorOf(at(3, top + 4))).toMatch(/turned.*\[ref=/);
        expect(errorOf(place({ x: 2, y: 4 }))).toMatch(/turned/);
        expect(valueOf(place())).toMatchObject({ points: [] });
      }
      window.getComputedStyle = native;
    });

    it.each([
      ["allow-scripts", ["popups", "forms"]],
      ["allow-popups allow-scripts", ["popups", "forms"]],
      ["allow-popups allow-popups-to-escape-sandbox", ["forms"]],
      ["allow-forms allow-popups allow-popups-to-escape-sandbox", []],
    ])("should tell what sandbox=%j forbids", (sandbox, forbidden) => {
      const frame = get("#frame");
      find("#frame");
      frame.setAttribute("sandbox", sandbox);
      // jsdom does not have it
      Object.assign(frame, {
        sandbox: {
          contains: (name: string) => sandbox.split(" ").includes(name),
        },
      });
      expect(valueOf(place())).toMatchObject({ forbidden });
    });

    it("should tell what stands in the way", () => {
      find("#frame");
      expect(valueOf(place({ x: 1, y: -500 }))).toMatchObject({
        obstacle: expect.stringMatching(/out of the visible part/),
      });
      cover = get("#title");
      expect(valueOf(place({ x: 1, y: 1 }))).toMatchObject({
        obstacle: expect.stringMatching(/covered there/),
      });
      get("#frame").setAttribute("inert", "");
      expect(errorOf(place())).toMatch(/inert/);
      get("#frame").removeAttribute("inert");
      get<HTMLElement>("#frame").style.display = "none";
      expect(errorOf(place())).toMatch(/not visible/);
      get("#frame").remove();
      expect(errorOf(place())).toMatch(/no longer has that frame/);
    });
  });

  describe("scrolling", () => {
    // Height of what they show and of what they hold
    const layOut = (element: Element, height: number, content: number) => {
      const size = { clientHeight: height, scrollHeight: content };
      for (const [name, value] of Object.entries(size)) {
        Object.defineProperty(element, name, { value, configurable: true });
      }
      element.scrollBy = jest.fn((options) => {
        element.scrollTop += (options as ScrollToOptions).top ?? 0;
      }) as typeof element.scrollBy;
    };
    const root = document.documentElement;
    const { body } = document;
    // jsdom does not compute them from "overflow"
    const setOverflow = (ofRoot: string, ofBody: string) => {
      Object.assign(root.style, { overflowX: ofRoot, overflowY: ofRoot });
      Object.assign(body.style, { overflowX: ofBody, overflowY: ofBody });
    };

    beforeEach(() => {
      layOut(root, 100, 100);
      layOut(body, 100, 1000);
    });
    afterEach(() => {
      for (const element of [root, body]) {
        element.removeAttribute("style");
        element.scrollTop = 0;
        for (const name of ["clientHeight", "scrollHeight", "scrollBy"]) {
          Reflect.deleteProperty(element, name);
        }
      }
    });

    it("should not let Firefox scroll a text area back to its caret", async () => {
      document.body.innerHTML = `<textarea style="overflow-y: visible">x</textarea>`;
      const area = get<HTMLTextAreaElement>("textarea");
      layOut(area, 50, 500);
      const { focus } = HTMLElement.prototype;
      area.focus = (options) => {
        focus.call(area, options);
        if (!options?.preventScroll) {
          setTimeout(() => {
            area.scrollTop = 0;
          });
        }
      };
      const scrolled = jest.mocked(Element.prototype.scrollIntoView);
      scrolled.mockClear();
      await agent().pressKey({
        ...target("textarea"),
        press: pressOf("PageDown"),
        allowSecretFields: false,
      });
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(document.activeElement).toBe(area);
      expect(area.scrollTop).toBeGreaterThan(0);
      expect(scrolled.mock.contexts).toEqual([area]);
    });

    it("should scroll a text area with PageDown", async () => {
      document.body.innerHTML = `<textarea style="overflow-y: visible">x</textarea><input value="x">`;
      const area = get<HTMLTextAreaElement>("textarea");
      layOut(area, 50, 500);
      const press = (selector: string) =>
        agent().pressKey({
          ...target(selector),
          press: pressOf("PageDown"),
          allowSecretFields: false,
        });
      expect(valueOf(await press("textarea")).note).toMatch(
        /scrolls textbox .* of 450 pixels\. The caret stays/
      );
      expect(area.scrollTop).toBeGreaterThan(0);
      // Firefox does nothing there
      expect(valueOf(await press("input")).note).toBeUndefined();
    });

    it("should scroll the body when it is what scrolls the page", () => {
      setOverflow("hidden", "auto");
      body.innerHTML = `<button>x</button>`;
      const options = {
        expectedOrigin,
        direction: "down",
        amount: 200,
      } as const;

      expect(valueOf(agent().scroll(options))).toEqual({
        ...{ scrollX: 0, maxScrollX: 0 },
        ...{ scrollY: 200, maxScrollY: 900 },
      });
      const { ref } = target("button");
      expect(valueOf(agent().scroll({ ...options, ref }))).toMatchObject({
        scrollY: 400,
      });
      expect(valueOf(agent().scroll({ expectedOrigin, ref }))).toMatchObject({
        scrollY: 400,
        maxScrollY: 900,
      });
    });

    it("should scroll the window when it has the overflow of the body", () => {
      layOut(root, 100, 1000);
      setOverflow("visible", "auto");
      valueOf(agent().scroll({ expectedOrigin, direction: "down" }));
      expect(root.scrollBy).toHaveBeenCalled();
      expect(body.scrollBy).not.toHaveBeenCalled();
    });

    it("should scroll to the content of an element without a box", () => {
      body.innerHTML = `<div id="x" role="link" aria-label="Card" style="display: contents"><p>Card</p></div>`;
      const options = target("#x");
      const card = get("#x");
      card.checkVisibility = () => false;
      card.getClientRects = () => [] as unknown as DOMRectList;
      const scrolled = jest.mocked(Element.prototype.scrollIntoView);
      scrolled.mockClear();

      valueOf(agent().scroll(options));
      expect(scrolled.mock.contexts).toEqual([get("p")]);

      get<HTMLElement>("p").style.display = "none";
      expect(errorOf(agent().scroll(options))).toMatch(/not visible/);
    });
  });
});
