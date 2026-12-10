import { defineConfig } from "vitest/config";

// Placed in the module directory: going up from the package root finds the apps/spark-cli config first, and it accepts only cases under test/.
export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ["**/*.test.ts"],
  },
});
