import type {
  CaptureScreenshotServerMessage,
  ServerMessageRequest,
} from "@browser-control-mcp/common";
import { WebsocketClient } from "./client";
import {
  isCommandAllowed,
  isDomainInDenyList,
  COMMAND_TO_TOOL_ID,
  addAuditLogEntry,
  getToolNameById,
} from "./extension-config";
import {
  hasCaptureConsent,
  markTabAsAwaitingConsent,
  revokeCaptureConsent,
} from "./capture-consent";
import { getCaptureRect } from "./capture-region";
import {
  readCapturedBody,
  readTabConsole,
  readTabRequests,
} from "./debug-captures";
import { navigateTab, openTab } from "./navigation";
import { resizeWindow } from "./own-windows";
import { checkTabAccess } from "./page-access";
import { checkUpload, performAction, scrollPage } from "./page-actions";
import { readPage } from "./page-reader";
import { getWebOrigin } from "./url-policy";

// Time to let a newly foregrounded tab paint before capturing it
const TAB_PAINT_DELAY_MS = 250;

export class MessageHandler {
  private client: WebsocketClient;

  constructor(client: WebsocketClient) {
    this.client = client;
  }

  public async handleDecodedMessage(req: ServerMessageRequest): Promise<void> {
    const isAllowed = await isCommandAllowed(req.cmd);
    if (!isAllowed) {
      throw new Error(
        `Command '${req.cmd}' is disabled in extension settings, so nothing was done. The user can turn on ` +
          `"${getToolNameById(COMMAND_TO_TOOL_ID[req.cmd])}" under "Tool Permissions", on the options page of the extension.`
      );
    }

    // One entry for each use of a tool: the content of the files comes next, unless this fails
    if (req.cmd !== "check-upload") {
      this.addAuditLogForReq(req);
    }

    switch (req.cmd) {
      case "open-tab":
        await this.client.sendResourceToServer({
          resource: "opened-tab-id",
          correlationId: req.correlationId,
          tabId: await openTab(req),
        });
        break;
      case "close-tabs":
        await this.closeTabs(req.correlationId, req.tabIds);
        break;
      case "get-tab-list":
        await this.sendTabs(req.correlationId);
        break;
      case "get-browser-recent-history":
        await this.sendRecentHistory(req.correlationId, req.searchQuery);
        break;
      case "get-tab-content":
        await this.sendTabsContent(req.correlationId, req.tabId, req.offset);
        break;
      case "reorder-tabs":
        await this.reorderTabs(req.correlationId, req.tabOrder);
        break;
      case "find-highlight":
        await this.findAndHighlightText(
          req.correlationId,
          req.tabId,
          req.queryPhrase
        );
        break;
      case "group-tabs":
        await this.groupTabs(
          req.correlationId,
          req.tabIds,
          req.isCollapsed,
          req.groupColor as browser.tabGroups.Color,
          req.groupTitle
        );
        break;
      case "capture-screenshot":
        await this.captureScreenshot(req.correlationId, req);
        break;
      case "navigate-tab":
        await this.client.sendResourceToServer({
          resource: "tab-navigated",
          correlationId: req.correlationId,
          tabId: req.tabId,
          ...(await navigateTab(req)),
        });
        break;
      case "resize-window":
        await this.client.sendResourceToServer({
          resource: "window-resized",
          correlationId: req.correlationId,
          ...(await resizeWindow(req)),
        });
        break;
      case "read-page":
      case "search-page":
        await this.client.sendResourceToServer({
          resource: "page-elements",
          correlationId: req.correlationId,
          tabId: req.tabId,
          ...(await readPage(req)),
        });
        break;
      case "check-upload":
        await checkUpload(req).catch((error) => {
          this.addAuditLogForReq(req);
          throw error;
        });
        await this.client.sendResourceToServer({
          resource: "upload-checked",
          correlationId: req.correlationId,
        });
        break;
      case "click-element":
      case "click-with-modifiers":
      case "hover-element":
      case "drag-element":
      case "type-text":
      case "insert-text":
      case "select-options":
      case "press-key":
      case "upload-files":
        await this.client.sendResourceToServer({
          resource: "action-done",
          correlationId: req.correlationId,
          tabId: req.tabId,
          ...(await performAction(req)),
        });
        break;
      case "scroll-page":
        await this.client.sendResourceToServer({
          resource: "page-scrolled",
          correlationId: req.correlationId,
          tabId: req.tabId,
          ...(await scrollPage(req)),
        });
        break;
      case "read-tab-console":
        await this.client.sendResourceToServer({
          correlationId: req.correlationId,
          ...(await readTabConsole(req)),
        });
        break;
      case "read-tab-requests":
        await this.client.sendResourceToServer({
          correlationId: req.correlationId,
          ...(await readTabRequests(req)),
        });
        break;
      case "read-request-body":
        await this.client.sendResourceToServer({
          correlationId: req.correlationId,
          ...(await readCapturedBody(req)),
        });
        break;
      default:
        const _exhaustiveCheck: never = req;
        console.error("Invalid message received:", req);
    }
  }

