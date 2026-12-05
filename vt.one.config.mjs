import { resolve } from "node:path";
export default {
  resolve: { alias: { "@": resolve(import.meta.dirname, "packages/ui/src") } },
  test: { testTimeout: 60000, include: [process.env.VT_FILES || "packages/ui/test/browserAddressInput.test.ts"] },
};
