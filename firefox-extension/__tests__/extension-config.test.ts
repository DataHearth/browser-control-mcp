import { readFileSync } from "fs";
import { join } from "path";
import { WebsocketClient } from "../client";
import {
  AVAILABLE_TOOLS,
  type AuditLogEntry,
  WS_PORT_RANGE,
  getDefaultToolSettings,
  getExtraPorts,
} from "../extension-config";
import { mockBrowser, readStorage, setStorage, writeStorage } from "./setup";

jest.mock("../client");

// Each call loads the module again, as the background and each options page do
function openPage(): typeof import("../extension-config") {
  let page!: typeof import("../extension-config");
  jest.isolateModules(() => {
    page = require("../extension-config");
  });
  return page;
}

// Suspends the next write to the storage: `started` resolves when it is reached
function holdNextWrite() {
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    mockBrowser.storage.local.set.mockImplementationOnce(async (values) => {
      resolve();
      await released;
      await writeStorage(values);
    });
  });
  return { started, release };
}

// Lets everything that is not held run
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

const auditEntry = (timestamp: number): AuditLogEntry => ({
  toolId: "get-list-of-open-tabs",
  command: "get-tab-list",
  timestamp,
});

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
      setStorage(ports ? { ports } : {});
      expect(await getExtraPorts()).toEqual(expected);
    }
  );
});

describe("legacy settings", () => {
  const config = {
    secret: "legacy-secret",
    ports: [8089, 8889],
    domainDenyList: ["example.com"],
    toolSettings: { "open-browser-tab": true, "close-browser-tabs": false },
    auditLog: [auditEntry(2), auditEntry(1)],
  };
  const migrated = {
    secret: "legacy-secret",
    ports: [8089, 8889],
    domainDenyList: ["example.com"],
    "toolEnabled:open-browser-tab": true,
    "toolEnabled:close-browser-tabs": false,
    auditLog: [auditEntry(2), auditEntry(1)],
  };

  it("should be kept, and the legacy object removed", async () => {
    setStorage({ config });
    const page = openPage();

    expect(await page.getSecret()).toBe("legacy-secret");
    expect(await page.getExtraPorts()).toEqual([8889]);
    expect(await page.getDomainDenyList()).toEqual(["example.com"]);
    expect(await page.getAuditLog()).toEqual(config.auditLog);
    expect(await page.getAllToolSettings()).toEqual({
      ...getDefaultToolSettings(),
      "close-browser-tabs": false,
    });
    expect(await readStorage()).toEqual(migrated);
  });

  it("should accept an object without the optional settings", async () => {
    setStorage({ config: { secret: "legacy-secret" } });
    const page = openPage();

    expect(await page.getAllToolSettings()).toEqual(getDefaultToolSettings());
    expect(await page.getDomainDenyList()).toEqual([]);
    expect(await readStorage()).toEqual({ secret: "legacy-secret" });
  });

  it("should not leave the replaced secret nor the cleared log in the storage", async () => {
    setStorage({ config });
    const page = openPage();

    const secret = await page.generateSecret();
    await page.clearAuditLog();

    expect(await readStorage()).toEqual({ ...migrated, secret, auditLog: [] });
  });

  it("should not replace newer values after an interrupted migration", async () => {
    setStorage({
      config,
      secret: "newer-secret",
      "toolEnabled:open-browser-tab": false,
    });

    expect(await openPage().getSecret()).toBe("newer-secret");
    expect(await readStorage()).toEqual({
      ...migrated,
      secret: "newer-secret",
      "toolEnabled:open-browser-tab": false,
    });
  });

  it.each(["set", "remove"] as const)(
    "should be migrated on the next access when %s fails",
    async (method) => {
      setStorage({ config });
      const page = openPage();
      mockBrowser.storage.local[method].mockRejectedValueOnce(
        new Error("Storage failure")
      );

      await expect(page.getSecret()).rejects.toThrow("Storage failure");
      expect((await readStorage()).config).toEqual(config);

      expect(await page.getSecret()).toBe("legacy-secret");
      expect(await readStorage()).toEqual(migrated);
    }
  );

  it("should not replace a setting changed in another page during the migration", async () => {
    setStorage({ config });
    const migration = holdNextWrite();
    const read = openPage().getSecret();
    await migration.started;

    const optionsPage = openPage();
    const change = optionsPage.setToolEnabled("open-browser-tab", false);
    await settle();
    migration.release();
    await Promise.all([read, change]);

    expect(await optionsPage.isToolEnabled("open-browser-tab")).toBe(false);
    expect(await readStorage()).toEqual({
      ...migrated,
      "toolEnabled:open-browser-tab": false,
    });
  });
});

