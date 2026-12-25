import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { MAX_TOTAL_BYTES } from "../files-to-upload";
import { RecentScreenshots } from "../recent-screenshots";

const NOW = 1_700_000_000_000;
const data = Buffer.from("image").toString("base64");
let screenshots: RecentScreenshots;

beforeEach(() => {
  screenshots = new RecentScreenshots();
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOW });
});
afterEach(() => mock.timers.reset());

test("gives an image back as a file, as often as asked", () => {
  const id = screenshots.keep(data, "image/png");
  mock.timers.tick(1000);
  const file = {
    name: "The bug.png",
    type: "image/png",
    lastModified: NOW,
    data,
    size: 5,
  };
  assert.deepEqual(screenshots.getFile(id, "The bug"), file);
  assert.deepEqual(screenshots.getFile(id, "The bug"), file);
  const other = screenshots.keep(data, "image/jpeg");
  assert.equal(screenshots.getFile(other, "a").name, "a.jpg");
});

test("forgets the images after a while, and the oldest ones first", () => {
  const [first, second] = Array.from({ length: 11 }, () =>
    screenshots.keep(data, "image/png")
  );
  assert.throws(() => screenshots.getFile(first, "a"), /no screenshot.*again/);
  mock.timers.tick(10 * 60 * 1000 - 1);
  assert.ok(screenshots.getFile(second, "a"));
  mock.timers.tick(1);
  assert.throws(() => screenshots.getFile(second, "a"), /no screenshot/);
});

test("refuses an image that is too large to be sent", () => {
  const large = (size: number) =>
    screenshots.keep(Buffer.alloc(size).toString("base64"), "image/png");
  assert.ok(screenshots.getFile(large(MAX_TOTAL_BYTES), "a"));
  assert.throws(
    () => screenshots.getFile(large(MAX_TOTAL_BYTES + 1), "a"),
    /larger than 10 MB/
  );
});
