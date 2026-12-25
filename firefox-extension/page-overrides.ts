/**
 * Replaces methods that the page calls, for the page agent
 */
type Method = (this: unknown, ...args: unknown[]) => unknown;

/**
 * Gives other methods to the page, in place of those of an object of the browser
 * @param methods Each creates a method, given the one that the page has now
 * @returns What puts the previous ones back
 */
export function replaceInPage(
  owner: object,
  methods: Record<string, (previous: Method) => Method>
): () => void {
  const { exportFunction } = globalThis as {
    exportFunction?: (method: object, target: object) => object;
  };
  const { wrappedJSObject: shown } = owner as { wrappedJSObject?: object };
  const undo: (() => void)[] = [];
  if (exportFunction && shown) {
    for (const [name, create] of Object.entries(methods)) {
      const own = Object.getOwnPropertyDescriptor(shown, name);
      // Some pages freeze it
      if (own?.configurable && typeof own.value === "function") {
        const value = exportFunction(create(own.value), shown);
        Object.defineProperty(shown, name, { ...own, value });
        const valueNow = () =>
          Object.getOwnPropertyDescriptor(shown, name)?.value;
        const ours = valueNow();
        undo.push(() => {
          // The page may have put its own there since
          if (valueNow() === ours) {
            Object.defineProperty(shown, name, own);
          }
        });
      }
    }
  }
  return () => {
    for (const restore of undo) {
      restore();
    }
  };
}
