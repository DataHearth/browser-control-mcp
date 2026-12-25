/**
 * Configuration management for Browser Control MCP extension
 */

import { ServerMessageRequest } from "@browser-control-mcp/common/server-messages";

// MCP servers take the first free one: keep equal to WS_PORT_RANGE in
// mcp-server/browser-api.ts.
export const WS_PORT_RANGE = Array.from({ length: 10 }, (_, i) => 8089 + i);
const AUDIT_LOG_SIZE_LIMIT = 100; // Maximum number of audit log entries to keep

// Define all available tools with their IDs and descriptions
export interface ToolInfo {
  id: string;
  name: string;
  description: string;
  // Applies until the user sets the toggle. False for a tool that needs an opt-in: an
  // update must not switch it on.
  enabledByDefault: boolean;
  // Whether it sends events to pages: a site's permission then allows more than reading it
  actsOnPages?: boolean;
  // Whether it reads what happens in pages, beyond what they show: the same
  debugsPages?: boolean;
  // Asked by the click that turns it on. Firefox grants these without any dialog, so that the
  // description must say what they allow
  permissions?: ("webRequest" | "webRequestBlocking")[];
}

const PAGE_ACTION_SCOPE =
  "Only works in the tabs it opened, on the sites you granted access to, including those you already granted";

const DEBUGGING_SCOPE =
  "Only works after a capture is started, in the tabs it opened, or in a tab that you allow with the toolbar button, on the sites you granted access to, including those you already granted. " +
  "Values that look like secrets are hidden first, but not all of them can be recognized, and the rest goes to the assistant. A capture is kept in memory only";

