const RELEASES_URL =
  "https://github.com/DataHearth/browser-control-mcp/releases";
const EDGE_URL = `${RELEASES_URL}/download/edge/`;

/**
 * Gets the download link of the MCP server's DXT for this build of the
 * extension: edge for an edge build, the latest standard release otherwise.
 * Only edge builds follow the edge update manifest; CI adds its URL.
 */
export function getDxtUrl(updateUrl: string | undefined): string {
  return updateUrl?.startsWith(EDGE_URL)
    ? `${EDGE_URL}browser-control-mcp-edge.dxt`
    : `${RELEASES_URL}/latest/download/browser-control-mcp.dxt`;
}
