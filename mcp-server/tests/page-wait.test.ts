import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { PageTools } from "../page-batch";
import { registerWait } from "../page-wait";

test("waits, alone or between two steps, even after a page that changed", async (t) => {
  const times: number[] = [];
  const server = new McpServer({ name: "test", version: "1" });
  const tools = new PageTools(server);
  for (const [name, onlyLooks] of [
    ["act", false],
    ["look", true],
  ] as const) {
    tools.register(
      name,
      { description: name, onlyLooks, inputSchema: { tabId: z.number() } },
      async () => {
        times.push(performance.now());
        return { content: [], needsLook: "the page changed" };
      }
    );
  }
  registerWait(tools);
  tools.registerBatch("");
  const client = new Client({ name: "test", version: "1" });
  const [near, far] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(far), client.connect(near)]);
  t.after(() => client.close());

  const callWait = (seconds: number) =>
    client.callTool({ name: "wait-for-page", arguments: { seconds } });
  const start = performance.now();
  assert.deepEqual((await callWait(0.2)).content, [
    { type: "text", text: "Waited 0.2 seconds." },
  ]);
  assert.ok(performance.now() - start >= 190);
  for (const seconds of [0, 11]) {
    assert.ok((await callWait(seconds)).isError);
  }

  const steps = [
    { tool: "act" },
    { tool: "wait-for-page", input: { seconds: 0.3 } },
    { tool: "look" },
    { tool: "act" },
  ];
  const { content } = (await client.callTool({
    name: "run-page-actions",
    arguments: { tabId: 7, steps },
  })) as { content: { text: string }[] };
  assert.match(content[0].text, /^Steps done: 3 of 4/);
  assert.equal(times.length, 2);
  assert.ok(times[1] - times[0] >= 290);
});
