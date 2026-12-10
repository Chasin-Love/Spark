interface ConversationMessageEvidence {
  role: "user" | "assistant";
  text: string;
}

/** Accept only a reply after this run's unique user row and before the next user row, excluding historical identical copy. */
export function hasAssistantReplyForUserTurn(
  rows: readonly ConversationMessageEvidence[],
  userMarker: string,
  replyMarker: string,
): boolean {
  const matches = rows.flatMap((row, index) =>
    row.role === "user" && row.text.includes(userMarker) ? [index] : [],
  );
  if (matches.length !== 1) return false;
  for (const row of rows.slice(matches[0]! + 1)) {
    if (row.role === "user") return false;
    if (row.text.includes(replyMarker)) return true;
  }
  return false;
}
