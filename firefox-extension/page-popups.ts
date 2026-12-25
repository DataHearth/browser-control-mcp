/**
 * Follows the tabs that the page tries to open, for the page agent. Firefox blocks those of a
 * click made by a script, which it does not take for one of the user: the background script then
 * opens them, after its own checks.
 */
import type { BlockedTabMessage, NewTab } from "./page-agent-types";
import { replaceInPage } from "./page-overrides";
import { type FormButton, getSubmissionUrl } from "./page-target";

// As long as Firefox lets a page open a tab after a click of the user
export const FOLLOWING_TIME_MS = 5000;

// For Firefox to tell that a policy of the page blocks a form
const VIOLATION_DELAY_MS = 100;

let blockedTab: NewTab | undefined;
let stopFollowing: (() => void) | undefined;
// Whether the background script already asked for the tab of the action
let isAsked = false;

/**
 * Starts to follow what opens a tab, for as long as a page may do it. Only the first one counts,
 * as for a click of the user.
 */
export function followNewTabs(): void {
  stopFollowing?.();
  blockedTab = undefined;
  isAsked = false;
  let isFollowing = true;
  const block = (newTab: NewTab) => {
    stopFollowing?.();
    if (!isAsked) {
      blockedTab = newTab;
      return;
    }
    const message: BlockedTabMessage = { type: "blocked-tab", newTab };
    // The extension may be gone
    browser.runtime.sendMessage(message).catch(() => {});
  };
  const blockForm = (newTab: NewTab) => {
    const isLate = isAsked;
    if (!isLate) {
      block(newTab);
    }
    isFollowing = false;
    // The policy of the page, which Firefox applies before it blocks the tab
    let isForbidden = false;
    const onViolation = (event: SecurityPolicyViolationEvent) => {
      if (event.effectiveDirective === "form-action") {
        isForbidden = true;
        blockedTab = undefined;
      }
    };
    document.addEventListener("securitypolicyviolation", onViolation);
    setTimeout(() => {
      document.removeEventListener("securitypolicyviolation", onViolation);
      if (isLate && !isForbidden) {
        block(newTab);
      }
    }, VIOLATION_DELAY_MS);
  };
  const restoreWindow = replaceInPage(window, {
    open: (native) =>
      function (this: unknown, ...args: unknown[]) {
        const opened = Reflect.apply(native, this, args);
        if (isFollowing && opened === null) {
          const features = args[2];
          block({
            url: addressOf(args[0]),
            isBackground: false,
            ...describeOpener(),
            ...(typeof features === "string" &&
              /\bnoreferrer\b/i.test(features) && { hidesReferrer: true }),
          });
        }
        return opened;
      },
  });
  // Firefox gathers the data of a form only when it really sends it, or when the page asks for it
  let sending: { form: HTMLFormElement; data?: FormData } | undefined;
  const onFormData = ({ formData, isTrusted, target }: FormDataEvent) => {
    if (isTrusted && target === sending?.form) {
      sending.data = formData;
    }
  };
  const followForm = (
    { form, data }: NonNullable<typeof sending>,
    submitter?: HTMLElement | null
  ) => {
    try {
      const newTab =
        isFollowing && data && form.isConnected && tabOf(form, data, submitter);
      if (newTab) {
        blockForm(newTab);
      }
    } catch {
      // An address that cannot be read: Firefox goes nowhere either
    }
  };
  const restoreForms = replaceInPage(HTMLFormElement.prototype, {
    submit: (native) =>
      function (this: unknown, ...args: unknown[]) {
        const sent = { form: this as HTMLFormElement };
        sending = sent;
        const result = Reflect.apply(native, this, args);
        followForm(sent);
        return result;
      },
  });
  const onSubmit = (event: SubmitEvent) => {
    if (!event.isTrusted) {
      return;
    }
    const sent = { form: event.target as HTMLFormElement };
    sending = sent;
    // Once the page had its say, and Firefox gathered the data
    queueMicrotask(() => {
      if (!event.defaultPrevented) {
        followForm(sent, event.submitter);
      }
    });
  };
  window.addEventListener("submit", onSubmit, true);
  window.addEventListener("formdata", onFormData, true);
  const timer = setTimeout(() => stopFollowing?.(), FOLLOWING_TIME_MS);
  stopFollowing = () => {
    // The page may have kept the methods, or put its own around them
    isFollowing = false;
    stopFollowing = undefined;
    clearTimeout(timer);
    window.removeEventListener("submit", onSubmit, true);
    window.removeEventListener("formdata", onFormData, true);
    restoreWindow();
    restoreForms();
  };
}