  private async addAuditLogForReq(req: ServerMessageRequest) {
    // Get the URL in context (either from param or from the tab)
    let contextUrl: string | undefined;
    if ("url" in req && req.url) {
      contextUrl = req.url;
    } else if ("tabId" in req) {
      try {
        const tab = await browser.tabs.get(req.tabId);
        contextUrl = tab.url;
      } catch (error) {
        console.error("Failed to get tab URL for audit log:", error);
      }
    }

    const toolId = COMMAND_TO_TOOL_ID[req.cmd];
    const isDebugging =
      req.cmd === "read-tab-console" ||
      req.cmd === "read-tab-requests" ||
      req.cmd === "read-request-body";
    const auditEntry = {
      toolId,
      command: req.cmd,
      timestamp: Date.now(),
      // Only the site: these tools mask the rest of the address too
      url: isDebugging ? getWebOrigin(contextUrl) : contextUrl,
      ...(isDebugging && { action: "action" in req ? req.action : "read" }),
    };

    await addAuditLogEntry(auditEntry).catch((error) => {
      console.error("Failed to add audit log entry:", error);
    });
  }

  private async closeTabs(
    correlationId: string,
    tabIds: number[]
  ): Promise<void> {
    await browser.tabs.remove(tabIds);
    await this.client.sendResourceToServer({
      resource: "tabs-closed",
      correlationId,
    });
  }

  private async sendTabs(correlationId: string): Promise<void> {
    const tabs = await browser.tabs.query({});
    await this.client.sendResourceToServer({
      resource: "tabs",
      correlationId,
      tabs,
    });
  }

  private async sendRecentHistory(
    correlationId: string,
    searchQuery: string | null = null
  ): Promise<void> {
    const historyItems = await browser.history.search({
      text: searchQuery ?? "", // Search for all URLs (empty string matches everything)
      maxResults: 200, // Limit to 200 results
      startTime: 0, // Search from the beginning of time
    });
    const filteredHistoryItems = historyItems.filter((item) => {
      return !!item.url;
    });
    await this.client.sendResourceToServer({
      resource: "history",
      correlationId,
      historyItems: filteredHistoryItems,
    });
  }

  private async checkForGlobalPermission(permissions: string[]): Promise<void> {
    const granted = await browser.permissions.contains({
      permissions,
    });

    if (!granted) {
      // Open the options page with a URL parameter to request permission:
      const optionsUrl = browser.runtime.getURL("options.html");
      const urlWithParams = `${optionsUrl}?requestPermissions=${encodeURIComponent(
        JSON.stringify(permissions)
      )}`;

      await browser.tabs.create({ url: urlWithParams });
      throw new Error(
        `The user has not yet granted permission for the following operations: ${permissions.join(
          ", "
        )}. A dialog is now being opened to request permission. If the user grants permission, you can try the request again.`
      );
    }
  }

  private async sendTabsContent(
    correlationId: string,
    tabId: number,
    offset?: number
  ): Promise<void> {
    const { origin } = new URL(await checkTabAccess(tabId));

    const MAX_CONTENT_LENGTH = 50_000;
    const results = await browser.tabs.executeScript(tabId, {
      code: `
      (function () {
        // The tab may have navigated since its URL was checked
        if (location.origin !== ${JSON.stringify(origin)}) {
          return null;
        }

        function getLinks() {
          const linkElements = document.querySelectorAll('a[href]');
          return Array.from(linkElements).map(el => ({
            url: el.href,
            text: el.innerText.trim() || el.getAttribute('aria-label') || el.getAttribute('title') || ''
          })).filter(link => link.text !== '' && link.url.startsWith('https://') && !link.url.includes('#'));
        }

        function getTextContent() {
          let isTruncated = false;
          let text = document.body.innerText.substring(${Number(offset) || 0});
          if (text.length > ${MAX_CONTENT_LENGTH}) {
            text = text.substring(0, ${MAX_CONTENT_LENGTH});
            isTruncated = true;
          }
          return {
            text, isTruncated
          }
        }

        const textContent = getTextContent();

        return {
          links: getLinks(),
          fullText: textContent.text,
          isTruncated: textContent.isTruncated,
          totalLength: document.body.innerText.length
        };
      })();
    `,
    });
    if (!results[0]) {
      throw new Error(
        `Tab ${tabId} went to another site before its page could be read. Check its URL, then try again.`
      );
    }
    const { isTruncated, fullText, links, totalLength } = results[0];
    await this.client.sendResourceToServer({
      resource: "tab-content",
      tabId,
      correlationId,
      isTruncated,
      fullText,
      links,
      totalLength,
    });
  }

  private async reorderTabs(
    correlationId: string,
    tabOrder: number[]
  ): Promise<void> {
    // Reorder the tabs sequentially
    for (let newIndex = 0; newIndex < tabOrder.length; newIndex++) {
      const tabId = tabOrder[newIndex];
      await browser.tabs.move(tabId, { index: newIndex });
    }
    await this.client.sendResourceToServer({
      resource: "tabs-reordered",
      correlationId,
      tabOrder,
    });
  }

