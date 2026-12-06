import { resolve } from "node:path";
// Alias @spark/core to TS source: its dist uses `using` declarations this box's Node 22 cannot parse.
// @spark/shared and @spark/contracts resolve via their package exports (shared already maps to src).
export default {
  resolve: {
    alias: [
      { find: /^@spark\/core\/(.*)$/, replacement: resolve(import.meta.dirname, "apps/spark-cli/packages/core/src") + "/$1" },
      { find: /^@spark\/core$/, replacement: resolve(import.meta.dirname, "apps/spark-cli/packages/core/src/index.ts") },
      { find: "@", replacement: resolve(import.meta.dirname, "packages/ui/src") },
    ],
  },
  test: { testTimeout: 60000, include: [process.env.VT_FILES || "apps/spark-cli/packages/bootstrap/src/zcode-protocol/ai-comment-watch.test.ts"] },
};
