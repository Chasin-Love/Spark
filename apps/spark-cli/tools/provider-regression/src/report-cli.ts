import { parseArgs } from "node:util";
import { generateHtmlReport } from "#regression/html";

const HELP = "Usage: pnpm provider:regression:report --input <report.json> [--output <report.html>]";
async function main() {
  const { values } = parseArgs({
    options: {
      input: { type: "string" },
      output: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
    strict: true,
  });
  if (values.help) {
    process.stdout.write(HELP + "\n");
    return;
  }
  if (!values.input) throw new Error(HELP);
  const path = await generateHtmlReport(values.input, values.output);
  process.stdout.write(`HTML report: ${path}\n`);
}
main().catch(() => {
  process.stderr.write("Report conversion failed: check the JSON format, version and output file permissions.\n" + HELP + "\n");
  process.exitCode = 2;
});
