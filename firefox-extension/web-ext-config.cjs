module.exports = {
  // Sources and tooling: the packaged extension needs none of them.
  ignoreFiles: [
    "**/*.ts",
    "__tests__",
    "types",
    "options.css",
    "package.json",
    "package-lock.json",
    "tsconfig.json",
    "nx.json",
    "jest.config.js",
    "web-ext-config.cjs",
  ],
  build: {
    overwriteDest: true,
  },
};