describe("concurrent changes", () => {
  type Page = ReturnType<typeof openPage>;

  it.each<[string, (page: Page) => Promise<unknown>, Record<string, unknown>]>([
    [
      "a disabled tool",
      (page) => page.setToolEnabled("open-browser-tab", false),
      { "toolEnabled:open-browser-tab": false },
    ],
    [
      "the deny list",
      (page) => page.setDomainDenyList(["example.com"]),
      { domainDenyList: ["example.com"] },
    ],
    ["the ports", (page) => page.setExtraPorts([8889]), { ports: [8889] }],
    [
      "the secret",
      (page) => page.generateSecret(),
      { secret: expect.not.stringMatching(/^secret$/) },
    ],
  ])(
    "should keep %s when an audit write ends later",
    async (_name, change, expected) => {
      const before = {
        secret: "secret",
        ports: [],
        domainDenyList: [],
        "toolEnabled:open-browser-tab": true,
      };
      setStorage(before);
      const auditWrite = holdNextWrite();
      const append = openPage().addAuditLogEntry(auditEntry(1));
      await auditWrite.started;

      await change(openPage());
      auditWrite.release();
      await append;

      expect(await readStorage()).toEqual({
        ...before,
        ...expected,
        auditLog: [auditEntry(1)],
      });
    }
  );

  it("should keep every tool toggled at once", async () => {
    const page = openPage();
    await Promise.all(
      AVAILABLE_TOOLS.map((tool) => page.setToolEnabled(tool.id, false))
    );
    expect(new Set(Object.values(await page.getAllToolSettings()))).toEqual(
      new Set([false])
    );
  });

  it("should keep the last 100 audit entries, added from two pages", async () => {
    const pages = [openPage(), openPage()];
    await Promise.all(
      Array.from({ length: 105 }, (_, i) =>
        pages[i % 2].addAuditLogEntry(auditEntry(i))
      )
    );

    const timestamps = (await pages[0].getAuditLog()).map((e) => e.timestamp);
    expect(timestamps.sort((a, b) => a - b)).toEqual(
      Array.from({ length: 100 }, (_, i) => i + 5)
    );
  });

  it("should keep adding audit entries after a failed write", async () => {
    const page = openPage();
    mockBrowser.storage.local.set.mockRejectedValueOnce(
      new Error("Storage failure")
    );
    const failed = page.addAuditLogEntry(auditEntry(1));
    const added = page.addAuditLogEntry(auditEntry(2));

    await expect(failed).rejects.toThrow("Storage failure");
    await added;
    expect(await page.getAuditLog()).toEqual([auditEntry(2)]);
  });

  it("should not undo a clear with an append already in flight in another page", async () => {
    setStorage({ auditLog: [auditEntry(1)] });
    const auditWrite = holdNextWrite();
    const append = openPage().addAuditLogEntry(auditEntry(2));
    await auditWrite.started;

    const optionsPage = openPage();
    const clear = optionsPage.clearAuditLog();
    await settle();
    auditWrite.release();
    await Promise.all([append, clear]);

    expect(await optionsPage.getAuditLog()).toEqual([]);
  });
});

