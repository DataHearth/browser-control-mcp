/**
 * Drags for the page agent: with the events of the HTML drag and drop when the page or Firefox
 * makes the source draggable, else with those of a mouse whose button is down.
 *
 * Libraries put off a part of their work to a timer or to the next frame, hence the pauses.
 */
import type { ActionResult, MouseTarget, Point } from "./page-agent-types";
import { withoutAttribute } from "./page-hover";
import {
  createMouseInit,
  createPointerEvent,
  elementAt,
  type Located,
  locate,
  movePointer,
  type Press,
  press,
  release,
  startMouseAction,
  withPointerCapture,
} from "./page-mouse";
import {
  checkUsable,
  controlOf,
  findFileField,
  getElement,
  inputOf,
  isButton,
  pause,
  scrollTo,
  send,
  withFocusEvents,
} from "./page-target";
import { isLink, lineOf, linkUrlOf, pathOf, tagOf, textOf } from "./page-tree";

// Libraries only start a drag after a few pixels
const START_DISTANCE = 12;
const STEP_COUNT = 6;
const MAX_LINK_TEXT_LENGTH = 1000;

export async function drag({
  from,
  to,
}: {
  from: MouseTarget;
  to: MouseTarget;
}): Promise<ActionResult> {
  const [start, end] = locateEnds(from, to);
  if (pathOf(start.hit).some((node) => inputOf(node)?.type === "range")) {
    throw new Error(
      "That slider is one of Firefox, which does not follow these events: give its value with type-in-page-element"
    );
  }

  const describe = startMouseAction(start.element);
  return withPointerCapture(async () => {
    movePointer(start);
    const place = watchPlace(end, "ref" in to ? start.element : undefined);
    const pressed = press(start, 0, 1);
    await pause();
    const first = towards(start, place(), START_DISTANCE);
    movePointer(first, pressed);
    const source = pressed.isAllowed && findSource(start.hit);
    const transfer = source ? startTransfer(source, start) : undefined;
    return describe(
      transfer
        ? await dropData(transfer, first, place)
        : await dropWithMouse(start, first, place, pressed)
    );
  });
}

/* The two ends */

/**
 * Finds both ends without scrolling in between, which would move the first one
 */
export function locateEnds(
  from: MouseTarget,
  to: MouseTarget
): [Located, Located] {
  // What scrolling cannot change fails with its own message
  for (const target of [from, to]) {
    if ("ref" in target) {
      checkUsable(getElement(target.ref));
    } else {
      locate(target);
    }
  }
  const scrolls: (() => void)[] = [() => {}];
  // What a point designates moves with the page
  if ("ref" in from && "ref" in to) {
    const [source, target] = [from, to].map(({ ref }) => getElement(ref));
    for (const block of ["nearest", "center"] as const) {
      scrolls.push(
        () => scrollTo(source, { block, inline: "nearest" }),
        () => scrollTo(target, { block: "nearest", inline: "nearest" })
      );
    }
  }
  let failure: unknown;
  for (const scroll of scrolls) {
    scroll();
    try {
      const ends: [Located, Located] = [locate(from, false), locate(to, false)];
      for (const { hit } of ends) {
        checkUsable(hit);
      }
      return ends;
    } catch (error) {
      failure = error;
    }
  }
  throw new Error(
    `Both ends of the drag must be visible at the same time, and one is not. ${(failure as Error).message}`
  );
}

/**
 * Follows an end given by its reference: pages make room for what is dragged once the drag
 * starts, which moves the target
 * @param source Missing for a point, which stays where it is
 */
function watchPlace(
  { element, x, y }: Located,
  source: Element | undefined
): () => Point {
  // What goes along with the source would move the end further away with each step
  if (
    !source ||
    pathOf(source).includes(element) ||
    pathOf(element).includes(source)
  ) {
    return () => ({ x, y });
  }
  const before = element.getBoundingClientRect();
  return () => {
    const { left, top } = element.isConnected
      ? element.getBoundingClientRect()
      : before;
    return { x: x + left - before.left, y: y + top - before.top };
  };
}

function towards(from: Point, to: Point, distance: number): Point {
  const total = Math.hypot(to.x - from.x, to.y - from.y);
  return total <= distance ? to : between(from, to, distance / total);
}

