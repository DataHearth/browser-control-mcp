/**
 * Options page script for Browser Control MCP extension
 */
import {
  getSecret,
  generateSecret,
  AVAILABLE_TOOLS,
  getAllToolSettings,
  setToolEnabled,
  getDomainDenyList,
  setDomainDenyList,
  getExtraPorts,
  setExtraPorts,
  getAuditLog,
  clearAuditLog,
  getToolNameById,
} from "./extension-config";
import { getDxtUrl } from "./dxt-link";
import { getHostPattern, getSite } from "./url-policy";

const dxtLink = document.getElementById("dxt-link") as HTMLAnchorElement;
dxtLink.href = getDxtUrl(
  browser.runtime.getManifest().browser_specific_settings?.gecko?.update_url
);

const secretDisplay = document.getElementById(
  "secret-display"
) as HTMLDivElement;
const copyButton = document.getElementById("copy-button") as HTMLButtonElement;
const regenerateButton = document.getElementById(
  "regenerate-button"
) as HTMLButtonElement;
const confirmRegenerateButton = document.getElementById(
  "confirm-regenerate"
) as HTMLButtonElement;
const cancelRegenerateButton = document.getElementById(
  "cancel-regenerate"
) as HTMLButtonElement;
const regenerateWarning = document.getElementById(
  "regenerate-warning"
) as HTMLParagraphElement;
const statusElement = document.getElementById("status") as HTMLDivElement;
const toolSettingsContainer = document.getElementById(
  "tool-settings-container"
) as HTMLDivElement;
const domainDenyListTextarea = document.getElementById(
  "domain-deny-list"
) as HTMLTextAreaElement;
const saveDomainListsButton = document.getElementById(
  "save-domain-lists"
) as HTMLButtonElement;
const domainStatusElement = document.getElementById(
  "domain-status"
) as HTMLDivElement;
const portsInput = document.getElementById("ports-input") as HTMLInputElement;
const savePortsButton = document.getElementById(
  "save-ports"
) as HTMLButtonElement;
const portsStatusElement = document.getElementById(
  "ports-status"
) as HTMLDivElement;
const auditLogContainer = document.getElementById(
  "audit-log-container"
) as HTMLDivElement;
const clearAuditLogButton = document.getElementById(
  "clear-audit-log"
) as HTMLButtonElement;
const auditLogStatusElement = document.getElementById(
  "audit-log-status"
) as HTMLDivElement;

/**
 * Loads the secret from storage and displays it
 */
async function loadSecret() {
  try {
    const secret = await getSecret();

    // Check if secret exists
    if (secret) {
      secretDisplay.textContent = secret;
    } else {
      secretDisplay.textContent =
        "No secret found. Please reinstall the extension.";
      secretDisplay.dataset.error = "";
      copyButton.disabled = true;
    }
  } catch (error) {
    console.error("Error loading secret:", error);
    secretDisplay.textContent =
      "Error loading secret. Please check console for details.";
    secretDisplay.dataset.error = "";
    copyButton.disabled = true;
  }
}

/**
 * Copies the secret to clipboard
 */
async function copyToClipboard(event: MouseEvent) {
  if (!event.isTrusted) {
    return;
  }
  try {
    const secret = secretDisplay.textContent;
    if (
      !secret ||
      secret === "Loading..." ||
      secret.includes("No secret found") ||
      secret.includes("Error loading")
    ) {
      return;
    }

    await navigator.clipboard.writeText(secret);

    // Show success message
    statusElement.textContent = "Secret copied to clipboard!";
    setTimeout(() => {
      statusElement.textContent = "";
    }, 3000);
  } catch (error) {
    console.error("Error copying to clipboard:", error);
    statusElement.textContent = "Failed to copy to clipboard";
    statusElement.dataset.error = "";
    setTimeout(() => {
      statusElement.textContent = "";
      delete statusElement.dataset.error;
    }, 3000);
  }
}

/**
 * Shows or hides the confirmation of the key's replacement
 */
function toggleRegenerateConfirmation(shown: boolean) {
  copyButton.hidden = shown;
  regenerateButton.hidden = shown;
  confirmRegenerateButton.hidden = !shown;
  cancelRegenerateButton.hidden = !shown;
  regenerateWarning.hidden = !shown;
}

/**
 * Replaces the secret. The background script follows the change on its own.
 */
