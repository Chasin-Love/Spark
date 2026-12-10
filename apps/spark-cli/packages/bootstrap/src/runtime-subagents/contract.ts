import type { SubagentRuntimeState } from "@spark/shared";
/** File IO is done by the loader; this module only parses injected text, reading neither disk nor supplementary Host snapshots. */
export interface RuntimeSubagentConfiguration {
  documents: { content: string; path: string; namespace?: string; source: "user" | "project" }[];
  state: SubagentRuntimeState;
}
