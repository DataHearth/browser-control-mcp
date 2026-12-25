export interface LogPage<R> {
  entries: (R & { number: number })[];
  nextCursor: number;
  hasMore: boolean;
  droppedCount: number;
}

export interface LogQuery<T, R> {
  after?: number;
  limit?: number;
  matches: (entry: T) => boolean;
  // What the answer gives of an entry
  show: (entry: T) => R;
}

const DEFAULT_LIMIT = 100;
// An answer has the size of a long page of text at most
const MAX_ANSWER_LENGTH = 50_000;

/**
 * Numbers the entries of a capture, and only keeps the last ones. Those that are not kept use a
 * number too, so that the cursors tell how many are missing.
 */
export class EntryLog<T extends object> {
  private entries: { number: number; entry: T }[] = [];
  private lastNumber = 0;

  constructor(private readonly capacity: number) {}

  get length(): number {
    return this.entries.length;
  }

  add(entry: T, capacity = this.capacity): void {
    this.entries.push({ number: ++this.lastNumber, entry });
    while (this.entries.length > capacity) {
      this.entries.shift();
    }
  }

  skip(count: number): void {
    this.lastNumber += count;
  }

  find(matches: (entry: T) => boolean): (T & { number: number }) | undefined {
    const found = this.entries.find(({ entry }) => matches(entry));
    return found && { ...found.entry, number: found.number };
  }

  list(): T[] {
    return this.entries.map(({ entry }) => entry);
  }

  update(change: (entry: T) => T): void {
    this.entries = this.entries.map(({ number, entry }) => ({
      number,
      entry: change(entry),
    }));
  }

  remove(matches: (entry: T) => boolean): void {
    this.entries = this.entries.filter(({ entry }) => !matches(entry));
  }

  /**
   * Gets the entries after a cursor, oldest first
   */
  read<R extends object>({
    after = 0,
    limit = DEFAULT_LIMIT,
    matches,
    show,
  }: LogQuery<T, R>): LogPage<R> {
    if (after > this.lastNumber) {
      throw new Error(
        `The cursor ${after} comes from an earlier capture: leave "after" out to read this one from its start`
      );
    }
    const page: LogPage<R>["entries"] = [];
    let length = 0;
    let keptCount = 0;
    let nextCursor = after;
    let hasMore = false;
    for (const { number, entry } of this.entries) {
      if (number <= after) {
        continue;
      }
      if (matches(entry)) {
        const shown = { number, ...show(entry) };
        length += JSON.stringify(shown).length;
        if (
          page.length >= limit ||
          (page.length > 0 && length > MAX_ANSWER_LENGTH)
        ) {
          hasMore = true;
          break;
        }
        page.push(shown);
      }
      keptCount++;
      nextCursor = number;
    }
    if (!hasMore) {
      nextCursor = this.lastNumber;
    }
    return {
      entries: page,
      nextCursor,
      hasMore,
      droppedCount: nextCursor - after - keptCount,
    };
  }
}