async function regenerateSecret(event: MouseEvent) {
  if (!event.isTrusted) {
    return;
  }
  toggleRegenerateConfirmation(false);
  try {
    await generateSecret();
    await loadSecret();
    statusElement.textContent = "New key: copy it to your MCP clients.";
  } catch (error) {
    console.error("Error regenerating secret:", error);
    statusElement.textContent = "Failed to regenerate the key";
    statusElement.dataset.error = "";
  }
  setTimeout(() => {
    statusElement.textContent = "";
    delete statusElement.dataset.error;
  }, 5000);
}

/**
 * Creates the tool settings UI
 */
async function createToolSettingsUI() {
  const toolSettings = await getAllToolSettings();

  // Clear existing content
  toolSettingsContainer.innerHTML = "";

  // Create a toggle switch for each tool
  AVAILABLE_TOOLS.forEach((tool) => {
    const isEnabled = toolSettings[tool.id];

    const toolRow = document.createElement("div");
    toolRow.className =
      "flex items-center justify-between border-b border-line py-2.5 last:border-b-0";

    const labelContainer = document.createElement("div");
    labelContainer.className = "flex-1 pr-5";

    const toolName = document.createElement("div");
    toolName.className = "font-semibold";
    toolName.textContent = tool.name;

    const toolDescription = document.createElement("div");
    toolDescription.className = "text-sm text-muted";
    toolDescription.textContent = tool.description;

    labelContainer.appendChild(toolName);
    labelContainer.appendChild(toolDescription);

    const toggleContainer = document.createElement("label");
    toggleContainer.className = "relative inline-block h-5 w-9";

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "peer sr-only";
    checkbox.checked = isEnabled;
    checkbox.dataset.toolId = tool.id;
    checkbox.addEventListener("change", handleToolToggle);

    const slider = document.createElement("span");
    slider.className =
      "absolute inset-0 cursor-pointer rounded-full border border-line bg-fill-active transition-colors " +
      "before:absolute before:top-0.5 before:left-0.5 before:size-3.5 before:rounded-full before:bg-current before:transition-transform " +
      "peer-checked:border-transparent peer-checked:bg-accent peer-checked:before:translate-x-4 peer-checked:before:bg-on-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent";

    toggleContainer.appendChild(checkbox);
    toggleContainer.appendChild(slider);

    toolRow.appendChild(labelContainer);
    toolRow.appendChild(toggleContainer);

    toolSettingsContainer.appendChild(toolRow);
  });
}

/**
 * Handles toggling a tool on/off
 */
async function handleToolToggle(event: Event) {
  const checkbox = event.target as HTMLInputElement;
  const toolId = checkbox.dataset.toolId;
  const isEnabled = checkbox.checked;

  if (!toolId) {
    console.error("Tool ID not found");
    return;
  }

  try {
    // Before anything asynchronous: Firefox only takes this from a click
    const { permissions } =
      AVAILABLE_TOOLS.find(({ id }) => id === toolId) ?? {};
    if (
      isEnabled &&
      permissions &&
      !(await browser.permissions.request({ permissions }))
    ) {
      checkbox.checked = false;
      return;
    }
    await setToolEnabled(toolId, isEnabled);
    // No status message displayed
  } catch (error) {
    console.error("Error saving tool setting:", error);

    // Revert the checkbox state
    checkbox.checked = !isEnabled;
  }
}

/**
 * Loads the domain lists from storage and displays them
 */
async function loadDomainLists() {
  try {
    // Load deny list
    const denyList = await getDomainDenyList();
    domainDenyListTextarea.value = denyList.join("\n");
  } catch (error) {
    console.error("Error loading domain lists:", error);
    domainStatusElement.textContent =
      "Error loading domain lists. Please check console for details.";
    domainStatusElement.dataset.error = "";
    setTimeout(() => {
      domainStatusElement.textContent = "";
      delete domainStatusElement.dataset.error;
    }, 3000);
  }
}

/**
 * Saves the domain lists to storage
 */
async function saveDomainLists(event: MouseEvent) {
  if (!event.isTrusted) {
    return;
  }

  try {
    // Parse deny list (split by newlines and filter out empty lines)
    const denyListText = domainDenyListTextarea.value.trim();
    const denyList = denyListText
      ? denyListText
          .split("\n")
          .map((domain) => domain.trim())
          .filter(Boolean)
      : [];

    // Save to storage
    await setDomainDenyList(denyList);

    // Show success message
    domainStatusElement.textContent = "Domain deny list saved successfully!";
    delete domainStatusElement.dataset.error;
    setTimeout(() => {
      domainStatusElement.textContent = "";
    }, 3000);
  } catch (error) {
    console.error("Error saving domain lists:", error);
    domainStatusElement.textContent = "Failed to save domain lists";
    domainStatusElement.dataset.error = "";
    setTimeout(() => {
      domainStatusElement.textContent = "";
      delete domainStatusElement.dataset.error;
    }, 3000);
  }
}

