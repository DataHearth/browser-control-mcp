/**
 * Follows the tabs that the page tries to open, for the page agent. Firefox blocks those of a
 * click made by a script, which it does not take for one of the user: the background script then
 * opens them, after its own checks.
 */
import { replaceInPage } from "./page-overrides";

let blockedPopup: string | undefined;
let stopWatching: (() => void) | undefined;

/**
 * Starts to follow window.open(), until takeBlockedPopup()
 */
export function watchPopups(): void {
  takeBlockedPopup();
  let isWatching = true;
  const restore = replaceInPage(window, {
    open: (native) =>
      function (this: unknown, ...args: unknown[]) {
        const opened = Reflect.apply(native, this, args);
        if (isWatching && opened === null) {
          blockedPopup = addressOf(args[0]);
        }
        return opened;
      },
  });
  stopWatching = () => {
    // The page may have kept the method, or put its own around it
    isWatching = false;
    restore();
  };
}

/**
 * Stops following window.open()
 * @returns The last address that Firefox did not open
 */
export function takeBlockedPopup(): string | undefined {
  stopWatching?.();
  stopWatching = undefined;
  const popup = blockedPopup;
  blockedPopup = undefined;
  return popup;
}

// Anything else would run code of the page to become a text
function addressOf(address: unknown): string {
  const written = address instanceof URL ? address.href : address;
  return typeof written === "string" && written !== ""
    ? (URL.parse(written, document.baseURI)?.href ?? written)
    : "about:blank";
}
