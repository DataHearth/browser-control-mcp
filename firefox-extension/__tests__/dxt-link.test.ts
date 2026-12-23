import { getDxtUrl } from "../dxt-link";

const RELEASES = "https://github.com/DataHearth/browser-control-mcp/releases";

describe("getDxtUrl", () => {
  it("should link an edge build to the edge DXT", () => {
    expect(getDxtUrl(`${RELEASES}/download/edge/updates.json`)).toBe(
      `${RELEASES}/download/edge/browser-control-mcp-edge.dxt`
    );
  });

  it.each([undefined, `${RELEASES}/latest/download/updates.json`])(
    "should link any other build to the latest release (update_url: %s)",
    (updateUrl) => {
      expect(getDxtUrl(updateUrl)).toBe(
        `${RELEASES}/latest/download/browser-control-mcp.dxt`
      );
    }
  );
});