/**
 * Loads the ports from storage and displays them
 */
async function loadPorts() {
  try {
    const ports = await getExtraPorts();
    portsInput.value = ports.join(", ");
  } catch (error) {
    console.error("Error loading ports:", error);
    portsStatusElement.textContent =
      "Error loading ports. Please check console for details.";
    portsStatusElement.dataset.error = "";
    setTimeout(() => {
      portsStatusElement.textContent = "";
      delete portsStatusElement.dataset.error;
    }, 3000);
  }
}

/**
 * Saves the ports to storage
 */
async function savePorts(event: MouseEvent) {
  if (!event.isTrusted) {
    return;
  }

  try {
    // Parse ports (split by commas and filter out empty values)
    const portsText = portsInput.value.trim();
    const portStrings = portsText
      ? portsText
          .split(",")
          .map((port) => port.trim())
          .filter(Boolean)
      : [];

    // Validate and convert to numbers
    const ports: number[] = [];
    for (const portStr of portStrings) {
      const port = parseInt(portStr, 10);
      if (isNaN(port) || port < 1 || port > 65535) {
        throw new Error(
          `Invalid port number: ${portStr}. Ports must be between 1 and 65535.`
        );
      }
      ports.push(port);
    }

    // Save to storage
    await setExtraPorts(ports);

    // The background page ends the captures first
    await browser.runtime.sendMessage({ type: "reload-extension" });
  } catch (error) {
    console.error("Error saving ports:", error);
    portsStatusElement.textContent =
      error instanceof Error ? error.message : "Failed to save ports";
    portsStatusElement.dataset.error = "";
    setTimeout(() => {
      portsStatusElement.textContent = "";
      delete portsStatusElement.dataset.error;
    }, 3000);
  }
}

/**
 * Replaces the audit log with a message
 */
function showAuditLogMessage(text: string) {
  const message = document.createElement("div");
  message.className = "p-5 text-center text-muted italic";
  message.textContent = text;
  auditLogContainer.replaceChildren(message);
}

/**
 * Loads the audit log from storage and displays it
 */
async function loadAuditLog() {
  try {
    const auditLog = await getAuditLog();

    // Clear existing content
    auditLogContainer.innerHTML = "";

    if (auditLog.length === 0) {
      // Show empty state
      showAuditLogMessage("No tool usage recorded yet.");
      return;
    }

    // Create table
    const table = document.createElement("table");
    table.className = "mt-2.5 w-full text-left text-sm";

    // Create header
    const thead = document.createElement("thead");
    const headerRow = document.createElement("tr");

    const headers = ["Tool", "Timestamp", "Domain"];
    headers.forEach((headerText) => {
      const th = document.createElement("th");
      th.className = "border-b border-line bg-fill px-3 py-2 font-semibold";
      th.textContent = headerText;
      headerRow.appendChild(th);
    });

    thead.appendChild(headerRow);
    table.appendChild(thead);

    // Create body
    const tbody = document.createElement("tbody");

    auditLog.forEach((entry) => {
      const row = document.createElement("tr");
      row.className = "*:border-b *:border-line *:px-3 *:py-2";

      // Tool name
      const toolCell = document.createElement("td");
      toolCell.textContent =
        getToolNameById(entry.toolId) +
        (entry.action ? ` (${entry.action})` : "");
      row.appendChild(toolCell);

      // Timestamp
      const timestampCell = document.createElement("td");
      timestampCell.className = "text-xs whitespace-nowrap";
      const date = new Date(entry.timestamp);
      timestampCell.textContent = date.toLocaleString();
      row.appendChild(timestampCell);

      // URL Domain
      const urlCell = document.createElement("td");
      urlCell.className = "max-w-50 truncate font-mono text-xs";
      if (entry.url) {
        // Show only the domain part of the URL
        try {
          const urlObj = new URL(entry.url);
          urlCell.textContent = urlObj.hostname;
        } catch (e) {
          console.error("Invalid URL in audit log entry:", e);
          urlCell.textContent = "Invalid URL";
        }
      } else {
        urlCell.textContent = "-";
      }
      row.appendChild(urlCell);

      tbody.appendChild(row);
    });

    table.appendChild(tbody);
    auditLogContainer.appendChild(table);
  } catch (error) {
    console.error("Error loading audit log:", error);
    showAuditLogMessage(
      "Error loading audit log. Please check console for details."
    );
  }
}

