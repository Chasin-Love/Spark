export const VERIFIED_DOCKER_TABLE_END_MARKER = "<!-- conversation-session-verified-table-end -->";

export function insertVerifiedDockerSpecRow(text, specRelFromDesktop) {
  const row = `| \`${specRelFromDesktop}\` | verified |`;
  if (text.includes(row) || text.includes(`| \`${specRelFromDesktop}\` |`)) {
    return { inserted: false, text };
  }
  if (!text.includes(VERIFIED_DOCKER_TABLE_END_MARKER)) {
    return {
      error: "Cannot find Docker suite table end marker",
      inserted: false,
      text,
    };
  }

  // Formatting leaves a blank line between the table and the end marker; replacing the marker directly would write the new row as text outside the table.
  // Strip the trailing whitespace before the marker, so the new row follows the table directly, and keep the document's original newline format.
  const markerIndex = text.indexOf(VERIFIED_DOCKER_TABLE_END_MARKER);
  const tablePrefix = text.slice(0, markerIndex).trimEnd();
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  return {
    inserted: true,
    text: `${tablePrefix}${newline}${row}${newline}${text.slice(markerIndex)}`,
  };
}
