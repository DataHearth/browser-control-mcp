import { EntryLog } from "../capture-log";

const all = { matches: () => true, show: (entry: { text: string }) => entry };
const fill = (count: number, capacity = 5) => {
  const log = new EntryLog<{ text: string }>(capacity);
  for (let index = 1; index <= count; index++) {
    log.add({ text: `m${index}` });
  }
  return log;
};

it("drops the oldest entries, and tells how many", () => {
  const page = fill(8).read(all);
  expect(page.entries.map(({ number }) => number)).toEqual([4, 5, 6, 7, 8]);
  expect(page).toMatchObject({
    nextCursor: 8,
    hasMore: false,
    droppedCount: 3,
  });
});

it("goes on after a cursor", () => {
  const log = fill(4);
  const first = log.read({ ...all, limit: 3 });
  expect(first).toMatchObject({
    nextCursor: 3,
    hasMore: true,
    droppedCount: 0,
  });
  const next = log.read({ ...all, after: first.nextCursor });
  expect(next.entries).toEqual([{ number: 4, text: "m4" }]);
  expect(next).toMatchObject({ nextCursor: 4, hasMore: false });
});

it("counts the entries that came too fast", () => {
  const log = fill(2);
  log.skip(10);
  log.add({ text: "last" });
  expect(log.read({ ...all, after: 1 })).toMatchObject({
    entries: [
      { number: 2, text: "m2" },
      { number: 13, text: "last" },
    ],
    droppedCount: 10,
  });
});

it("does not count what the filter leaves out as dropped", () => {
  const page = fill(4).read({ ...all, matches: ({ text }) => text === "m4" });
  expect(page.entries).toHaveLength(1);
  expect(page.droppedCount).toBe(0);
});

it("limits the size of an answer, but always gives an entry", () => {
  const log = new EntryLog<{ text: string }>(5);
  log.add({ text: "x".repeat(60_000) });
  log.add({ text: "y" });
  const page = log.read(all);
  expect(page.entries).toHaveLength(1);
  expect(page.hasMore).toBe(true);
  expect(log.read({ ...all, after: page.nextCursor }).entries[0].text).toBe(
    "y"
  );
});

it("refuses the cursor of an earlier capture", () => {
  expect(() => fill(2).read({ ...all, after: 3 })).toThrow(/earlier capture/);
});
