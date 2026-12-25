/**
 * Runs in the world of the page, before its first script, and gives console-agent.ts the means to
 * follow the calls to the console. That one takes it away before any script of the page runs.
 *
 * The functions of a content script throw "can't access dead object" once the extension is
 * disabled or updated: a page that calls them would break. Only a function of the page's own world
 * can catch that, and call the native method all the same.
 */
import { CONSOLE_HOOK_NAME } from "./console-messages";

const { apply } = Reflect;

Object.defineProperty(window, CONSOLE_HOOK_NAME, {
  configurable: true,
  value: (
    report: (...args: unknown[]) => void
  ): ProxyHandler<() => unknown> => ({
    apply(method, self, args) {
      try {
        apply(report, undefined, args);
      } catch {}
      return apply(method, self, args);
    },
  }),
});
