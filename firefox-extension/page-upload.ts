/**
 * Gives files to the page, for the page agent: in a file field, or by a drop on another element
 */
import type {
  ActionResult,
  TargetInfo,
  UploadedFile,
} from "./page-agent-types";
import { Carrier } from "./page-drag";
import { elementAt, type Located, locate } from "./page-mouse";
import {
  checkEnabled,
  controlOf,
  findFileField,
  getElement,
  pause,
  send,
  startAction,
  withFocusEvents,
} from "./page-target";
import {
  clip,
  isFileField,
  lineOf,
  MAX_NAME_LENGTH,
  pathOf,
  quote,
  referenceOf,
} from "./page-tree";

type FileInfo = Omit<UploadedFile, "data">;

export function checkUpload({
  ref,
  files,
}: {
  ref: string;
  files: FileInfo[];
}): TargetInfo {
  const element = getElement(ref);
  const field = findField(element);
  if (field) {
    checkField(field, files);
  } else {
    locateZone(ref);
  }
  return { ref: referenceOf(element), element: lineOf(element) };
}

export async function upload({
  ref,
  files,
}: {
  ref: string;
  files: UploadedFile[];
}): Promise<ActionResult> {
  checkUpload({ ref, files });
  const element = getElement(ref);
  const field = findField(element);
  const describe = startAction(element);
  const contents = files.map(createFile);
  return describe(
    field ? fillField(field, contents) : await dropFiles(ref, contents)
  );
}

function createFile({ name, type, lastModified, data }: UploadedFile): File {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new File([bytes], name, { type, lastModified });
}

/* In a field */

const findField = (element: Element): HTMLInputElement | undefined =>
  [element, controlOf(element)].find(
    (candidate): candidate is HTMLInputElement =>
      !!candidate && isFileField(candidate)
  );

// It is often hidden behind a button: it only has to be usable
function checkField(field: HTMLInputElement, files: FileInfo[]): void {
  checkEnabled(field);
  if (field.webkitdirectory) {
    throw new Error(
      "That field takes a whole folder, which only the user can choose: ask the user to do it in the tab"
    );
  }
  if (!field.multiple && files.length > 1) {
    throw new Error("That field takes a single file, so nothing was sent");
  }
  const refused = files.find((file) => !isAccepted(file, field.accept));
  if (refused) {
    throw new Error(
      `That field does not take ${quote(refused.name)}, so nothing was sent. It takes: ${quote(clip(field.accept, MAX_NAME_LENGTH))}`
    );
  }
}

function isAccepted({ name, type }: FileInfo, accept: string): boolean {
  const accepted = accept
    .toLowerCase()
    .split(",")
    .map((token) => token.trim())
    .filter(Boolean);
  const [kind] = type.toLowerCase().split("/");
  return (
    accepted.length === 0 ||
    accepted.some((token) =>
      token.startsWith(".")
        ? name.toLowerCase().endsWith(token)
        : token === "*/*" ||
          token === type.toLowerCase() ||
          token === `${kind}/*`
    )
  );
}

function fillField(field: HTMLInputElement, files: File[]): string {
  const transfer = new DataTransfer();
  for (const file of files) {
    transfer.items.add(file);
  }
  field.files = transfer.files;
  const holds = () => {
    const held = Array.from(field.files ?? []);
    return (
      held.length === files.length &&
      held.every(
        ({ name, size }, index) =>
          name === files[index].name && size === files[index].size
      )
    );
  };
  if (!holds()) {
    throw new Error("Firefox did not put the files in that field");
  }
  withFocusEvents(() => {
    send(field, new Event("input", { bubbles: true, composed: true }));
    send(field, new Event("change", { bubbles: true }));
  });
  return holds()
    ? `The field holds ${describeFiles(files)}.`
    : `The page got ${describeFiles(files)}, and the field does not hold them any more: many pages empty it once they took the files. Read the page to check it.`;
}

const describeFiles = (files: File[]): string =>
  files
    .map(
      ({ name, size, type }) =>
        `${quote(name)} (${size} bytes${type && `, ${quote(type)}`})`
    )
    .join(", ");

/* On a drop zone */

function locateZone(ref: string): Located {
  const spot = locate({ ref });
  const field = findFileField(pathOf(spot.hit));
  if (field) {
    throw new Error(
      `A file field lies over that element, so nothing was sent. Give its reference instead: ${lineOf(field)}`
    );
  }
  return spot;
}

async function dropFiles(ref: string, files: File[]): Promise<string> {
  const spot = locateZone(ref);
  const createData = (files: File[]) => ({
    texts: [],
    files,
    effectAllowed: "uninitialized" as const,
  });
  const carrier = new Carrier(
    // As in a browser, the page only learns their types before the drop
    createData(files.map(({ type }) => new File([], "", { type }))),
    createData(files)
  );
  carrier.moveTo(spot);
  // Many pages show their drop zone once files come over them
  await pause();
  carrier.moveTo(spot);
  await pause();
  carrier.moveTo(spot);
  const under = elementAt(spot);
  const target = carrier.drop(spot);
  if (!target) {
    throw new Error(
      `The page takes no files there, so nothing was sent: ${under ? lineOf(under) : "nothing is there"}. ` +
        "read-page-elements lists its file fields, even those that are not rendered."
    );
  }
  return `${describeFiles(files)} dropped on ${lineOf(target)}. Read the page to see what it did with them.`;
}
