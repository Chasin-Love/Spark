import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Bugfix: the external forge-cli history has both test/ and tests/ directories; after merging into apps both conventions must be kept, so new package tests are not filtered out by the root include rule.
    include: [
      "test/**/*.test.ts",
      "tests/**/*.test.ts",
      "packages/*/test/**/*.test.ts",
      "packages/*/tests/**/*.test.ts",
    ],
  },
});