export const AVAILABLE_TOOLS: ToolInfo[] = [
  {
    id: "open-browser-tab",
    name: "Open Browser Tab",
    description: "Allows the MCP server to open new browser tabs",
    enabledByDefault: true,
  },
  {
    id: "close-browser-tabs",
    name: "Close Browser Tabs",
    description: "Allows the MCP server to close browser tabs",
    enabledByDefault: true,
  },
  {
    id: "get-list-of-open-tabs",
    name: "Get List of Open Tabs",
    description: "Allows the MCP server to get a list of all open tabs",
    enabledByDefault: true,
  },
  {
    id: "get-recent-browser-history",
    name: "Get Recent Browser History",
    description: "Allows the MCP server to access your recent browsing history",
    enabledByDefault: true,
  },
  {
    id: "get-tab-web-content",
    name: "Get Tab Web Content",
    description: "Allows the MCP server to read the content of web pages",
    enabledByDefault: true,
  },
  {
    id: "reorder-browser-tabs",
    name: "Reorder/Group Browser Tabs",
    description: "Allows the MCP server to reorder/group your browser tabs",
    enabledByDefault: true,
  },
  {
    id: "find-highlight-in-browser-tab",
    name: "Find and Highlight in Browser Tab",
    description:
      "Allows the MCP server to search for and highlight text in web pages",
    enabledByDefault: true,
  },
  {
    id: "capture-tab-screenshot",
    name: "Capture Tab Screenshot",
    description:
      "Allows the MCP server to capture a screenshot of a tab, after you authorize that tab with the toolbar button",
    enabledByDefault: true,
  },
  {
    id: "navigate-browser-tab",
    name: "Navigate Browser Tab",
    description:
      "Allows the MCP server to load another page, go back, go forward and reload, only in the tabs it opened, including those you asked it to open",
    enabledByDefault: true,
  },
  {
    id: "resize-browser-window",
    name: "Resize Browser Window",
    description:
      "Allows the MCP server to resize a window that holds only tabs it opened",
    enabledByDefault: true,
  },
  {
    id: "read-page-elements",
    name: "Read Page Elements",
    description:
      "Allows the MCP server to read the structure of web pages: headings, links, buttons and form fields with their values. The page inside an iframe is read when its own site is granted too. The values of fields that a page marks as passwords, one-time codes or payment details are hidden",
    enabledByDefault: true,
  },
  {
    id: "click-page-element",
    name: "Click Page Element",
    description: `Allows the MCP server to click, double-click, triple-click and right-click links, buttons and any other point of web pages, which can send forms and open tabs. ${PAGE_ACTION_SCOPE}`,
    enabledByDefault: false,
    actsOnPages: true,
  },
  {
    id: "hover-page-element",
    name: "Hover Page Element",
    description: `Allows the MCP server to move the pointer over the elements of web pages, which can open menus. ${PAGE_ACTION_SCOPE}`,
    enabledByDefault: false,
    actsOnPages: true,
  },
  {
    id: "drag-page-element",
    name: "Drag Page Element",
    description: `Allows the MCP server to drag and drop the elements of web pages, which can move or change things there. ${PAGE_ACTION_SCOPE}`,
    enabledByDefault: false,
    actsOnPages: true,
  },
  {
    id: "type-in-page-element",
    name: "Type in Page Element",
    description: `Allows the MCP server to fill in the text fields of web pages. Fields that a page marks as passwords, one-time codes or payment details are refused, except on this computer (localhost). ${PAGE_ACTION_SCOPE}`,
    enabledByDefault: false,
    actsOnPages: true,
  },
  {
    id: "select-page-options",
    name: "Select Page Options",
    description: `Allows the MCP server to choose options in the lists of web pages. Lists that a page marks as payment details are refused, except on this computer (localhost). ${PAGE_ACTION_SCOPE}`,
    enabledByDefault: false,
    actsOnPages: true,
  },
  {
    id: "press-page-key",
    name: "Press Page Key",
    description: `Allows the MCP server to press any key in web pages, with their keyboard shortcuts, which can send forms and delete text. The clipboard and the shortcuts of Firefox stay out of reach. ${PAGE_ACTION_SCOPE}`,
    enabledByDefault: false,
    actsOnPages: true,
  },
  {
    id: "upload-page-files",
    name: "Upload Page Files",
    description: `Allows the MCP server to send files of your computer to websites: only those of the folders you named in its own settings (UPLOAD_FOLDERS), none by default. Also the screenshots that you allowed it to take. ${PAGE_ACTION_SCOPE}`,
    enabledByDefault: false,
    actsOnPages: true,
  },
  {
    id: "scroll-page",
    name: "Scroll Page",
    description: `Allows the MCP server to scroll web pages. ${PAGE_ACTION_SCOPE}`,
    enabledByDefault: false,
    actsOnPages: true,
  },
  {
    id: "read-tab-console",
    name: "Read Tab Console",
    description: `Allows the MCP server to read what web pages write in their console, with their errors, which can hold any data that a page works with. ${DEBUGGING_SCOPE}`,
    enabledByDefault: false,
    debugsPages: true,
  },
  {
    id: "read-tab-requests",
    name: "Read Tab Requests",
    description: `Allows the MCP server to read the network requests of web pages: address, method, type, status, size, duration, errors and headers. The values in the addresses and most headers, cookies and authorizations included, are always hidden. To turn it on also lets the extension observe the requests to these sites, for which Firefox asks nothing. ${DEBUGGING_SCOPE}`,
    enabledByDefault: false,
    debugsPages: true,
    permissions: ["webRequest"],
  },
  {
    id: "read-request-body",
    name: "Read Request Body",
    description: `Allows the MCP server to read what the pages of this computer (localhost) send to it and receive from it: the text content of their requests and of the answers, made while this is on and "Read Tab Requests" captures them. Never for any other site. To turn it on also lets the extension intercept requests, which it only uses to copy these answers, and for which Firefox asks nothing. ${DEBUGGING_SCOPE}`,
    enabledByDefault: false,
    debugsPages: true,
    permissions: ["webRequest", "webRequestBlocking"],
  },
];

// Map command names to tool IDs
export const COMMAND_TO_TOOL_ID: Record<ServerMessageRequest["cmd"], string> = {
  "open-tab": "open-browser-tab",
  "close-tabs": "close-browser-tabs",
  "get-tab-list": "get-list-of-open-tabs",
  "get-browser-recent-history": "get-recent-browser-history",
  "get-tab-content": "get-tab-web-content",
  "reorder-tabs": "reorder-browser-tabs",
  "find-highlight": "find-highlight-in-browser-tab",
  "group-tabs": "reorder-browser-tabs",
  "capture-screenshot": "capture-tab-screenshot",
  "navigate-tab": "navigate-browser-tab",
  "resize-window": "resize-browser-window",
  "read-page": "read-page-elements",
  "search-page": "read-page-elements",
  "click-element": "click-page-element",
  "click-with-modifiers": "click-page-element",
  "hover-element": "hover-page-element",
  "drag-element": "drag-page-element",
  "type-text": "type-in-page-element",
  "insert-text": "type-in-page-element",
  "select-options": "select-page-options",
  "press-key": "press-page-key",
  "check-upload": "upload-page-files",
  "upload-files": "upload-page-files",
  "scroll-page": "scroll-page",
  "read-tab-console": "read-tab-console",
  "read-tab-requests": "read-tab-requests",
  "read-request-body": "read-request-body",
};

