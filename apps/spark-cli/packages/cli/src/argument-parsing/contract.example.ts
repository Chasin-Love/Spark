import type { CliArgumentsContract } from "./contract.js";

/** Extracts variable-length tool rules first, then hands over to the same strict global parser. */
export function exampleCliArguments(contract: CliArgumentsContract) {
  const extracted = contract.extractDisallowedToolsArgs([
    "--disallowedTools",
    "WebFetch",
    "--toolsearch-mode",
    "local",
    "--prompt",
    "hello",
  ]);
  return {
    ...contract.parseGlobalArgs(extracted.args),
    toolDisallowlist: extracted.toolDisallowlist,
  };
}
