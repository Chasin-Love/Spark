/** Follows the existing function signatures; only the boundary is declared here, without copying the option table or argument validation. */
export type CliArgumentsContract = Pick<
  typeof import("../arguments.js"),
  "parseGlobalArgs" | "extractDisallowedToolsArgs" | "isProtocolServerInvocation"
>;