  private async findAndHighlightText(
    correlationId: string,
    tabId: number,
    queryPhrase: string
  ): Promise<void> {
    const tab = await browser.tabs.get(tabId);

    if (tab.url && (await isDomainInDenyList(tab.url))) {
      throw new Error(`Domain in tab URL is in the deny list`);
    }

    await this.checkForGlobalPermission(["find"]);

    const findResults = await browser.find.find(queryPhrase, {
      tabId,
      caseSensitive: true,
    });

    // If there are results, highlight them
    if (findResults.count > 0) {
      // But first, activate the tab. In firefox, this would also enable
      // auto-scrolling to the highlighted result.
      await browser.tabs.update(tabId, { active: true });
      browser.find.highlightResults({
        tabId,
      });
    }

    await this.client.sendResourceToServer({
      resource: "find-highlight-result",
      correlationId,
      noOfResults: findResults.count,
    });
  }

  private async captureScreenshot(
    correlationId: string,
    {
      tabId,
      format = "jpeg",
      quality = 70,
      scale = 1,
      region,
    }: CaptureScreenshotServerMessage
  ): Promise<void> {
    const tab = await browser.tabs.get(tabId);

    if (tab.url && (await isDomainInDenyList(tab.url))) {
      throw new Error(`Domain in tab URL is in the deny list`);
    }

    if (!hasCaptureConsent(tabId, tab.url)) {
      await markTabAsAwaitingConsent(tab, "screenshot");
      throw new Error(
        `The user has not authorized screenshots of tab ${tabId} ("${
          tab.title ?? tab.url
        }"). The extension's toolbar button is now marked with a "!" badge on that tab. ` +
          `Ask the user to click the Browser Control MCP button in the Firefox toolbar while that tab is open, then try again. ` +
          `The authorization covers only that tab, and ends when the tab loads a page or closes.`
      );
    }

    if (tab.windowId === undefined) {
      throw new Error(`Tab ${tabId} does not belong to a window`);
    }

    // captureVisibleTab() captures whichever tab is active in the window, and activeTab is
    // only granted for the tab the user clicked, so the target tab has to be foregrounded
    // first. Restore the previous tab afterwards so the capture is not disruptive.
    const restoreTabId = tab.active
      ? undefined
      : await this.activateTabForCapture(tabId, tab.windowId);

    try {
      const rect = region && (await getCaptureRect(tabId, region));
      // Firefox also enlarges the image with the zoom of the page, whose CSS pixels are larger
      const zoom = await browser.tabs.getZoom(tabId);
      let dataUrl: string;
      try {
        dataUrl = await browser.tabs.captureVisibleTab(tab.windowId, {
          format,
          quality,
          scale: scale / zoom,
          rect,
        });
      } catch (error) {
        // The browser is the real enforcer of the activeTab grant, so it can still refuse
        // even when the tracked consent looks valid. The next click must then grant it again.
        revokeCaptureConsent(tabId);
        await markTabAsAwaitingConsent(tab, "screenshot");
        throw new Error(
          `Firefox refused to capture tab ${tabId}: ${
            error instanceof Error ? error.message : String(error)
          }. Capturing with per-tab authorization requires Firefox 126 or later. ` +
            `Otherwise, ask the user to click the extension's toolbar button on that tab again.`
        );
      }
      const { mimeType, imageData } = parseImageDataUrl(dataUrl);
      await this.client.sendResourceToServer({
        resource: "screenshot",
        correlationId,
        tabId,
        imageData,
        mimeType,
      });
    } finally {
      if (restoreTabId !== undefined) {
        try {
          await browser.tabs.update(restoreTabId, { active: true });
        } catch (error) {
          console.error("Failed to restore the previously active tab:", error);
        }
      }
    }
  }

  // Foregrounds the tab to be captured, returning the tab that was active before, if any.
  private async activateTabForCapture(
    tabId: number,
    windowId: number
  ): Promise<number | undefined> {
    const [previouslyActive] = await browser.tabs.query({
      active: true,
      windowId,
    });
    await browser.tabs.update(tabId, { active: true });
    await new Promise((resolve) => setTimeout(resolve, TAB_PAINT_DELAY_MS));
    return previouslyActive?.id;
  }

  private async groupTabs(
    correlationId: string,
    tabIds: number[],
    isCollapsed: boolean,
    groupColor: browser.tabGroups.Color,
    groupTitle: string
  ): Promise<void> {
    const groupId = await browser.tabs.group({
      tabIds,
    });

    let tabGroup = await browser.tabGroups.update(groupId, {
      collapsed: isCollapsed,
      color: groupColor,
      title: groupTitle,
    });

    await this.client.sendResourceToServer({
      resource: "new-tab-group",
      correlationId,
      groupId: tabGroup.id,
    });
  }
}

function parseImageDataUrl(dataUrl: string): {
  mimeType: string;
  imageData: string;
} {
  const match = /^data:([^;,]+);base64,(.+)$/s.exec(dataUrl);
  if (!match) {
    throw new Error(
      "The browser returned a screenshot in an unexpected format"
    );
  }
  return { mimeType: match[1], imageData: match[2] };
}