/**
 * Gets the tab that Firefox did not let the page open since the action. One that it tries to open
 * from now on is told by a message.
 */
export function takeBlockedTab(): NewTab | undefined {
  const newTab = blockedTab;
  blockedTab = undefined;
  isAsked = true;
  return newTab;
}

// Anything else would run code of the page to become a text
function addressOf(address: unknown): string {
  const written = address instanceof URL ? address.href : address;
  return typeof written === "string" && written !== ""
    ? (URL.parse(written, document.baseURI)?.href ?? written)
    : "about:blank";
}

// The tab that a form is to be sent to, if it is not one that exists
function tabOf(
  form: HTMLFormElement,
  formData: FormData,
  submitter?: HTMLElement | null
): NewTab | undefined {
  const button = submitter as FormButton | null | undefined;
  const target = button?.getAttribute("formtarget") ?? targetOf(form);
  const url = getSubmissionUrl(form, button ?? undefined);
  if (url === undefined || !opensNewTab(target)) {
    return undefined;
  }
  const common = {
    isBackground: false,
    isForm: true,
    hasName: target.toLowerCase() !== "_blank",
    ...describeOpener(form),
  };
  // Firefox lets a content script go through the form data, but not through data.values()
  const data = [...formData];
  const fields = data.map(([name, value]): [string, string] => [
    name,
    typeof value === "string" ? value : value.name,
  ]);
  const { method, enctype } = {
    method: button?.hasAttribute("formmethod")
      ? button.formMethod
      : form.method,
    enctype: button?.hasAttribute("formenctype")
      ? button.formEnctype
      : form.enctype,
  };
  if (method !== "post") {
    const address = new URL(url);
    address.search = String(new URLSearchParams(fields));
    return { ...common, url: address.href };
  }
  const hasFiles =
    enctype === "multipart/form-data" &&
    data.some(([, value]) => typeof value !== "string" && value.name);
  return {
    ...common,
    url,
    form: { enctype, fields, hasFiles: !!hasFiles },
  };
}

/**
 * Describes where the load of a new tab comes from
 * @param element The link or the form that opens it
 */
export const describeOpener = (
  element?: Element
): Pick<NewTab, "from" | "isIsolated" | "hidesReferrer"> => ({
  from: document.URL,
  isIsolated: self.origin === "null",
  hidesReferrer: hidesReferrer(element),
});

// Whether the page does not want the other sites to know where a link or a form comes from. What
// only the headers of the page say is left to those of the page that new-tabs.ts starts from.
function hidesReferrer(element?: Element): boolean {
  const policies = [
    element?.getAttribute("referrerpolicy"),
    ...Array.from(
      document.querySelectorAll('meta[name="referrer" i]'),
      (meta) => meta.getAttribute("content")
    ),
  ];
  return (
    /(^|\s)noreferrer(\s|$)/i.test(element?.getAttribute("rel") ?? "") ||
    policies.some((policy) =>
      /^\s*(no-referrer|same-origin|never)\s*$/i.test(policy ?? "")
    )
  );
}

/**
 * Gets the name of the tab or frame that a link or a form loads its page in
 */
export const targetOf = (element: Element): string =>
  element.getAttribute("target") ??
  document.querySelector("base[target]")?.getAttribute("target") ??
  "";

/**
 * Tells whether a name is that of no tab nor frame yet
 */
export function opensNewTab(name: string): boolean {
  const keyword = name.toLowerCase();
  if (keyword === "_blank") {
    return true;
  }
  return (
    !["", "_self", "_parent", "_top"].includes(keyword) &&
    name !== window.name &&
    // A frame does not know those of the pages around it
    window.parent === window &&
    !hasFrame(window, name)
  );
}

function hasFrame(owner: Window, name: string): boolean {
  return Array.from({ length: owner.length }, (_, index) => owner[index]).some(
    (frame) => {
      try {
        return frame.name === name || hasFrame(frame, name);
      } catch {
        // The page of another site keeps its name to itself
        return !!owner.document.querySelector(`[name=${CSS.escape(name)}]`);
      }
    }
  );
}
