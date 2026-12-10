// Entry point: node main.js [dir]. Reads <dir>/providers.json and <dir>/keys.json (owner-only), keeps the ledger in <dir>/usage.sqlite.
import { homedir } from "node:os";
import { join } from "node:path";
import { UsageLedger } from "./ledger.js";
import { loadGatewayConfig, startGateway } from "./server.js";

const dir = process.argv[2] ?? join(homedir(), ".spark", "gateway");
const { config, warnings } = loadGatewayConfig(join(dir, "providers.json"), join(dir, "keys.json"));
for (const w of warnings) console.warn(`WARNING: ${w}`);
const { port } = await startGateway({ config, ledger: new UsageLedger(join(dir, "usage.sqlite")) });
console.log(`Spark gateway listening on http://127.0.0.1:${port}/v1 (local only). Use the placeholder key from keys.json.`);
