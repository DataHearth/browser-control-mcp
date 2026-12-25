// What an isolated document has as origin when the page around it wrote its content
export const WRITTEN_BY_PARENT = "about:srcdoc";

/**
 * Tells which site a page belongs to. Runs in the page, also on its own: nothing of this file is
 * there.
 */
export function pageOrigin(): string {
  const { origin, pathname, protocol } = location;
  // An isolated page belongs to no site for its scripts, but its address still tells who wrote it
  if (protocol === "https:" || protocol === "http:") {
    return origin;
  }
  // A frame without an address is a page of the site that made it, unless it is isolated
  return self.origin === "null" && protocol === "about:"
    ? `about:${pathname}`
    : self.origin;
}