const between = (from: Point, to: Point, share: number): Point => ({
  x: Math.round(from.x + (to.x - from.x) * share),
  y: Math.round(from.y + (to.y - from.y) * share),
});

const stepsTo = (from: Point, to: Point): Point[] => [
  ...Array.from({ length: STEP_COUNT - 1 }, (_, index) =>
    between(from, to, (index + 1) / STEP_COUNT)
  ),
  to,
];

/* With the mouse */

async function dropWithMouse(
  start: Located,
  first: Point,
  place: () => Point,
  pressed: Press
): Promise<string> {
  await pause();
  const end = place();
  for (const point of stepsTo(first, end)) {
    movePointer(point, pressed);
  }
  await pause();
  movePointer(end, pressed);
  await pause();

  const under = elementAt(end);
  const released = release(end, pressed);
  // Firefox gives the click to what holds both ends
  const releasedPath = released ? pathOf(released) : [];
  const common = pathOf(start.hit).find((node) => releasedPath.includes(node));
  if (common?.isConnected && !pathOf(common).some(isActivated)) {
    withFocusEvents(() =>
      send(common, createPointerEvent("click", end, { detail: 1 }))
    );
  }
  return (
    `The mouse button was released over ${describeTarget(under)}. ` +
    "Read the page to see whether it followed the drag."
  );
}

// A drag is not a way to click: that one is checked, and has a setting of its own
const isActivated = (element: Element): boolean =>
  isLink(element) ||
  isButton(element) ||
  !!inputOf(element) ||
  !!controlOf(element);

const describeTarget = (element: Element | null): string =>
  element ? lineOf(element) : "nothing";

/* With data */

// What a page or Firefox put in a drag. The page cannot change it after "dragstart".
export interface DragData {
  texts: [type: string, text: string][];
  files: File[];
  effectAllowed: DataTransfer["effectAllowed"];
}

function createTransfer(
  { texts, files, effectAllowed }: DragData,
  dropEffect: DataTransfer["dropEffect"]
): DataTransfer {
  const transfer = new DataTransfer();
  // Firefox gives the page nothing of what an extension puts there: the page has to do it
  const { wrappedJSObject: writable = transfer } = transfer as {
    wrappedJSObject?: DataTransfer;
  };
  try {
    for (const [type, text] of texts) {
      writable.setData(type, text);
    }
    for (const file of files) {
      writable.items.add(file);
    }
  } catch {
    // Its own error, in its own words
    throw new Error("The page prevents its drags from carrying data");
  }
  transfer.effectAllowed = effectAllowed;
  transfer.dropEffect = dropEffect;
  return transfer;
}

const readTransfer = (transfer: DataTransfer): DragData => ({
  texts: transfer.types
    .filter((type) => type !== "Files")
    .map((type) => [type, transfer.getData(type)]),
  files: Array.from(transfer.files),
  effectAllowed: transfer.effectAllowed,
});

/**
 * Carries data over the page as Firefox does, up to a drop where the page accepts it
 */
export class Carrier {
  private target: Element | null = null;
  // What the target accepted when the pointer entered it, then with the last move
  private entryEffect: DataTransfer["dropEffect"] = "none";
  private effect: DataTransfer["dropEffect"] = "none";

  constructor(
    // Shown to the page before the drop, then given by it
    private shown: DragData,
    private dropped: DragData,
    private source?: Element
  ) {}

  moveTo(point: Point): void {
    if (this.source?.isConnected) {
      this.send(this.source, "drag", point, { buttons: 1 });
    }
    const under = elementAt(point);
    // Firefox itself would put the files or the address there
    const target = under && findFileField(pathOf(under)) ? null : under;
    const previous = this.target;
    if (target !== previous) {
      this.target = target;
      this.effect = "none";
      this.entryEffect = target
        ? this.offer(target, "dragenter", point, { relatedTarget: previous })
        : "none";
      if (previous?.isConnected) {
        this.send(previous, "dragleave", point, {
          cancelable: false,
          relatedTarget: target,
        });
      }
    }
    if (target?.isConnected) {
      const effect = this.offer(target, "dragover", point);
      this.effect = effect === "none" ? this.entryEffect : effect;
    }
  }

