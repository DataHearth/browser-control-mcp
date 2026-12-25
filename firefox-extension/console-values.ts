/**
 * Describes the values that a page gives to its console.
 *
 * The values are seen through Xray vision: accessors, functions and proxies of the page are not
 * there, so that nothing here runs code of the page. Only waive it for what waive() allows.
 * A proxy of an object looks just like an empty object.
 */

const MAX_DEPTH = 3;
const MAX_ITEMS = 50;
const MAX_VALUES = 300;
const MAX_CAUSES = 3;
const MAX_ERRORS = 5;
const MAX_ERROR_LENGTH = 2000;
const NOT_READABLE = "(empty, or not readable)";

/**
 * Gives a value of the page without Xray vision. Reading its own properties by their descriptors
 * runs no code of the page, unless it is a proxy: only for what cannot be one, such as an object
 * that shows properties, or whose tag is "Error".
 */
export const waive = (value: object): any =>
  (value as { wrappedJSObject?: any }).wrappedJSObject ?? value;

// Firefox gives it to content scripts: the opposite of waive()
declare const XPCNativeWrapper: undefined | ((value: object) => object);

function readHidden(value: object, name: string): unknown {
  const hidden: unknown = Object.getOwnPropertyDescriptor(
    waive(value),
    name
  )?.value;
  return typeof hidden === "object" &&
    hidden !== null &&
    typeof XPCNativeWrapper === "function"
    ? XPCNativeWrapper(hidden)
    : hidden;
}

class ValueWriter {
  text = "";
  private valueCount = 0;
  private readonly path: object[] = [];

  constructor(private readonly limit: number) {}

  get isFull(): boolean {
    return this.text.length >= this.limit || this.valueCount > MAX_VALUES;
  }

  add(text: string): void {
    this.text += text.slice(0, Math.max(this.limit - this.text.length, 0));
  }

  write(value: unknown): void {
    this.valueCount++;
    try {
      this.writeValue(value);
    } catch {
      this.add("(unreadable)");
    }
  }

  private writeValue(value: unknown): void {
    switch (typeof value) {
      case "string":
        this.add(
          this.path.length === 0
            ? value
            : JSON.stringify(value.slice(0, this.limit))
        );
        break;
      case "bigint":
        // The digits of a huge one take long to compute
        this.add(
          BigInt.asIntN(64, value) === value ? `${value}n` : "(large BigInt)"
        );
        break;
      case "function":
        this.add(`function ${value.name}`);
        break;
      case "object":
        if (value === null) {
          this.add("null");
        } else if (this.path.includes(value)) {
          this.add("(circular)");
        } else {
          this.path.push(value);
          this.writeObject(value);
          this.path.pop();
        }
        break;
      default:
        this.add(String(value));
    }
  }

  private writeObject(value: object): void {
    const tag = Object.prototype.toString.call(value).slice(8, -1);
    if (tag === "Error" || tag === "DOMException") {
      this.add(describeError(value as Error));
    } else if (Array.isArray(value) && !Object.hasOwn(value, "length")) {
      this.add("[…] (a proxy, not read)");
    } else if (Array.isArray(value)) {
      this.writeItems("[", "]", value.length ?? 0, (index) => ({
        value: Object.getOwnPropertyDescriptor(value, index),
      }));
    } else if (tag === "Object") {
      const names = Object.getOwnPropertyNames(value);
      if (names.length === 0) {
        this.add(`{} ${NOT_READABLE}`);
        return;
      }
      const hiddenCount =
        Object.getOwnPropertyNames(waive(value)).length - names.length;
      const close = hiddenCount > 0 ? `, … ${hiddenCount} not readable}` : "}";
      this.writeItems("{", close, names.length, (index) => ({
        name: names[index],
        value: Object.getOwnPropertyDescriptor(value, names[index]),
      }));
    } else if (tag === "Date") {
      const time = Date.prototype.getTime.call(value);
      this.add(isNaN(time) ? "Invalid Date" : new Date(time).toISOString());
    } else if (tag === "RegExp") {
      const { source, flags } = value as RegExp;
      this.add(`/${source}/${flags}`);
    } else if (tag === "Map" || tag === "Set") {
      const { prototype } = tag === "Map" ? Map : Set;
      const { get } = Object.getOwnPropertyDescriptor(prototype, "size")!;
      this.add(`${tag}(${get!.call(value)})`);
    } else if (ArrayBuffer.isView(value) && "length" in value) {
      this.add(`${tag}(${value.length})`);
    } else if (value instanceof Element) {
      const id = value.id && ` id=${JSON.stringify(value.id)}`;
      const classes = value.getAttribute("class");
      this.add(
        `<${value.localName}${id}${classes ? ` class=${JSON.stringify(classes)}` : ""}>`
      );
    } else {
      this.add(tag);
    }
  }

