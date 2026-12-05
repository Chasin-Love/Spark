import { execFile } from "node:child_process";
import { promisify } from "node:util";
// The Windows entry is a shim (spark-soffice.exe), found on PATH without a shell.
const { stdout } = await promisify(execFile)("spark-soffice", ["--fixture-location"]);
console.log(
  JSON.stringify({
    executable: stdout.trim(),
    available: process.env.SPARK_PREINSTALLED_TOOLS_AVAILABLE,
  }),
);
