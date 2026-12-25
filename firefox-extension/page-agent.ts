/**
 * Reads the page it is injected in, and acts on it.
 *
 * It runs in the isolated world of content scripts: the page sees neither this script nor its
 * global, and what the page overrides (prototypes, properties of elements) does not apply here,
 * nor do form fields named after a property, as in <input name="attributes">.
 */
import type {
  ElementOptions,
  ElementState,
  MouseTarget,
  PageAgent,
  PageAgentResult,
  PageSnapshot,
  ReadPageOptions,
  TargetInfo,
} from "./page-agent-types";
import { click, hover, inspectClick } from "./page-click";
import { drag, locateEnds } from "./page-drag";
import { selectOptions, typeText } from "./page-fields";
import { findFrame, findParent, placeFrame } from "./page-frame";
import { inspectKey, pressKey } from "./page-keys";
import { ATTRIBUTE } from "./page-hover";
import { followPage, locate } from "./page-mouse";
import { takeBlockedPopup } from "./page-popups";
import { scroll } from "./page-scroll";
import { getElement, watchDeparture } from "./page-target";
import {
  checkShown,
  clip,
  collapseSpaces,
  createSearch,
  lineOf,
  MAX_TITLE_LENGTH,
  referenceOf,
  resolveReference,
  startReading,
  TreeWriter,
  watchPasswordFields,
} from "./page-tree";
import { checkUpload, upload } from "./page-upload";

export { resolveReference };

const GLOBAL_NAME = "browserControlPageAgent";

function readPage(options: ReadPageOptions): PageSnapshot {
  const writer = new TreeWriter(
    options.filter,
    options.maxLength,
    options.offset ?? 0,
    createSearch(options)
  );
  if (options.ref !== undefined) {
    const element = resolveReference(options.ref);
    checkShown(element);
    writer.write(element, true);
  } else {
    const root = document.documentElement;
    if (root) {
      writer.write(root, false);
    }
  }

  const page = document.documentElement;
  return {
    url: location.href,
    title: clip(collapseSpaces(document.title), MAX_TITLE_LENGTH),
    tree: writer.tree,
    isTruncated: writer.isTruncated,
    nextOffset: writer.nextOffset,
    elementCount: writer.elementCount,
    viewport: {
      width: innerWidth,
      height: innerHeight,
      scrollX: Math.round(scrollX),
      scrollY: Math.round(scrollY),
      pageWidth: page?.scrollWidth ?? 0,
      pageHeight: page?.scrollHeight ?? 0,
    },
  };
}

function inspectPointed({
  pointedTargets: [first, second],
}: {
  pointedTargets: MouseTarget[];
}): TargetInfo {
  const spots = second ? locateEnds(first, second) : [locate(first)];
  const [{ element }] = spots;
  return {
    ref: referenceOf(element),
    element: lineOf(element),
    points: spots.map(({ x, y }) => ({ x, y })),
  };
}

function describeElement({ ref }: ElementOptions): ElementState {
  const blockedPopup = takeBlockedPopup();
  try {
    return { element: lineOf(getElement(ref)), blockedPopup };
  } catch {
    return { blockedPopup };
  }
}

interface Origin {
  expectedOrigin: string;
}

// What every call starts with: the tab may have gone to another site since the extension checked
// the user's permission.
function start({ expectedOrigin }: Origin): void {
  if (pageOrigin() !== expectedOrigin) {
    throw new Error(
      "The tab went to another site in the meantime, so nothing was done. Check the tab's URL, then try again."
    );
  }
  startReading();
  followPage();
}

// A frame without an address is a page of the site that made it. A sandboxed one belongs to no
// site for its scripts, but its address still tells who wrote it.
const pageOrigin = (): string =>
  /^https?:$/.test(location.protocol) ? location.origin : self.origin;

const createFailure = (error: unknown): PageAgentResult<never> => ({
  ok: false,
  error: error instanceof Error ? error.message : String(error),
});

function asMethod<O, T>(
  action: (options: O) => T
): (options: O & Origin) => PageAgentResult<T> {
  return (options) => {
    try {
      start(options);
      return { ok: true, value: action(options) };
    } catch (error) {
      return createFailure(error);
    }
  };
}

let isActing = false;

function asLongMethod<O, T>(
  action: (options: O) => Promise<T>
): (options: O & Origin) => Promise<PageAgentResult<T>> {
  return async (options) => {
    if (isActing) {
      return createFailure(
        "Another action is still under way in that page, so nothing was done. Wait for its answer, then try again."
      );
    }
    isActing = true;
    try {
      start(options);
      const value = await watchDeparture(() => action(options));
      return { ok: true, value };
    } catch (error) {
      return createFailure(error);
    } finally {
      isActing = false;
    }
  };
}

if (!Object.hasOwn(globalThis, GLOBAL_NAME)) {
  watchPasswordFields(document);
  const agent: PageAgent & { hoverAttribute: string } = {
    // Tells hover-styles.ts whether the tab still shows this document
    hoverAttribute: ATTRIBUTE,
    readPage: asMethod(readPage),
    findFrame: asMethod(findFrame),
    findParent: asMethod(findParent),
    placeFrame: asMethod(placeFrame),
    inspectTarget: asMethod((options) => {
      if ("press" in options) {
        return inspectKey(options);
      }
      return "pointedTargets" in options
        ? inspectPointed(options)
        : inspectClick(options);
    }),
    click: asLongMethod(click),
    hover: asMethod(hover),
    drag: asLongMethod(drag),
    typeText: asMethod(typeText),
    selectOptions: asMethod(selectOptions),
    pressKey: asLongMethod(pressKey),
    checkUpload: asMethod(checkUpload),
    upload: asLongMethod(upload),
    describeElement: asMethod(describeElement),
    scroll: asMethod(scroll),
  };
  Object.defineProperty(globalThis, GLOBAL_NAME, { value: agent });
}