/**
 * Clears the audit log
 */
async function handleClearAuditLog(event: MouseEvent) {
  if (!event.isTrusted) {
    return;
  }

  try {
    await clearAuditLog();

    // Reload the audit log display
    await loadAuditLog();

    // Show success message
    auditLogStatusElement.textContent = "Audit log cleared successfully!";
    delete auditLogStatusElement.dataset.error;
    setTimeout(() => {
      auditLogStatusElement.textContent = "";
    }, 3000);
  } catch (error) {
    console.error("Error clearing audit log:", error);
    auditLogStatusElement.textContent = "Failed to clear audit log";
    auditLogStatusElement.dataset.error = "";
    setTimeout(() => {
      auditLogStatusElement.textContent = "";
      delete auditLogStatusElement.dataset.error;
    }, 3000);
  }
}

/**
 * Initializes the collapsible sections
 */
function initializeCollapsibleSections() {
  const sectionHeaders = document.querySelectorAll(".section-container > h2");

  sectionHeaders.forEach((header) => {
    // Add click event listener to toggle section visibility
    header.addEventListener("click", (event) => {
      event.preventDefault();

      // Toggle the collapsed class on the header
      header.classList.toggle("collapsed");

      // Toggle the collapsed class on the section content
      const sectionContent = header.nextElementSibling as HTMLElement;
      sectionContent.classList.toggle("collapsed");
    });
  });
}

async function showPermissionRequest(url: string) {
  const site = getSite(url);
  const hostPattern = getHostPattern(url);
  const toolSettings = await getAllToolSettings();
  const toolsTurnedOn = AVAILABLE_TOOLS.filter(({ id }) => toolSettings[id]);
  const actionTools = toolsTurnedOn
    .filter(({ actsOnPages }) => actsOnPages)
    .map(({ name }) => name);
  const debuggingTools = toolsTurnedOn
    .filter(({ debugsPages }) => debugsPages)
    .map(({ name }) => name);

  // Show the modal and hide the main content
  const modal = document.getElementById("permission-modal") as HTMLDivElement;
  const mainContent = document.getElementById("main-content") as HTMLDivElement;
  const domainElement = document.getElementById(
    "permission-domain"
  ) as HTMLDivElement;
  const grantBtn = document.getElementById("grant-btn") as HTMLButtonElement;
  const cancelBtn = document.getElementById("cancel-btn") as HTMLButtonElement;
  const permissionText = document.getElementById(
    "permission-text"
  ) as HTMLParagraphElement;

  // Set the site in the modal
  domainElement.textContent = site;

  // Update permission text for URL permission
  permissionText.textContent =
    "This will allow the extension to interact with every page of this host, on every port, as requested by the MCP server. It can read their text, their links and what their form fields contain." +
    (actionTools.length > 0
      ? ` It will also let the MCP server act on these pages, in the tabs it opened, with the tools you turned on: ${actionTools.join(", ")}.`
      : "") +
    (debuggingTools.length > 0
      ? ` In the tabs it opened, and in those that you allow with the toolbar button, it will also let the MCP server read what happens behind these pages, such as console messages and network requests to this host, with the tools you turned on: ${debuggingTools.join(", ")}. Not every secret in them can be recognized and hidden.`
      : "");

  // Show modal and blur main content
  modal.classList.remove("hidden");
  mainContent.classList.add("modal-open");

  // Handle grant permission button click
  const handleGrant = async () => {
    try {
      const granted = await browser.permissions.request({
        origins: [hostPattern],
      });

      if (granted) {
        // Permission granted, close the window or redirect back
        window.close();
      } else {
        // Permission denied, hide modal and show main content
        hidePermissionModal();
      }
    } catch (error) {
      console.error("Error requesting permission:", error);
      hidePermissionModal();
    }
  };

  // Handle cancel button click
  const handleCancel = () => {
    hidePermissionModal();
  };

  // Add event listeners
  grantBtn.addEventListener("click", handleGrant);
  cancelBtn.addEventListener("click", handleCancel);

  // Store references to remove listeners later
  (window as any).permissionHandlers = {
    handleGrant,
    handleCancel,
    grantBtn,
    cancelBtn,
  };
}

