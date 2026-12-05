import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// The timing regression explicitly required by this review; shared/App full business unit test discovery is not restored.
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  test: { include: ["test/messageTelemetry.test.ts"] },
});
