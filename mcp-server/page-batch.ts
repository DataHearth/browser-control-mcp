import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

const MAX_STEPS = 20;
// Clients give up on a tool after a minute, and the last step may take 25 seconds
const MAX_START_DELAY_MS = 30000;

type Content =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export interface PageToolResult {
  content: Content[];
  // Why the assistant must read this result before it acts again
  needsLook?: string;
}

interface PageToolConfig<Shape extends z.ZodRawShape> {
  description: string;
  inputSchema: Shape;
  annotations?: ToolAnnotations;
  // Changes nothing in the page but its position: may follow a result that needs a look
  onlyLooks?: boolean;
}

interface BatchedTool {
  schema: z.ZodType<Record<string, unknown>>;
  onlyLooks: boolean;
  run: (
    tabId: number,
    input: Record<string, unknown>
  ) => Promise<PageToolResult>;
}

/**
 * Registers the tools that work in one tab, each alone and as a step of run-page-actions. A step
 * goes through all that a call of its tool does, checks of the extension included.
 */
export class PageTools {
  private readonly tools = new Map<string, BatchedTool>();

  constructor(private readonly mcpServer: McpServer) {}

  register<Shape extends z.ZodRawShape & { tabId: z.ZodNumber }>(
    name: string,
    { onlyLooks = false, ...config }: PageToolConfig<Shape>,
    run: (input: z.output<z.ZodObject<Shape>>) => Promise<PageToolResult>
  ): void {
    const { tabId, ...shape } = config.inputSchema;
    this.tools.set(name, {
      schema: z.strictObject(shape),
      onlyLooks,
      run: (tabId, input) =>
        run({ ...input, tabId } as unknown as z.output<z.ZodObject<Shape>>),
    });
    const callAlone = async (input: unknown) => {
      const { content } = await run(input as z.output<z.ZodObject<Shape>>);
      return { content };
    };
    this.mcpServer.registerTool<z.ZodRawShape, z.ZodRawShape>(
      name,
      config,
      callAlone
    );
  }

  /**
   * Registers run-page-actions, for the tools registered before
   */
  registerBatch(rules: string): void {
    const names = [...this.tools.keys()];
    this.mcpServer.registerTool(
      "run-page-actions",
      {
        description: `
    Run several actions in one tab with a single call, in order: for example fill in the fields of a form, then read the page. Prefer it to separate calls when the next actions do not depend on what the previous ones show.
    Each step names one of these tools, with the input that it takes, without tabId: ${names.join(", ")}. What each tool says of its use applies to its steps too, and the user must have turned it on.
    ${rules}
    Never put an action that needs the go-ahead of the user in the middle of others that they did not agree to.
    References come from a read-page-elements made before this call: those that a step returns can only be used in the next call.
    It stops at the first step that fails. After a step that changes the page, or whose answer has a remark, only reading, scrolling and screenshots go on. No step starts after ${MAX_START_DELAY_MS / 1000} seconds. The answer says which steps were done: never do these again.
  `,
        inputSchema: {
          tabId: z.number().int(),
          steps: z
            .array(
              z.strictObject({
                tool: z.enum(names),
                input: z
                  .record(z.string(), z.unknown())
                  .default({})
                  .describe("The input of that tool, without tabId"),
              })
            )
            .min(1)
            .max(MAX_STEPS),
        },
        annotations: {
          title: "Run page actions",
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: true,
        },
      },
      async ({ tabId, steps }, { signal }) => ({
        content: await this.runSteps(tabId, this.parseSteps(steps), signal),
      })
    );
  }

  // All of them before the first one runs
  private parseSteps(
    steps: { tool: string; input: Record<string, unknown> }[]
  ) {
    return steps.map(({ tool: name, input }, index) => {
      const tool = this.tools.get(name)!;
      const parsed = tool.schema.safeParse(input);
      if (!parsed.success) {
        throw new Error(
          `The input of step ${index + 1} (${name}) is not valid, so no step was run. ${z.prettifyError(parsed.error)}`
        );
      }
      return { ...tool, name, input: parsed.data };
    });
  }

  // A failure is not given as an error of the tool: some clients then only show the first part of
  // the answer, and the assistant could do again what was done
  private async runSteps(
    tabId: number,
    steps: (BatchedTool & { name: string; input: Record<string, unknown> })[],
    signal: AbortSignal
  ): Promise<Content[]> {
    const start = performance.now();
    const results: Content[] = [];
    let needsLook: string | undefined;

    const finish = (doneCount: number, end?: string): Content[] => {
      const summary =
        end === undefined
          ? `All the steps were done (${doneCount}).`
          : `Steps done: ${doneCount} of ${steps.length}. ${end}`;
      return [{ type: "text", text: summary }, ...results];
    };

    for (const [index, { name, input, onlyLooks, run }] of steps.entries()) {
      const step = `Step ${index + 1} (${name})`;
      const stop = (reason: string) =>
        finish(
          index,
          `${step} and what follows were not run, because ${reason}.`
        );
      if (signal.aborted) {
        return stop("the call was cancelled");
      }
      if (performance.now() - start > MAX_START_DELAY_MS) {
        return stop(
          `the previous ones took more than ${MAX_START_DELAY_MS / 1000} seconds`
        );
      }
      if (needsLook !== undefined && !onlyLooks) {
        return stop(needsLook);
      }
      try {
        const result = await run(tabId, input);
        results.push({ type: "text", text: `${step}:` }, ...result.content);
        if (result.needsLook !== undefined) {
          needsLook ??= `${result.needsLook} in step ${index + 1}: read its answer, and the page again if needed`;
        }
      } catch (error) {
        const isLast = index === steps.length - 1;
        return finish(
          index,
          `${step} failed${isLast ? "" : ", and what follows was not run"}: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
      }
    }
    return finish(steps.length);
  }
}
