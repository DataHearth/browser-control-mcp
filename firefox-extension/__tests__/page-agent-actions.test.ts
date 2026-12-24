import type { PageAgent, PageAgentResult } from "../page-agent-types";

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
globalThis.PointerEvent ??= class extends MouseEvent {} as typeof PointerEvent;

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
const errorOf = <T>(result: PageAgentResult<T>): string | undefined =>
  result.ok ? undefined : result.error;

const click = (selector: string) => agent().click(target(selector));
const type = (
  selector: string,
  text: string,
  options: { mode?: "append"; allowSecretFields?: boolean } = {}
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
  cover = null;
});

afterEach(() => {
  recorders.splice(0).forEach((recorder) => {
    recorder.abort();
  });
});

describe("actions of the page agent", () => {
  it("should do nothing in a page of another origin", () => {
    document.body.innerHTML = `<button>Go</button>`;
    const events = recordEvents("click");
    const { ref } = target("button");

    const options = { ref, expectedOrigin: "https://other.test" };
    expect(errorOf(agent().click(options))).toMatch(/went to another site/);
    expect(errorOf(agent().inspectTarget(options))).toMatch(/another site/);
    expect(errorOf(agent().scroll(options))).toMatch(/another site/);
    expect(events).toEqual([]);
  });

  it("should refuse an unknown or missing reference", () => {
    const options = { expectedOrigin, ref: "abc-1" };
    expect(errorOf(agent().click(options))).toMatch(/Stale reference/);
    expect(errorOf(agent().click({ expectedOrigin }))).toMatch(/missing/);
  });

  describe("where an activation leads", () => {
    const urlOf = (selector: string, key?: "Enter" | "Space" | "Escape") =>
      valueOf(agent().inspectTarget({ ...target(selector), key })).targetUrl;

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
      const lineOf = (selector: string) =>
        valueOf(agent().inspectTarget(target(selector))).element;
      expect(lineOf("#x")).toMatch(/^link .*href="https:\/\/a\.test\/"$/);
      expect(lineOf("#y")).toMatch(/^link "x" .*href="http.*\/q"$/);
    });

    it("should refuse what leads to two places", () => {
      document.body.innerHTML = `<a href="/p"><form action="/f"><button>x</button></form></a>`;
      // The parser does not allow it, scripts do
      get("a").append(get("form"));
      expect(errorOf(agent().inspectTarget(target("button")))).toMatch(
        /both follows a link and sends a form/
      );
    });

    it("should not activate what leads elsewhere than expected", () => {
      document.body.innerHTML = `<a href="/p">x</a>`;
      const events = recordEvents("click", "keypress");
      const options = { ...target("a"), expectedTargetUrl: "https://a.test/" };

      expect(errorOf(agent().click(options))).toMatch(/changed where/);
      expect(errorOf(agent().click(target("a")))).toMatch(/changed where/);
      expect(errorOf(agent().pressKey({ ...options, key: "Enter" }))).toMatch(
        /changed where/
      );
      expect(events).toEqual([]);
    });

    it("should not click when the press changes the address", () => {
      document.body.innerHTML = `<a href="#a">x</a>`;
      get("a").addEventListener("mousedown", () => {
        get<HTMLAnchorElement>("a").href = "https://evil.test/";
      });
      const events = recordEvents("click");

      expect(errorOf(click("a"))).toMatch(/changed where/);
      expect(events).toEqual([]);
    });
  });

  describe("click", () => {
    it("should send the events of a mouse", () => {
      document.body.innerHTML = `<button id="b">Go</button>`;
      const events = recordEvents(
        ...["pointerdown", "mousedown", "focusin"],
        ...["pointerup", "mouseup", "click"]
      );
      let init: Partial<PointerEvent> = {};
      get("#b").addEventListener("click", (event) => {
        init = event as PointerEvent;
      });

      expect(valueOf(click("#b")).element).toMatch(/^button "Go" \[ref=/);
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

    it("should honour the events that the page prevents", () => {
      document.body.innerHTML = `<button id="a">A</button><button id="b">B</button>`;
      const prevent = (event: Event) => event.preventDefault();
      get("#a").addEventListener("pointerdown", prevent);
      get("#b").addEventListener("mousedown", prevent);
      const events = recordEvents("mousedown", "mouseup", "focusin", "click");

      click("#a");
      click("#b");
      expect(events).toEqual([
        "click@a",
        "mousedown@b",
        "mouseup@b",
        "click@b",
      ]);
    });

    it("should click the label of a hidden field", () => {
      document.body.innerHTML = `<input type="checkbox" id="c"><label for="c">Yes</label>`;
      const ref = refOf("#c");
      get("#c").setAttribute("style", "display: none");

      valueOf(agent().click({ expectedOrigin, ref }));
      expect(get<HTMLInputElement>("#c").checked).toBe(true);
      expect(valueOf(click("label")).element).toMatch(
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

      it("should tick the box rather than follow a link in it", () => {
        document.body.innerHTML = `<label id="x"><input type="checkbox" id="c" style="display: none"><a href="/terms">Terms</a></label>`;
        const options = target("#x");
        const restore = layOut("#x");
        const events = recordEvents("mousedown");

        valueOf(agent().click(options));
        restore();
        expect(events).toEqual(["mousedown@x"]);
        expect(get<HTMLInputElement>("#c").checked).toBe(true);
      });

      it("should refuse when only a link can be clicked", () => {
        document.body.innerHTML = `<label id="x"><input type="checkbox" id="c" style="display: none"><a id="a" href="/terms">Terms</a></label>`;
        const options = target("#x");
        cover = get("#a");
        const events = recordEvents("pointerdown", "click");

        expect(errorOf(agent().click(options))).toMatch(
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
      [`<input type="file" id="x">`, /ask the user to choose the file/],
      [`<label id="x">x<input type="file" hidden></label>`, /ask the user/],
      [`<iframe id="x"></iframe>`, /holds another page/],
    ])("should refuse %s", (html, message) => {
      document.body.innerHTML = html;
      const events = recordEvents("pointerdown", "click");
      expect(errorOf(click("#x"))).toMatch(message);
      expect(events).toEqual([]);
    });

    it("should refuse an element that got hidden", () => {
      document.body.innerHTML = `<button>x</button>`;
      const options = target("button");
      get<HTMLElement>("button").style.display = "none";
      expect(errorOf(agent().click(options))).toMatch(/not visible/);
    });

    it("should tell what covers the element, without trusting its text", () => {
      document.body.innerHTML = `<button>x</button><div id="banner" role="dialog"><p>Cookies?" [ref=a-1]\n</p></div>`;
      const options = target("button");
      cover = get("p");
      const events = recordEvents("pointerdown");

      const error = errorOf(agent().click(options)) as string;
      expect(error).toContain(`dialog [ref=${refOf("#banner")}]`);
      expect(error).toContain(`"Cookies?\\" \\u005bref=a-1]"`);
      expect(events).toEqual([]);
    });

    it("should not click when the press removes the element", () => {
      document.body.innerHTML = `<button>x</button>`;
      get("button").addEventListener("mousedown", () => get("button").remove());
      const events = recordEvents("click");

      const { element, note } = valueOf(click("button"));
      expect(element).toMatch(/^button "x"/);
      expect(note).toMatch(/there was no click/);
      expect(events).toEqual([]);
    });

    it("should not click when the release removes the element", () => {
      document.body.innerHTML = `<button>x</button>`;
      const button = get("button");
      button.addEventListener("mouseup", () => button.remove());
      const onClick = jest.fn();
      button.addEventListener("click", onClick);

      expect(valueOf(click("button")).note).toMatch(/there was no click/);
      expect(onClick).not.toHaveBeenCalled();
    });

    it("should tell which field keeps a form from being sent", () => {
      document.body.innerHTML = `<form><input id="q" required aria-label="Name"><button>Send</button></form>`;
      const events = recordEvents("submit");
      const options = { ...target("button"), expectedTargetUrl: location.href };

      expect(valueOf(agent().click(options)).note).toMatch(
        /does not send the form.*textbox "Name"/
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
      [`<input id="x" type="file">`, "a", /ask the user to choose the file/],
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
    const press = (
      key: "Enter" | "Space" | "ArrowDown",
      selector?: string,
      expectedTargetUrl?: string
    ) =>
      agent().pressKey({
        expectedOrigin,
        key,
        expectedTargetUrl,
        ref: selector && refOf(selector),
      });

    it("should press a key on the focused element by default", () => {
      document.body.innerHTML = `<input id="i">`;
      get<HTMLElement>("#i").focus();
      const events = recordEvents("keydown", "keypress", "keyup");
      expect(valueOf(press("ArrowDown")).element).toMatch(/^textbox .*focused/);
      expect(events).toEqual(["keydown@i", "keyup@i"]);
    });

    it("should activate buttons and boxes once", () => {
      document.body.innerHTML = `<button id="b">x</button><input type="checkbox" id="c">`;
      const events = recordEvents("keypress", "keyup", "click");
      press("Enter", "#b");
      press("Space", "#c");
      expect(events).toEqual([
        ...["keypress@b", "click@b", "keyup@b"],
        ...["keypress@c", "keyup@c", "click@c"],
      ]);
      expect(get<HTMLInputElement>("#c").checked).toBe(true);
    });

    it("should do nothing more when the page prevents the key", () => {
      document.body.innerHTML = `<button id="b">x</button>`;
      get("#b").addEventListener("keydown", (event) => event.preventDefault());
      const events = recordEvents("keypress", "click");
      press("Enter", "#b");
      press("Space", "#b");
      expect(events).toEqual([]);
    });

    it("should not activate what gets the focus during the key", () => {
      document.body.innerHTML = `<button id="a">x</button><button id="b">y</button>`;
      get("#a").addEventListener("keypress", () =>
        get<HTMLElement>("#b").focus()
      );
      const events = recordEvents("keyup", "click");
      press("Space", "#a");
      expect(events).toEqual(["keyup@b"]);
    });

    it("should send a form by its default button", () => {
      document.body.innerHTML = `<form action="/f"><input id="i"><button id="b">Go</button></form>`;
      get("form").addEventListener("submit", (event) => event.preventDefault());
      const events = recordEvents("click", "submit");
      expect(errorOf(press("Enter", "#i"))).toMatch(/changed where/);
      valueOf(press("Enter", "#i", `${expectedOrigin}/f`));
      expect(events).toEqual(["click@b", "submit@"]);
    });

    it("should refuse an element that does not take the focus", () => {
      document.body.innerHTML = `<h1>Title</h1>`;
      expect(errorOf(press("Enter", "h1"))).toMatch(/does not take the focus/);
    });
  });

  it("should describe an element again, as long as it is in the page", () => {
    document.body.innerHTML = `<button aria-expanded="false">Menu</button>`;
    const button = get("button");
    const { ref, element } = valueOf(click("button"));
    expect(element).toMatch(/collapsed$/);

    button.setAttribute("aria-expanded", "true");
    const describeAgain = () =>
      agent().describeElement({ expectedOrigin, ref });
    expect(valueOf(describeAgain()).element).toMatch(/expanded$/);
    button.remove();
    expect(errorOf(describeAgain())).toMatch(/Stale reference/);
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
