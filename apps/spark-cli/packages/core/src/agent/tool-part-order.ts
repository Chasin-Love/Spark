import { sortByCompleteIndex, type ToolPart } from "@spark/contracts";

export function selectToolPartsForHistory(parts: ToolPart[]): ToolPart[] {
  // Early-execution failure or stream-break recovery creates another part; for the same declaration only the last newly created record is restored, and a late update to an old part does not affect the choice.
  // Keep the physical order of the chosen records; the original parts are still used for UI and file read-state recovery.
  const latestByCallId = new Map(parts.map((part) => [part.callID, part]));
  const latestParts = parts.filter((part) => latestByCallId.get(part.callID) === part);
  // A read-only tool may be written to disk first; provider calls/results share the same ordering and do not change the UI's original parts.
  // Sort by blockIndex (new records), then declarationIndex (old records); when a whole group lacks sequence numbers, the original order is kept.
  // Whether a sequence number is legal is judged by isBlockIndex, the same as the database and the request projection: null, negative numbers and fractions are treated as missing and take no part in sorting.
  return (
    sortByCompleteIndex(latestParts, (part) => part.blockIndex) ??
    sortByCompleteIndex(latestParts, (part) => part.declarationIndex) ??
    latestParts
  );
}
