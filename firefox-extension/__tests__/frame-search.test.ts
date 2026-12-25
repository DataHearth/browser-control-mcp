import { readPage } from "../page-reader";
import { mockBrowser, setStorage } from "./setup";

const { permissions, tabs } = mockBrowser;
const request = {
  cmd: "search-page",
  tabId: 3,
  filter: "all",
  text: "Pay",
} as const;

interface Frame {
  origin?: string;
  tree?: string;
  frames?: object[];
  nextOffset?: number;
  // For a page that still loads
  isBusy?: boolean;
}
let pages: Record<number, Frame>;
let options: Record<string, any>[];

const frame = (frameId: number, site = "a.test") => ({
  frameId,
  ref: `r-${frameId}`,
  url: `https://${site}/${frameId}`,
});

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  setStorage({ domainDenyList: ["denied.test"] });
  options = [];
  tabs.get.mockResolvedValue({ id: 3, url: "https://shop.test/" });
  permissions.contains
    .mockReset()
    .mockImplementation(async ({ origins }) => !/closed/.test(origins[0]));
  tabs.executeScript.mockImplementation(
    async (_tabId, { file, code, frameId = 0 }) => {
      const page = pages[frameId];
      if (page.isBusy) {
        return new Promise(() => {});
      }
      const call = /\(\.\.\.(\["readPage".*\])\)$/s.exec(code ?? "");
      if (!call) {
        return [file ? undefined : (page.origin ?? "https://a.test")];
      }
      options.push(JSON.parse(call[1])[1]);
      const { tree = "", frames, nextOffset } = page;
      const elementCount = tree === "" ? 0 : 1;
      const url = `${page.origin ?? "https://a.test"}/now`;
      return [
        { ok: true, value: { url, tree, elementCount, frames, nextOffset } },
      ];
    }
  );
});

afterEach(() => {
  jest.useRealTimers();
});

const search = async (change: object = {}) => {
  const answer = readPage({ ...request, ...change } as typeof request);
  await jest.advanceTimersByTimeAsync(20000);
  return answer;
};

it("goes through the frames, and those that they hold", async () => {
  pages = {
    0: { frames: [frame(1), frame(2)] },
    1: { tree: "button", frames: [frame(3)] },
    2: {},
    3: { tree: "link", nextOffset: 9 },
  };
  const { frames } = await search();
  expect(frames).toEqual([
    expect.objectContaining({
      ref: "r-1",
      url: "https://a.test/now",
      tree: "button",
      elementCount: 1,
    }),
    expect.objectContaining({ ref: "r-2", elementCount: 0 }),
    expect.objectContaining({ ref: "r-3", tree: "link", nextOffset: 9 }),
  ]);
  expect(options[1]).toEqual({
    expectedOrigin: "https://a.test",
    filter: "all",
    text: "Pay",
    maxLength: 50000,
  });
  expect(options[2].maxLength).toBe(50000 - "button".length);
});

it("skips those that must not be read, without asking for anything", async () => {
  pages = {
    0: {
      frames: [
        frame(1, "denied.test"),
        frame(2, "closed.test"),
        frame(3),
        frame(4),
        frame(5),
        frame(6),
        frame(7),
      ],
    },
    3: { origin: "null" },
    4: { isBusy: true },
    5: { origin: "https://denied.test" },
    6: { origin: "https://closed.test" },
    7: { tree: "found" },
  };
  const { frames } = await search();
  expect(frames?.map(({ skipped, url }) => [skipped, url])).toEqual([
    ["denied", undefined],
    ["not-granted", "https://closed.test/2"],
    ["unreadable", "https://a.test/3"],
    ["unreadable", "https://a.test/4"],
    ["denied", undefined],
    ["not-granted", "https://a.test/6"],
    [undefined, "https://a.test/now"],
  ]);
  expect(options).toHaveLength(2);
  expect(tabs.create).not.toHaveBeenCalled();
});

it.each<[string, Record<number, Frame>, number]>([
  [
    "time",
    Object.fromEntries([1, 2, 3, 4, 5].map((id) => [id, { isBusy: true }])),
    1,
  ],
  ["length", { 1: { tree: "x".repeat(49500) }, 2: {}, 3: {} }, 2],
  [
    "number",
    Object.fromEntries(Array.from({ length: 25 }, (_, i) => [i + 1, {}])),
    5,
  ],
])("stops at a limit of %s, and says it", async (_name, inner, skipped) => {
  const frames = Object.keys(inner).map((id) => frame(Number(id)));
  pages = { 0: { frames }, ...inner };
  const answer = await search();
  expect(answer.unsearchedFrameCount).toBe(skipped);
  expect(answer.frames).toHaveLength(frames.length - skipped);
});

it("only follows a search, once the page itself was read to its end", async () => {
  pages = { 0: { frames: [frame(1)] }, 1: {} };
  expect((await search({ cmd: "read-page" })).frames).toBeUndefined();
  pages = { 0: { nextOffset: 5 } };
  expect((await search()).frames).toBeUndefined();
});
