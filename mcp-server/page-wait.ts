import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import type { PageTools } from "./page-batch";

const MAX_WAIT_S = 10;

/**
 * Registers the pause, which asks nothing of the extension
 */
export function registerWait(pageTools: PageTools): void {
  pageTools.register(
    "wait-for-page",
    {
      description: `
    Do nothing for some seconds, for what a page shows late without loading: suggestions, an animation, the end of a computation...
    Do not use it after each action: they already wait for the pages that they load. Then read the page, or take a screenshot, to see whether it is ready.
  `,
      onlyLooks: true,
      inputSchema: {
        seconds: z
          .number()
          .min(0.1)
          .max(MAX_WAIT_S)
          .describe(`How long to wait, ${MAX_WAIT_S} at most`),
      },
      annotations: {
        title: "Wait for page",
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async ({ seconds }) => {
      await sleep(seconds * 1000);
      return {
        content: [{ type: "text", text: `Waited ${seconds} seconds.` }],
      };
    }
  );
}
