import { resolve } from "node:path";
import { createServer } from "vite";

const webRoot = resolve(import.meta.dirname, "../../web");
// The port is passed in by the fixture; "0" means an independent fixture, and Vite binds a free port on its own starting from 5174 (Vite treats 0 as the default port).
const requestedPort = process.argv[2] || "5173";
const server = await createServer({
  root: webRoot,
  configFile: resolve(webRoot, "vite.config.ts"),
  server: {
    host: "127.0.0.1",
    port: requestedPort === "0" ? 5174 : Number(requestedPort),
    strictPort: requestedPort !== "0",
  },
  optimizeDeps: {
    // Root cause: with a cold cache, discovering this Worker late triggers a full-reload, interrupting a phone touch operation already in progress.
    // Declare the entry points the test will use in the first round, without waiting for an old cache or retrying the user operation.
    include: ["@pierre/diffs/worker/worker.js"],
  },
});
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, async () => {
    await server.close();
    process.exit(0);
  });
}
await server.listen();
server.printUrls();