describe("tools without a stored value", () => {
  const [tool] = AVAILABLE_TOOLS;

  afterEach(() => jest.restoreAllMocks());

  it("should be enabled, except those that act on pages or debug them", async () => {
    const settings = getDefaultToolSettings();
    const disabled = Object.keys(settings).filter((id) => !settings[id]);
    expect(disabled).toEqual([
      "click-page-element",
      "hover-page-element",
      "drag-page-element",
      "type-in-page-element",
      "select-page-options",
      "press-page-key",
      "upload-page-files",
      "scroll-page",
      "read-tab-console",
      "read-tab-requests",
      "read-request-body",
    ]);
    expect(
      AVAILABLE_TOOLS.filter(
        (tool) => tool.actsOnPages || tool.debugsPages
      ).map(({ id }) => id)
    ).toEqual(disabled);
  });

  it.each([true, false])(
    "should follow the default of the tool (%s)",
    async (enabledByDefault) => {
      const page = openPage();
      jest.replaceProperty(
        page.AVAILABLE_TOOLS[0],
        "enabledByDefault",
        enabledByDefault
      );

      expect(page.getDefaultToolSettings()[tool.id]).toBe(enabledByDefault);
      expect((await page.getAllToolSettings())[tool.id]).toBe(enabledByDefault);
      expect(await page.isToolEnabled(tool.id)).toBe(enabledByDefault);

      await page.setToolEnabled(tool.id, !enabledByDefault);
      expect((await page.getAllToolSettings())[tool.id]).toBe(
        !enabledByDefault
      );
      expect(await page.isToolEnabled(tool.id)).toBe(!enabledByDefault);
    }
  );

  it("should be disabled when unknown", async () => {
    setStorage({ "toolEnabled:unknown-tool": true });
    expect(await openPage().isToolEnabled("unknown-tool")).toBe(false);
  });
});

describe("background script", () => {
  // Returns the clients created by the background script
  async function startBackground(): Promise<jest.Mocked<WebsocketClient>[]> {
    let Client!: jest.MockedClass<typeof WebsocketClient>;
    jest.isolateModules(() => {
      Client = require("../client").WebsocketClient;
      require("../background");
    });
    await settle();
    return Client.mock.instances as jest.Mocked<WebsocketClient>[];
  }

  beforeEach(() => {
    jest.spyOn(console, "log").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  it("should give the regenerated secret to every client", async () => {
    setStorage({ config: { secret: "legacy-secret" } });
    const clients = await startBackground();
    expect(clients).toHaveLength(WS_PORT_RANGE.length);

    const optionsPage = openPage();
    await optionsPage.setToolEnabled("open-browser-tab", false);
    clients.forEach((client) =>
      expect(client.setSecret).not.toHaveBeenCalled()
    );

    const secret = await optionsPage.generateSecret();
    expect(secret).not.toBe("legacy-secret");
    clients.forEach((client) =>
      expect(client.setSecret.mock.calls).toEqual([[secret]])
    );
  });

  it("should not log the commands, and survive an error that cannot be sent", async () => {
    setStorage({ secret: "secret", "toolEnabled:open-browser-tab": false });
    const [client] = await startBackground();
    client.sendErrorToServer.mockRejectedValue(new Error("Connection lost"));

    const [listener] = client.addMessageListener.mock.calls[0];
    await expect(
      listener({
        cmd: "open-tab",
        url: "https://private.example.com",
        correlationId: "id",
      })
    ).resolves.toBeUndefined();

    expect(client.sendErrorToServer).toHaveBeenCalledWith(
      "id",
      expect.stringContaining(
        "Command 'open-tab' is disabled in extension settings"
      )
    );
    const logged = [console.log, console.error].flatMap(
      (log) => (log as jest.Mock).mock.calls
    );
    expect(JSON.stringify(logged)).not.toContain("private.example.com");
  });
});
