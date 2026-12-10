import { defineConfig } from "vitest/config";

// Root unit tests reference a fixed project entry; without this file discovery aborts before reaching the shared tests.
export default defineConfig({
  root: import.meta.dirname,
  test: {
    name: "cua-placeholder",
    include: ["test/**/*.test.ts"],
    // The root project already has normal and serial groups; a separate group keeps differing worker counts from killing the whole unit-test entry.
    maxWorkers: 1,
    sequence: { groupOrder: 2 },
  },
});
