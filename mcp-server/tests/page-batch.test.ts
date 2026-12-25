import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { PageTools } from "../page-batch";

let client: Client;
let runs: unknown[];
let act: (input: { text: string }) => Promise<string | undefined>;

beforeEach(async () => {
  runs = [];
  act = async () => undefined;
  const server = new McpServer({ name: "test", version: "1" });
  const tools = new PageTools(server);
  tools.register(
    "act",
    {
      description: "Acts",
      inputSchema: {
        tabId: z.number().int(),
        text: z.string(),
        count: z.number().default(1),
      },
    },
    async (input) => {
      runs.push(input);
      const needsLook = await act(input);
      return { content: [{ type: "text", text: input.text }], needsLook };
    }
  );
  tools.register(
    "look",
    {
      description: "Looks",
      inputSchema: { tabId: z.number().int() },
      onlyLooks: true,
    },
    async () => {
      runs.push("look");
      return { content: [{ type: "image", data: "AA==", mimeType: "a/b" }] };
    }
  );
  tools.registerBatch("Some rules");
  client = new Client({ name: "test", version: "1" });
  const [near, far] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(far), client.connect(near)]);
});
afterEach(async () => {
  mock.restoreAll();
  await client.close();
});

const step = (text: string) => ({ tool: "act", input: { text } });
const look = { tool: "look" };

async function runSteps(steps: unknown[], options?: { signal: AbortSignal }) {
  const { content, isError } = (await client.callTool(
    { name: "run-page-actions", arguments: { tabId: 7, steps } },
    undefined,
    options
  )) as { content: { type: string; text?: string }[]; isError?: boolean };
  return { parts: content.map(({ type, text }) => text ?? type), isError };
}

test("runs the steps in order, in the tab of the batch, with their defaults", async () => {
  const { parts, isError } = await runSteps([step("a"), look, step("b")]);
  assert.deepEqual(runs, [
    { tabId: 7, text: "a", count: 1 },
    "look",
    { tabId: 7, text: "b", count: 1 },
  ]);
  assert.deepEqual(parts, [
    "All the steps were done (3).",
    ...["Step 1 (act):", "a", "Step 2 (look):", "image", "Step 3 (act):", "b"],
  ]);
  assert.ok(!isError);
});

test("keeps what is only for the batch out of the answer of a tool alone", async () => {
  act = async () => "the page changed";
  const answer = await client.callTool({
    name: "act",
    arguments: { tabId: 7, text: "a" },
  });
  assert.deepEqual(answer, { content: [{ type: "text", text: "a" }] });
});

test("stops at the first failure, and says what was done", async () => {
  act = async ({ text }) => {
    if (text === "b") throw new Error("No such element");
    return undefined;
  };
  const { parts, isError } = await runSteps([step("a"), step("b"), step("c")]);
  assert.equal(runs.length, 2);
  assert.match(
    parts[0],
    /^Steps done: 1 of 3\. Step 2 \(act\) failed, and what follows was not run: No such element$/
  );
  assert.equal(parts[2], "a");
  assert.ok(!isError);
});

test("only looks after a result that needs one", async () => {
  act = async () => "the page changed";
  const { parts } = await runSteps([step("a"), look, step("b"), look]);
  assert.deepEqual(runs.slice(1), ["look"]);
  assert.match(
    parts[0],
    /^Steps done: 2 of 4\. Step 3 \(act\) .* not run, because the page changed in step 1/
  );
  const { parts: whole } = await runSteps([step("a"), look]);
  assert.equal(whole[0], "All the steps were done (2).");
});

for (const [name, steps, message] of [
  ["a wrong input", [step("a"), { tool: "act", input: {} }], /step 2 \(act\)/],
  [
    "another tab",
    [step("a"), { tool: "act", input: { text: "b", tabId: 8 } }],
    /step 2 \(act\).*no step was run.*tabId/s,
  ],
  ["another tool", [step("a"), { tool: "upload-page-files" }], /tool/],
  ["no step", [], /steps/],
  ["too many steps", Array(21).fill(step("a")), /steps/],
] as const) {
  test(`runs nothing with ${name}`, async () => {
    const { parts, isError } = await runSteps([...steps]);
    assert.ok(isError);
    assert.match(parts[0], message);
    assert.deepEqual(runs, []);
  });
}

test("starts no step after 30 seconds", async () => {
  let now = 0;
  mock.method(performance, "now", () => now);
  act = async () => {
    now += 15001;
    return undefined;
  };
  const { parts } = await runSteps(["a", "b", "c", "d"].map(step));
  assert.equal(runs.length, 2);
  assert.match(parts[0], /^Steps done: 2 of 4\..*more than 30 seconds/);
});

test("starts no step once the call is cancelled", async () => {
  const controller = new AbortController();
  let finish = () => {};
  const started = new Promise<void>((resolve) => {
    act = () =>
      new Promise((done) => {
        finish = () => done(undefined);
        resolve();
      });
  });
  const call = runSteps([step("a"), step("b")], { signal: controller.signal });
  call.catch(() => {});
  await started;
  controller.abort();
  await assert.rejects(call);
  await new Promise((resolve) => setTimeout(resolve, 20));
  finish();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(runs.length, 1);
});