function showGlobalPermissionRequest(permissions: string[]) {
  // Show the modal and hide the main content
  const modal = document.getElementById("permission-modal") as HTMLDivElement;
  const mainContent = document.getElementById("main-content") as HTMLDivElement;
  const domainElement = document.getElementById(
    "permission-domain"
  ) as HTMLDivElement;
  const grantBtn = document.getElementById("grant-btn") as HTMLButtonElement;
  const cancelBtn = document.getElementById("cancel-btn") as HTMLButtonElement;
  const permissionText = document.getElementById(
    "permission-text"
  ) as HTMLParagraphElement;

  // Set the permissions in the modal
  domainElement.textContent = permissions.join(", ");

  // Update permission text for global permissions
  permissionText.textContent =
    "This will allow the extension to use these browser capabilities as requested by the MCP server.";

  // Show modal and blur main content
  modal.classList.remove("hidden");
  mainContent.classList.add("modal-open");

  // Handle grant permission button click
  const handleGrant = async () => {
    try {
      const granted = await browser.permissions.request({
        permissions:
          permissions as browser.permissions.Permissions["permissions"],
      });

      if (granted) {
        // Permission granted, close the window or redirect back
        window.close();
      } else {
        // Permission denied, hide modal and show main content
        hidePermissionModal();
      }
    } catch (error) {
      console.error("Error requesting permission:", error);
      hidePermissionModal();
    }
  };

  // Handle cancel button click
  const handleCancel = () => {
    hidePermissionModal();
  };

  // Add event listeners
  grantBtn.addEventListener("click", handleGrant);
  cancelBtn.addEventListener("click", handleCancel);

  // Store references to remove listeners later
  (window as any).permissionHandlers = {
    handleGrant,
    handleCancel,
    grantBtn,
    cancelBtn,
  };
}

function hidePermissionModal() {
  const modal = document.getElementById("permission-modal") as HTMLDivElement;
  const mainContent = document.getElementById("main-content") as HTMLDivElement;

  // Hide modal and restore main content
  modal.classList.add("hidden");
  mainContent.classList.remove("modal-open");

  // Clean up event listeners
  const handlers = (window as any).permissionHandlers;
  if (handlers) {
    handlers.grantBtn.removeEventListener("click", handlers.handleGrant);
    handlers.cancelBtn.removeEventListener("click", handlers.handleCancel);
    delete (window as any).permissionHandlers;
  }
}

// Initialize the page
copyButton.addEventListener("click", copyToClipboard);
regenerateButton.addEventListener("click", () =>
  toggleRegenerateConfirmation(true)
);
cancelRegenerateButton.addEventListener("click", () =>
  toggleRegenerateConfirmation(false)
);
confirmRegenerateButton.addEventListener("click", regenerateSecret);
saveDomainListsButton.addEventListener("click", saveDomainLists);
savePortsButton.addEventListener("click", savePorts);
clearAuditLogButton.addEventListener("click", handleClearAuditLog);
document.addEventListener("DOMContentLoaded", () => {
  loadSecret();
  createToolSettingsUI();
  loadDomainLists();
  loadPorts();
  loadAuditLog();
  initializeCollapsibleSections();

  // Ensure modal is hidden by default
  const modal = document.getElementById("permission-modal") as HTMLDivElement;
  const mainContent = document.getElementById("main-content") as HTMLDivElement;
  modal.classList.add("hidden");
  mainContent.classList.remove("modal-open");

  const params = new URLSearchParams(window.location.search);
  const requestUrl = params.get("requestUrl");
  const requestPermissions = params.get("requestPermissions");

  if (requestUrl) {
    // Show UI for requesting permission for the site of this URL
    showPermissionRequest(requestUrl).catch((error) => {
      console.error("Error showing the permission request:", error);
    });
  } else if (requestPermissions) {
    // Show UI for requesting global permissions
    try {
      const permissions = JSON.parse(decodeURIComponent(requestPermissions));
      showGlobalPermissionRequest(permissions);
    } catch (error) {
      console.error("Error parsing requestPermissions:", error);
    }
  }

  // Add interval to refresh the audit log every 5 seconds:
  setInterval(() => {
    loadAuditLog();
  }, 5000);
});