  /**
   * Ends the drag
   * @returns What got the data, if the page accepted it
   */
  drop(point: Point): Element | undefined {
    const { target, effect } = this;
    const isDropped =
      effect !== "none" &&
      !!target?.isConnected &&
      !findFileField(pathOf(target));
    if (isDropped) {
      withFocusEvents(() =>
        this.send(target, "drop", point, {
          dataTransfer: createTransfer(this.dropped, effect),
        })
      );
    } else if (target?.isConnected) {
      this.send(target, "dragleave", point, { cancelable: false });
    }
    if (this.source?.isConnected) {
      this.send(this.source, "dragend", point, {
        cancelable: false,
        dataTransfer: createTransfer(this.shown, isDropped ? effect : "none"),
      });
    }
    return isDropped ? target : undefined;
  }

  // Gives what the page would do with the data, "none" when it does not take it
  private offer(
    target: Element,
    type: string,
    point: Point,
    init: DragEventInit = {}
  ): DataTransfer["dropEffect"] {
    const dataTransfer = createTransfer(
      this.shown,
      defaultEffectOf(this.shown)
    );
    const isTaken = !this.send(target, type, point, { ...init, dataTransfer });
    const { dropEffect } = dataTransfer;
    return isTaken && isEffectAllowed(dropEffect, this.shown)
      ? dropEffect
      : "none";
  }

  private send(
    target: Element,
    type: string,
    point: Point,
    init: DragEventInit
  ): boolean {
    return send(
      target,
      new DragEvent(type, {
        ...createMouseInit(point, init),
        dataTransfer:
          init.dataTransfer ?? createTransfer(this.shown, this.effect),
      })
    );
  }
}

const isEffectAllowed = (
  effect: DataTransfer["dropEffect"],
  { effectAllowed }: DragData
): boolean =>
  ["all", "uninitialized"].includes(effectAllowed) ||
  // "copyLink", "linkMove"...
  effectAllowed.toLowerCase().includes(effect);

const defaultEffectOf = (data: DragData): DataTransfer["dropEffect"] =>
  (["copy", "link", "move"] as const).find((effect) =>
    isEffectAllowed(effect, data)
  ) ?? "none";

// The nearest one: a link or an image in a draggable element is dragged alone
const findSource = (hit: Element): HTMLElement | undefined =>
  pathOf(hit).find((node) => (node as HTMLElement).draggable) as
    | HTMLElement
    | undefined;

function startTransfer(
  source: HTMLElement,
  { x, y }: Point
): Carrier | undefined {
  const dataTransfer = createTransfer(
    {
      texts: textsOf(source),
      files: [],
      effectAllowed: "uninitialized",
    },
    "none"
  );
  const init = createMouseInit({ x, y }, { buttons: 1 });
  if (!send(source, new DragEvent("dragstart", { ...init, dataTransfer }))) {
    return undefined;
  }
  // The mouse belongs to the drag from here on
  send(source, createPointerEvent("pointercancel", { x, y }));
  const data = readTransfer(dataTransfer);
  return new Carrier(data, data, source);
}

// What Firefox puts in the drag of a link or an image
function textsOf(source: HTMLElement): [string, string][] {
  const url =
    tagOf(source) === "img"
      ? (source as HTMLImageElement).currentSrc
      : linkUrlOf(source);
  if (!url || source.getAttribute("draggable")?.toLowerCase() === "true") {
    return [];
  }
  return [
    [
      "text/x-moz-url",
      `${url}\n${textOf(source, MAX_LINK_TEXT_LENGTH) || url}`,
    ],
    ["text/uri-list", url],
    ["text/html", withoutAttribute(source.outerHTML)],
    ["text/plain", url],
  ];
}

async function dropData(
  carrier: Carrier,
  first: Point,
  place: () => Point
): Promise<string> {
  await pause();
  const end = place();
  for (const point of [first, ...stepsTo(first, end)]) {
    carrier.moveTo(point);
  }
  await pause();
  carrier.moveTo(end);
  await pause();
  carrier.moveTo(end);

  const under = elementAt(end);
  const target = carrier.drop(end);
  movePointer(end);
  return target
    ? `It was dropped on ${lineOf(target)}.`
    : `Nothing took it there, so nothing was dropped: the page accepts no drop on ${describeTarget(under)}.` +
        (document.hidden
          ? " Its tab is in the background, where some pages do not follow a drag: the user can bring it to the front."
          : "");
}