// Storage schema for tool settings
export interface ToolSettings {
  [toolId: string]: boolean;
}

// Audit log entry interface
export interface AuditLogEntry {
  toolId: string;
  command: string;
  timestamp: number;
  url?: string;
  // For the tools that have several
  action?: string;
}

// Up to 1.5.3, everything was stored in a single "config" object
interface LegacyConfig {
  secret?: string;
  toolSettings?: ToolSettings;
  domainDenyList?: string[];
  ports?: number[];
  auditLog?: AuditLogEntry[];
}

export function toolStorageKey(toolId: string): string {
  return `toolEnabled:${toolId}`;
}

let migration: Promise<void> | undefined;

/**
 * Moves the settings of the legacy "config" object to one key each, then removes it: a
 * replaced secret or a cleared audit log must not stay in storage.
 *
 * The background and the options pages share the storage, hence the Web Lock, and nothing
 * may be read or written before this resolves. Values already under their own key are
 * newer (the previous attempt was interrupted), so they win.
 */
function migrateLegacyConfig(): Promise<void> {
  migration ??= navigator.locks
    .request("legacy-config", async () => {
      const { config }: { config?: LegacyConfig } =
        await browser.storage.local.get("config");
      if (!config) {
        return;
      }

      const { toolSettings, ...settings } = config;
      const legacy: Record<string, unknown> = { ...settings };
      for (const [toolId, enabled] of Object.entries(toolSettings ?? {})) {
        legacy[toolStorageKey(toolId)] = enabled;
      }
      const newer = await browser.storage.local.get(Object.keys(legacy));
      Object.keys(newer).forEach((key) => delete legacy[key]);
      await browser.storage.local.set(legacy);
      await browser.storage.local.remove("config");
    })
    .catch((error) => {
      migration = undefined;
      throw error;
    });
  return migration;
}

async function readSetting<T>(key: string, defaultValue: T): Promise<T> {
  await migrateLegacyConfig();
  const stored = await browser.storage.local.get(key);
  return stored[key] ?? defaultValue;
}

async function writeSetting(key: string, value: unknown): Promise<void> {
  await migrateLegacyConfig();
  await browser.storage.local.set({ [key]: value });
}

/**
 * Gets the default tool settings
 */
export function getDefaultToolSettings(): ToolSettings {
  const settings: ToolSettings = {};
  AVAILABLE_TOOLS.forEach((tool) => {
    settings[tool.id] = tool.enabledByDefault;
  });
  return settings;
}

/**
 * Gets the secret from storage
 * @returns A Promise that resolves with the secret
 */
export async function getSecret(): Promise<string> {
  return readSetting("secret", "");
}

/**
 * Generates a new secret and saves it to storage
 * @returns A Promise that resolves with the new secret
 */
export async function generateSecret(): Promise<string> {
  const secret = crypto.randomUUID();
  await writeSetting("secret", secret);
  return secret;
}

/**
 * Checks if a tool is enabled
 * @param toolId The ID of the tool to check
 * @returns A Promise that resolves with true if the tool is enabled, false otherwise
 */
export async function isToolEnabled(toolId: string): Promise<boolean> {
  const tool = AVAILABLE_TOOLS.find((t) => t.id === toolId);
  if (!tool) {
    return false;
  }
  return readSetting(toolStorageKey(toolId), tool.enabledByDefault);
}

/**
 * Checks if a command is allowed based on the tool permissions
 * @param command The command to check
 * @returns A Promise that resolves with true if the command is allowed, false otherwise
 */
