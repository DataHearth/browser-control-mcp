import { readFileSync } from "fs";
import { join } from "path";
import { WS_PORT_RANGE, getExtraPorts } from "../extension-config";
import { mockBrowser } from "./setup";

describe("WebSocket ports", () => {
  it("should use the same range as the MCP server", () => {
    const declaration = /^(?:export )?const WS_PORT_RANGE = .*$/m;
    const [server, extension] = [
      "../../mcp-server/browser-api.ts",
      "../extension-config.ts",
    ].map((path) =>
      readFileSync(join(__dirname, path), "utf8")
        .match(declaration)?.[0]
        .replace("export ", "")
    );
    expect(server).toBeDefined();
    expect(extension).toBe(server);
    expect([WS_PORT_RANGE[0], WS_PORT_RANGE.at(-1)]).toEqual([8089, 8098]);
  });

  it.each([
    [undefined, []],
    [[8089], []],
    [[8889, 8089], [8889]],
  ])(
    "should keep only the ports outside the range (%s)",
    async (ports, expected) => {
      mockBrowser.storage.local.get.mockResolvedValue({
        config: { secret: "secret", ports },
      });
      expect(await getExtraPorts()).toEqual(expected);
    }
  );
});
