import {
  followConsentNavigation,
  forgetConsents,
  handleButtonClick,
  hasCaptureConsent,
  hasDebuggingConsent,
  markTabAsAwaitingConsent,
  markTabAsCaptured,
  restoreButton,
} from "../capture-consent";
import { mockBrowser } from "./setup";

const ORIGIN = "https://shop.test";
const tab = { id: 7, url: `${ORIGIN}/a` } as browser.tabs.Tab;
const { setBadgeText, setTitle } = mockBrowser.browserAction;

const stopCaptures = jest.fn(async () => {});
const click = () => handleButtonClick(tab, stopCaptures);
const consents = () => ({
  screenshot: hasCaptureConsent(7, tab.url),
  debugging: hasDebuggingConsent(7, ORIGIN),
});
const button = () => ({
  badge: setBadgeText.mock.lastCall?.[0].text,
  title: setTitle.mock.lastCall?.[0].title,
});

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  forgetConsents(7);
});
afterEach(() => jest.useRealTimers());

describe("a click on the toolbar button", () => {
  it("gives a screenshot when nothing was asked for", async () => {
    await click();
    expect(consents()).toEqual({ screenshot: true, debugging: false });
  });

  it.each([
    [["screenshot"], { screenshot: true, debugging: false }],
    [["debugging"], { screenshot: false, debugging: true }],
    [["screenshot", "debugging"], { screenshot: true, debugging: true }],
  ] as const)("gives what was asked for: %j", async (uses, expected) => {
    for (const use of uses) {
      await markTabAsAwaitingConsent(tab, use);
    }
    const { badge, title } = button();
    expect(badge).toBe("!");
    expect(/take screenshots/.test(title)).toBe(expected.screenshot);
    expect(/read the console/.test(title)).toBe(expected.debugging);

    await click();
    expect(consents()).toEqual(expected);
    const given = button();
    expect(given.badge).toBe("✓");
    expect(/take screenshots/.test(given.title)).toBe(expected.screenshot);
    expect(/read the console/.test(given.title)).toBe(expected.debugging);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(button()).toEqual(given);

    await click();
    expect(consents()).toEqual({ screenshot: false, debugging: false });
    expect(button()).toEqual({ badge: "", title: null });
  });

  it("stops the captures under way, and allows nothing", async () => {
    await markTabAsCaptured(7, "the console messages");
    expect(button().title).toMatch(/reads the console messages .*to stop/);
    await click();
    expect(stopCaptures).toHaveBeenCalledWith(7);
    expect(consents()).toEqual({ screenshot: false, debugging: false });
  });

  it("gives what is awaited before it stops anything", async () => {
    await markTabAsCaptured(7, "the console messages");
    await markTabAsAwaitingConsent(tab, "screenshot");
    await click();
    expect(stopCaptures).not.toHaveBeenCalled();
    expect(consents().screenshot).toBe(true);
    expect(button().badge).toBe("●");
    await markTabAsCaptured(7, undefined);
    expect(button().badge).toBe("✓");
  });

  it("does not give a site what was asked for another", async () => {
    await markTabAsAwaitingConsent(tab, "debugging");
    await handleButtonClick(
      { ...tab, url: "https://other.test/" },
      stopCaptures
    );
    expect(hasDebuggingConsent(7, ORIGIN)).toBe(false);
    expect(hasDebuggingConsent(7, "https://other.test")).toBe(false);
  });
});

describe("the consent to debugging", () => {
  beforeEach(async () => {
    await markTabAsAwaitingConsent(tab, "debugging");
    await markTabAsAwaitingConsent(tab, "screenshot");
    await click();
  });

  it("covers one tab and one origin", () => {
    expect(hasDebuggingConsent(8, ORIGIN)).toBe(false);
    expect(hasDebuggingConsent(7, "https://shop.test:8443")).toBe(false);
  });

  it("survives a page of the same site, unlike that to a screenshot", () => {
    followConsentNavigation(7, { status: "loading", url: `${ORIGIN}/b` });
    expect(hasDebuggingConsent(7, ORIGIN)).toBe(true);
    expect(hasCaptureConsent(7)).toBe(false);
  });

  it("ends on another site", () => {
    followConsentNavigation(7, { url: "https://other.test/" });
    followConsentNavigation(7, { url: `${ORIGIN}/a` });
    expect(hasDebuggingConsent(7, ORIGIN)).toBe(false);
  });

  it("ends with the tab", () => {
    forgetConsents(7);
    expect(hasDebuggingConsent(7, ORIGIN)).toBe(false);
  });
});

describe("the consent to screenshots", () => {
  const url = `${ORIGIN}/a?view=2`;
  beforeEach(click);

  it("follows the address of a page that does not load", async () => {
    followConsentNavigation(7, { status: "complete", url });
    await restoreButton(7);
    expect(hasCaptureConsent(7, url)).toBe(true);
    expect(button().badge).toBe("✓");
  });

  it.each([
    ["another page", [{ status: "loading", url }]],
    ["a reload", [{ status: "loading", url: tab.url }]],
    [
      "an error page",
      [
        { status: "loading" },
        { status: "complete" },
        { status: "complete", url },
      ],
    ],
  ])("ends with %s, and the button shows it", async (_name, changes) => {
    changes.forEach((change) => followConsentNavigation(7, change));
    await restoreButton(7);
    expect(hasCaptureConsent(7)).toBe(false);
    expect(button()).toEqual({ badge: "", title: null });
  });

  it("survives an answer without a page, such as a download", () => {
    followConsentNavigation(7, { status: "loading" });
    followConsentNavigation(7, { status: "complete" });
    expect(hasCaptureConsent(7, tab.url)).toBe(true);
  });
});

it("shows the state of the button again after a load, which resets it", async () => {
  await restoreButton(7);
  expect(setBadgeText).not.toHaveBeenCalled();
  await markTabAsAwaitingConsent(tab, "debugging");
  setBadgeText.mockClear();
  followConsentNavigation(7, { url: `${ORIGIN}/b` });
  await restoreButton(7);
  expect(button().badge).toBe("!");
});
