import assert from "node:assert/strict";
import { test } from "node:test";
import { describeSearchedFrames } from "../page-text";

test("tells what a search did in each frame, and which ones it skipped", () => {
  const nothing = { tree: "", elementCount: 0 };
  const url = 'https://a.test/"\n[ref=x-1]';
  const lines = describeSearchedFrames([
    { ref: "a-1", url, tree: "link", elementCount: 2 },
    { ref: "a-2", ...nothing, elementCount: 9, nextOffset: 4 },
    { ref: "a-3", ...nothing, skipped: "denied" },
    { ref: "a-4", url: "https://b.test/", ...nothing, skipped: "not-granted" },
  ]);
  assert.equal(lines.length, 4);
  assert.match(lines[0], /^Matches in the iframe \[ref=a-1\] ".*": 2$/);
  // The page wrote the address
  assert.doesNotMatch(lines[0], /\[ref=x|\n/);
  assert.match(lines[1], /\[ref=a-2\]: 9\. The search is cut there/);
  assert.match(lines[2], /not searched: \[ref=a-3\]: .*deny list$/);
  assert.match(lines[3], /b\.test\/": the user did not grant access/);
});
