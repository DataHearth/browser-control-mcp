// Jest setup file for browser API mocking

type StorageChanges = Record<string, browser.storage.StorageChange>;

// The storage of the extension: tests can fill and inspect it directly
let stored: Record<string, any> = {};
const storageListeners: ((changes: StorageChanges, area: string) => void)[] =
  [];
const locks = new Map<string, Promise<unknown>>();

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));

const readStorage = async (keys?: string | string[] | null) =>
  copy(
    Object.fromEntries(
      Object.entries(stored).filter(
        ([key]) => keys == null || [keys].flat().includes(key)
      )
    )
  );

const writeStorage = async (values: Record<string, unknown>) => {
  const changes: StorageChanges = {};
  for (const [key, newValue] of Object.entries(copy(values))) {
    changes[key] = { oldValue: stored[key], newValue };
    stored[key] = newValue;
  }
  storageListeners.forEach((listener) => listener(changes, "local"));
};

const removeFromStorage = async (keys: string | string[]) => {
  [keys].flat().forEach((key) => delete stored[key]);
};

function setStorage(values: Record<string, unknown>) {
  stored = copy(values);
}

// Mock the browser API completely
const mockBrowser = {
  tabs: {
    create: jest.fn(),
    remove: jest.fn(),
    query: jest.fn(),
    get: jest.fn(),
    executeScript: jest.fn(),
    insertCSS: jest.fn(),
    removeCSS: jest.fn(),
    move: jest.fn(),
    update: jest.fn(),
    group: jest.fn(),
    captureVisibleTab: jest.fn(),
    getZoom: jest.fn().mockResolvedValue(1),
    goBack: jest.fn(),
    goForward: jest.fn(),
    reload: jest.fn(),
    sendMessage: jest.fn().mockResolvedValue(undefined),
    onCreated: { addListener: jest.fn(), removeListener: jest.fn() },
    onUpdated: { addListener: jest.fn(), removeListener: jest.fn() },
    onRemoved: { addListener: jest.fn(), removeListener: jest.fn() },
  },
  // The tests follow the calls of tabs.executeScript(), which cannot do all that this one does
  scripting: {
    executeScript: jest.fn(
      async ({
        target,
        files,
        func,
        args = [],
      }: Record<string, any>): Promise<object[]> => {
        const [frameId] = target.frameIds;
        const script = files
          ? { file: files[0] }
          : { code: `(${func})(...${JSON.stringify(args)})` };
        const [result] = await (browser.tabs.executeScript as jest.Mock)(
          target.tabId,
          {
            ...script,
            frameId,
          }
        );
        return [{ frameId, result }];
      }
    ),
    insertCSS: jest.fn(),
    removeCSS: jest.fn(),
  },
  windows: {
    create: jest.fn(),
    get: jest.fn(),
    update: jest.fn(),
  },
  browserAction: {
    setBadgeText: jest.fn().mockResolvedValue(undefined),
    setBadgeBackgroundColor: jest.fn().mockResolvedValue(undefined),
    setTitle: jest.fn().mockResolvedValue(undefined),
    onClicked: { addListener: jest.fn() },
  },
  tabGroups: {
    update: jest.fn(),
  },
  history: {
    search: jest.fn(),
  },
  find: {
    find: jest.fn(),
    highlightResults: jest.fn(),
  },
  storage: {
    local: {
      get: jest.fn(),
      set: jest.fn(),
      remove: jest.fn(),
    },
    onChanged: {
      addListener: (listener: (typeof storageListeners)[number]) =>
        storageListeners.push(listener),
    },
  },
  permissions: {
    contains: jest.fn(),
    getAll: jest.fn(),
    request: jest.fn(),
    onRemoved: { addListener: jest.fn() },
  },
  contentScripts: {
    register: jest.fn(),
  },
  runtime: {
    id: "extension@test",
    onMessage: { addListener: jest.fn(), removeListener: jest.fn() },
    sendMessage: jest.fn(),
    getURL: jest.fn(),
    getManifest: jest.fn().mockReturnValue({}),
    openOptionsPage: jest.fn(),
    // For the page of a tab, the only one of a test
    getFrameId: jest.fn((_target: unknown) => 0),
  },
};

// Override the global browser object
Object.defineProperty(global, "browser", {
  value: mockBrowser,
  writable: true,
  configurable: true,
});

// jsdom has no Web Locks: exclusive locks, granted in the order of the requests
Object.defineProperty(navigator, "locks", {
  value: {
    request: (name: string, callback: () => Promise<unknown>) => {
      const result = (locks.get(name) ?? Promise.resolve()).then(callback);
      locks.set(
        name,
        result.catch(() => {})
      );
      return result;
    },
  },
});

// Firefox gives them to extensions, closed or not. jsdom has no way to reach the closed ones.
// Some tests run without a page.
if (typeof Element !== "undefined") {
  const shadowRoots = new WeakMap<Element, ShadowRoot>();
  const { attachShadow } = Element.prototype;
  Element.prototype.attachShadow = function (this: Element, init) {
    const root = attachShadow.call(this, init);
    shadowRoots.set(this, root);
    return root;
  };
  Object.defineProperty(Element.prototype, "openOrClosedShadowRoot", {
    get(this: Element) {
      return shadowRoots.get(this) ?? null;
    },
  });

  // jsdom only has a part of the style sheets
  Object.assign(Document.prototype, { adoptedStyleSheets: [] });
  Object.assign(ShadowRoot.prototype, {
    adoptedStyleSheets: [],
    styleSheets: [],
  });
  Object.defineProperty(CSSStyleSheet.prototype, "media", {
    // The test files of a process share this prototype
    configurable: true,
    get(this: CSSStyleSheet) {
      const owner = this.ownerNode as HTMLStyleElement | null;
      return { mediaText: owner?.media ?? "" };
    },
  });
}

beforeEach(() => {
  setStorage({});
  storageListeners.length = 0;
  locks.clear();
  mockBrowser.storage.local.get.mockReset().mockImplementation(readStorage);
  mockBrowser.storage.local.set.mockReset().mockImplementation(writeStorage);
  mockBrowser.storage.local.remove
    .mockReset()
    .mockImplementation(removeFromStorage);
});

// Export for use in tests
export { mockBrowser, readStorage, setStorage, writeStorage };