  private writeItems(
    open: string,
    close: string,
    count: number,
    getItem: (index: number) => { name?: string; value?: PropertyDescriptor }
  ): void {
    this.add(open);
    if (this.path.length > MAX_DEPTH) {
      this.add(count > 0 ? "…" : "");
    } else {
      for (let index = 0; index < count && !this.isFull; index++) {
        this.add(index > 0 ? ", " : "");
        if (index === MAX_ITEMS) {
          this.add(`… ${count - index} more`);
          break;
        }
        const { name, value } = getItem(index);
        if (name !== undefined) {
          this.add(`${/^[\w$]+$/.test(name) ? name : JSON.stringify(name)}: `);
        }
        if (value) {
          this.write(value.value);
        } else {
          this.add(NOT_READABLE);
        }
      }
    }
    this.add(close);
  }
}

export function isError(value: unknown): value is Error {
  try {
    return ["[object Error]", "[object DOMException]"].includes(
      Object.prototype.toString.call(value)
    );
  } catch {
    // A revoked proxy
    return false;
  }
}

/**
 * Describes an error, with those that caused it
 */
export function describeError(error: Error, causeCount = 0): string {
  // Xray vision hides the name that a class of the page gives to its errors
  const ownName = readHidden(error, "name");
  const name = String(
    (typeof ownName === "string" && ownName) || error.name || "Error"
  );
  const message = String(error.message ?? "").slice(0, MAX_ERROR_LENGTH);
  const causes: string[] = [];
  if (causeCount < MAX_CAUSES) {
    const describe = (value: unknown) =>
      isError(value)
        ? describeError(value, causeCount + 1)
        : describeValue(value, MAX_ERROR_LENGTH);
    const cause = readHidden(error, "cause");
    if (cause !== undefined) {
      causes.push(` (cause: ${describe(cause)})`);
    }
    const errors = readHidden(error, "errors");
    if (Array.isArray(errors) && errors.length > 0) {
      const shown = Array.from(
        { length: Math.min(errors.length, MAX_ERRORS) },
        (_, index) => {
          const item = Object.getOwnPropertyDescriptor(errors, index);
          return item ? describe(item.value) : NOT_READABLE;
        }
      );
      causes.push(` (errors: ${shown.join("; ")})`);
    }
  }
  return [message ? `${name}: ${message}` : name, ...causes].join("");
}

/**
 * Describes a value on one line, up to a number of characters
 */
export function describeValue(value: unknown, limit: number): string {
  const writer = new ValueWriter(limit);
  writer.write(value);
  return writer.text;
}

/**
 * Describes the arguments of a call to the console, with its format specifiers such as "%s"
 */
export function describeArguments(args: unknown[], limit: number): string {
  const writer = new ValueWriter(limit);
  let next = 0;
  const [format] = args;
  if (typeof format === "string" && args.length > 1) {
    next = 1;
    const parts = format.slice(0, limit).split(/(%[sdifoOc%])/);
    for (const part of parts) {
      if (writer.isFull) {
        break;
      }
      if (part === "%%") {
        writer.add("%");
      } else if (!/^%[sdifoOc]$/.test(part) || next >= args.length) {
        writer.add(part);
      } else if (part === "%c") {
        // Style for the console of the developer tools
        next++;
      } else {
        writer.write(args[next++]);
      }
    }
  }
  for (; next < args.length && !writer.isFull; next++) {
    writer.add(next > 0 ? " " : "");
    writer.write(args[next]);
  }
  return writer.text;
}
