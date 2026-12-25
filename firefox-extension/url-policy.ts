import { isDomainInDenyList } from "./extension-config";

/**
 * Checks a URL that the MCP server wants to load in a tab.
 * @returns A Promise that resolves with the URL as the browser reads it, which is the one to
 * load: it rejects when the URL is not allowed
 */
export async function checkUrlToLoad(url: string): Promise<string> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(
      "Invalid URL: it must be complete, such as https://example.com/page"
    );
  }

  const { protocol, hostname, username, password } = parsed;
  checkHostname(hostname);
  if (
    protocol !== "https:" &&
    !(protocol === "http:" && isLoopbackHost(hostname))
  ) {
    throw new Error(
      "Invalid URL: only https:// is allowed, and http:// for this computer " +
        "(localhost, *.localhost, 127.0.0.1 and [::1])"
    );
  }
  if (username || password) {
    throw new Error("Invalid URL: it must not contain a user name or password");
  }
  if (await isDomainInDenyList(parsed.href)) {
    throw new Error("Domain in user defined deny list");
  }
  return parsed.href;
}

// URLs accept "*" in a host name. In the match pattern of a host permission, it would stand for
// every subdomain, or every site.
function checkHostname(hostname: string): void {
  if (hostname.includes("*")) {
    throw new Error('Invalid URL: the host name must not contain "*"');
  }
}

export function isLoopbackHost(hostname: string): boolean {
  return (
    ["localhost", "127.0.0.1", "[::1]"].includes(hostname) ||
    hostname.endsWith(".localhost")
  );
}

/**
 * Gets the origin of a web page, or undefined for any other page
 */
export function getWebOrigin(url: string | undefined): string | undefined {
  return url && /^https?:/i.test(url) ? new URL(url).origin : undefined;
}

/**
 * Gets the site that a host permission covers: a scheme and a host, on every port. Firefox
 * grants a pattern with a port, but such a pattern matches no page.
 */
export function getSite(url: string): string {
  const { protocol, hostname } = new URL(url);
  if (protocol !== "https:" && protocol !== "http:") {
    throw new Error(`Only web pages can be read, not "${protocol}" pages`);
  }
  checkHostname(hostname);
  return `${protocol}//${hostname}`;
}

/**
 * Gets the match pattern of the host permission that gives access to a page
 */
export function getHostPattern(url: string): string {
  return `${getSite(url)}/*`;
}
