/**
 * Numbers the long random values that the captures hide, such as "(hidden#3)", so that the
 * assistant can tell two of them apart, or that they are the same.
 *
 * Only a keyed hash of a value is kept, never the value. The key and the hashes stay in the
 * extension: console-agent.ts, in its isolated world, puts hashes in its texts, which the background
 * page replaces by the numbers of the tab.
 */
import { HIDDEN, type Mark } from "./redaction";

export type MarkKey = [number, number];

// A capture that a page floods must not take ever more memory
const MAX_NUMBERS = 10_000;

// The synchronous hash "cyrb53", with the key as its seed. It needs no more: the values are too long
// to be guessed, and neither the page nor the assistant sees a hash.
function hashValue(value: string, [first, second]: MarkKey): string {
  let a = 0xdeadbeef ^ first;
  let b = 0x41c6ce57 ^ second;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a =
    Math.imul(a ^ (a >>> 16), 2246822507) ^
    Math.imul(b ^ (b >>> 13), 3266489909);
  b =
    Math.imul(b ^ (b >>> 16), 2246822507) ^
    Math.imul(a ^ (a >>> 13), 3266489909);
  return [a, b].map((half) => (half >>> 0).toString(16)).join("-");
}

// Between characters that maskText() takes out of what a page writes
export const createHashMark =
  (key: MarkKey): Mark =>
  (value) =>
    `\ufdd2${hashValue(value, key)}\ufdd3`;

/**
 * The numbers of a tab, which its captures share: the same value has the same one in the console and
 * in the requests
 */
export class HiddenMarks {
  static readonly key = [
    ...crypto.getRandomValues(new Uint32Array(2)),
  ] as MarkKey;
  private readonly numbers = new Map<string, number>();

  readonly mark: Mark = (value) => this.show(hashValue(value, HiddenMarks.key));

  /**
   * Replaces the hashes that console-agent.ts wrote in a text
   */
  resolve(text: string): string {
    return text.replace(/\ufdd2([\da-f-]{1,20})\ufdd3/g, (_match, hash) =>
      this.show(hash)
    );
  }

  private show(hash: string): string {
    let number = this.numbers.get(hash);
    if (number === undefined) {
      if (this.numbers.size >= MAX_NUMBERS) {
        return HIDDEN;
      }
      number = this.numbers.size + 1;
      this.numbers.set(hash, number);
    }
    // Without a space, which would end the URL that it may be in
    return HIDDEN.replace(")", `#${number})`);
  }
}