export async function isCommandAllowed(
  command: ServerMessageRequest["cmd"]
): Promise<boolean> {
  const toolId = COMMAND_TO_TOOL_ID[command];
  if (!toolId) {
    console.error(`Unknown command: ${command}`);
    return false;
  }
  return isToolEnabled(toolId);
}

/**
 * Sets the enabled status of a tool
 * @param toolId The ID of the tool to update
 * @param enabled Whether the tool should be enabled
 * @returns A Promise that resolves when the setting is saved
 */
export async function setToolEnabled(
  toolId: string,
  enabled: boolean
): Promise<void> {
  await writeSetting(toolStorageKey(toolId), enabled);
}

/**
 * Gets all tool settings
 * @returns A Promise that resolves with the current tool settings
 */
export async function getAllToolSettings(): Promise<ToolSettings> {
  const settings = getDefaultToolSettings();
  await Promise.all(
    Object.keys(settings).map(async (toolId) => {
      settings[toolId] = await isToolEnabled(toolId);
    })
  );
  return settings;
}

/**
 * Gets the domain deny list
 * @returns A Promise that resolves with the domain deny list
 */
export async function getDomainDenyList(): Promise<string[]> {
  return readSetting("domainDenyList", []);
}

/**
 * Sets the domain deny list
 * @param domains Array of domains to deny
 * @returns A Promise that resolves when the setting is saved
 */
export async function setDomainDenyList(domains: string[]): Promise<void> {
  await writeSetting("domainDenyList", domains);
}

/**
 * Checks if a domain is in the deny list
 * @param url The URL to check
 * @returns A Promise that resolves with true if the domain is in the deny list, false otherwise.
 * It rejects when the list cannot be read, so that callers do not act on the page
 */
export async function isDomainInDenyList(url: string): Promise<boolean> {
  return isDeniedBy(await getDomainDenyList(), url);
}

/**
 * Checks if a domain is in a deny list that was read before
 */
export function isDeniedBy(denyList: string[], url: string): boolean {
  // "example.com." is the same site as "example.com"
  const domain = new URL(url).hostname.toLowerCase().replace(/\.$/, "");
  return denyList.some((deniedDomain) => {
    const denied = deniedDomain.toLowerCase();
    return domain === denied || domain.endsWith(`.${denied}`);
  });
}

/**
 * Gets the WebSocket ports to look for MCP servers on, beyond WS_PORT_RANGE
 * @returns A Promise that resolves with the ports list
 */
export async function getExtraPorts(): Promise<number[]> {
  const ports = await readSetting<number[]>("ports", []);
  return ports.filter((port) => !WS_PORT_RANGE.includes(port));
}

/**
 * Sets the extra WebSocket ports list
 * @param ports Array of port numbers
 * @returns A Promise that resolves when the setting is saved
 */
export async function setExtraPorts(ports: number[]): Promise<void> {
  await writeSetting("ports", ports);
}

// The background page appends while an options page clears: only a Web Lock orders the two
function withAuditLogLock(update: () => Promise<void>): Promise<void> {
  return navigator.locks.request("audit-log", update);
}

/**
 * Adds an entry to the audit log
 * @param entry The audit log entry to add
 * @returns A Promise that resolves when the entry is saved
 */
export async function addAuditLogEntry(entry: AuditLogEntry): Promise<void> {
  await withAuditLogLock(async () => {
    const auditLog = [entry, ...(await getAuditLog())];
    await writeSetting("auditLog", auditLog.slice(0, AUDIT_LOG_SIZE_LIMIT));
  });
}

/**
 * Gets the audit log entries
 * @returns A Promise that resolves with the audit log entries
 */
export async function getAuditLog(): Promise<AuditLogEntry[]> {
  return readSetting("auditLog", []);
}

/**
 * Clears the audit log
 * @returns A Promise that resolves when the audit log is cleared
 */
export async function clearAuditLog(): Promise<void> {
  await withAuditLogLock(() => writeSetting("auditLog", []));
}

/**
 * Gets the tool name by tool ID
 * @param toolId The tool ID to look up
 * @returns The tool name or the tool ID if not found
 */
export function getToolNameById(toolId: string): string {
  const tool = AVAILABLE_TOOLS.find((t) => t.id === toolId);
  return tool ? tool.name : toolId;
}
