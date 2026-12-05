// Only the new test Host's system time changes; performance.now and real timers stay unchanged.
const { appendFile } = require("node:fs/promises");
const { join } = require("node:path");
const { pathToFileURL } = require("node:url");
const originalNow = Date.now;
const originalFetch = globalThis.fetch;
const origin = process.env.SPARK_E2E_OAUTH_RACE_URL;
const caseId = process.env.SPARK_E2E_OAUTH_CLOCK_CASE;
let offset = 0;
Date.now = () => originalNow() + offset;
globalThis.fetch = async (input, init) => {
  const response = await originalFetch(input, init);
  const url = new URL(input instanceof Request ? input.url : String(input));
  // The init response injects "local clock fast", the poll response injects "system time jump"; the offset takes effect before returning to the Host.
  if (
    url.origin === origin &&
    (url.pathname === "/api/v1/oauth/cli/init" ||
      url.pathname === "/api/v1/oauth/cli/poll/e2e-race")
  ) {
    const value = response.headers.get("x-e2e-clock-offset-ms");
    if (value !== null) {
      offset = Number(value);
      await appendFile(
        join(process.env.SPARK_E2E_HOST_FAULT_ROOT, `host-boundary-${process.pid}.jsonl`),
        JSON.stringify({ pid: process.pid, id: caseId, kind: "clock-shift", offset }) + "\n",
      );
    }
  }
  return response;
};
async function start() {
  await appendFile(
    join(process.env.SPARK_E2E_HOST_FAULT_ROOT, `host-boundary-${process.pid}.jsonl`),
    JSON.stringify({ pid: process.pid, id: caseId, kind: "ready" }) + "\n",
  );
  await import(pathToFileURL(process.argv[2]).href);
}
void start();
