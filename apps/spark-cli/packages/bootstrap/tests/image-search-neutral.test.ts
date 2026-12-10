import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { OFFICIAL_PLUGIN_DEFINITIONS } from "../src/app/official-plugin-definitions.js";

const root = resolve(__dirname, "../../image-search-plugin");

describe("Spark image search plugin is neutral and local", () => {
  it("declares a local stdio server, no vendor URL, no JWT login", () => {
    for (const file of [".mcp.json", ".zcode-plugin/plugin.json"]) {
      const text = readFileSync(join(root, file), "utf8");
      const servers = JSON.parse(text).mcpServers;
      expect(servers.image_search.command).toBe("node");
      expect(servers.image_search.url).toBeUndefined();
      expect(servers.image_search.auth).toBeUndefined();
      expect(text).not.toMatch(/zcode_official|jwt_token|api\/v1\/mcp/);
    }
  });

  it("seeds the server file from the whitelisted dist folder", () => {
    const def = OFFICIAL_PLUGIN_DEFINITIONS.find((d) => d.name === "image-search");
    expect(def?.requiredSeedPaths).toContain("dist/server.mjs");
    expect(existsSync(join(root, "dist/server.mjs"))).toBe(true);
  });

  it("answers tools/list and a search through a local backend", async () => {
    const backend = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ results: [{ title: "Hit", url: "http://i/1.jpg", license: "cc0" }] }));
    });
    await new Promise<void>((r) => backend.listen(0, "127.0.0.1", r));
    const port = (backend.address() as { port: number }).port;
    const child = spawn("node", [join(root, "dist/server.mjs")], {
      env: { ...process.env, SPARK_IMAGE_SEARCH_URL: `http://127.0.0.1:${port}/` },
    });
    const lines: any[] = [];
    let buf = "";
    child.stdout.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        lines.push(JSON.parse(buf.slice(0, i)));
        buf = buf.slice(i + 1);
      }
    });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) + "\n");
    child.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "image_search", arguments: { query: "x" } } }) + "\n",
    );
    for (let i = 0; i < 50 && lines.length < 2; i++) await new Promise((r) => setTimeout(r, 100));
    child.kill();
    backend.close();
    expect(lines.find((l) => l.id === 1).result.tools[0].name).toBe("image_search");
    expect(JSON.parse(lines.find((l) => l.id === 2).result.content[0].text)[0].license).toBe("cc0");
  });
});
