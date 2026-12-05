import http from "node:http";
import { spawn } from "node:child_process";
import assert from "node:assert";
const srv = http.createServer((q, r) => {
  const u = new URL(q.url, "http://x");
  r.setHeader("content-type", "application/json");
  r.end(JSON.stringify({ results: [{ title: "Wind " + u.searchParams.get("q"), url: "http://i/1.jpg", thumbnail: "http://i/t.jpg", foreign_landing_url: "http://i/p", creator: "Ann", license: "by", license_version: "4.0" }] , n: u.searchParams.get("page_size")}));
}).listen(0, "127.0.0.1", async () => {
  const port = srv.address().port;
  const c = spawn("node", ["dist/server.mjs"], { env: { ...process.env, SPARK_IMAGE_SEARCH_URL: `http://127.0.0.1:${port}/` } });
  let buf = ""; const out = [];
  c.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { out.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  const send = (o) => c.stdin.write(JSON.stringify(o) + "\n");
  send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "image_search", arguments: { query: "farm", count: 3 } } });
  send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "image_search", arguments: { query: "" } } });
  await new Promise((r) => setTimeout(r, 1500));
  const by = (id) => out.find((o) => o.id === id);
  assert.equal(by(1).result.serverInfo.name, "spark-image-search");
  assert.equal(by(2).result.tools[0].name, "image_search");
  const items = JSON.parse(by(3).result.content[0].text);
  assert.equal(items[0].title, "Wind farm"); assert.equal(items[0].license, "by 4.0");
  assert.equal(by(4).result.isError, true);
  srv.close(); c.kill(); console.log("IMAGE-SEARCH PASS");
});
