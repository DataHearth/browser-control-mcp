import { checkUrlToLoad, getHostPattern } from "../url-policy";
import { setStorage } from "./setup";

describe("checkUrlToLoad", () => {
  it.each([
    ["https://example.com/a?b=1#c", "https://example.com/a?b=1#c"],
    ["https://example.com:8443", "https://example.com:8443/"],
    ["HTTPS://EXAMPLE.com", "https://example.com/"],
    ["http://localhost:3000/a", "http://localhost:3000/a"],
    ["http://app.localhost", "http://app.localhost/"],
    ["http://127.0.0.1:8080/", "http://127.0.0.1:8080/"],
    ["http://[::1]:8080/", "http://[::1]:8080/"],
    // Other ways to write the same addresses
    ["http://0x7f.1/", "http://127.0.0.1/"],
    ["http://[0:0:0:0:0:0:0:1]/", "http://[::1]/"],
  ])("accepts %s", async (url, loaded) => {
    expect(await checkUrlToLoad(url)).toBe(loaded);
  });

  it.each([
    "http://example.com",
    "http://localhost.example.com",
    "http://notlocalhost",
    "http://127.0.0.1.example.com",
    "http://127.0.0.2",
    "http://192.168.1.1",
    "http://0.0.0.0",
    "http://[::]",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "data:text/html,a",
    "about:config",
    "view-source:https://example.com",
    "moz-extension://1f0e4a3c/options.html",
    "ftp://localhost",
    "ws://localhost",
    "blob:https://example.com/1",
  ])("refuses %s", async (url) => {
    await expect(checkUrlToLoad(url)).rejects.toThrow(
      /only https:\/\/ is allowed, and http:\/\/ for this computer/
    );
  });

  it.each(["", "example.com", "/page", "https://"])(
    "refuses %j, which is not a complete URL",
    async (url) => {
      await expect(checkUrlToLoad(url)).rejects.toThrow(/must be complete/);
    }
  );

  it.each(["https://*.example.com/", "https://*/", "https://%2A.example.com/"])(
    "refuses the wildcard of %s",
    async (url) => {
      await expect(checkUrlToLoad(url)).rejects.toThrow(
        /must not contain "\*"/
      );
    }
  );

  it.each([
    "https://user:secret@example.com",
    "https://user@example.com",
    "https://:secret@example.com",
    "http://user:secret@localhost",
  ])("refuses the credentials of %s without repeating them", async (url) => {
    const error: Error = await checkUrlToLoad(url).then(
      () => fail("not refused"),
      (error) => error
    );
    expect(error.message).toMatch(/user name or password/);
    expect(error.message).not.toMatch(/secret/);
  });

  it.each([
    "https://example.com",
    "https://www.example.com:8443/a",
    "https://EXAMPLE.com./",
  ])("applies the deny list to %s", async (url) => {
    setStorage({ domainDenyList: ["example.com"] });
    await expect(checkUrlToLoad(url)).rejects.toThrow(/deny list/);
  });

  it("applies the deny list to local addresses", async () => {
    setStorage({ domainDenyList: ["localhost"] });
    await expect(checkUrlToLoad("http://app.localhost")).rejects.toThrow(
      /deny list/
    );
  });
});

describe("getHostPattern", () => {
  it.each([
    ["https://example.com/a?b#c", "https://example.com/*"],
    ["https://localhost:8443/a", "https://localhost/*"],
    ["http://[::1]:8080/", "http://[::1]/*"],
    ["https://user:secret@example.com:1/", "https://example.com/*"],
  ])("gives %s a pattern without port", (url, pattern) => {
    expect(getHostPattern(url)).toBe(pattern);
  });

  it.each(["https://*.example.com/", "https://*/", "http://%2a.localhost/"])(
    "refuses %s, whose pattern would cover other hosts",
    (url) => {
      expect(() => getHostPattern(url)).toThrow(/must not contain "\*"/);
    }
  );

  it.each(["about:addons", "file:///a", "moz-extension://a/options.html"])(
    "refuses %s",
    (url) => {
      expect(() => getHostPattern(url)).toThrow(/Only web pages can be read/);
    }
  );
});
