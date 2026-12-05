// v39: export a chat as a Markdown file. Own code. Only the words of the person and the assistant are written;
// tool calls, reasoning and system notes are left out on purpose.
export interface ExportableRow {
  kind: string;
  text?: unknown;
  origin?: unknown;
}

export function rowsToMarkdown(rows: readonly ExportableRow[], title: string, exportedAt: Date): string {
  const parts: string[] = [`# ${title.trim() || "Chat"}`, `Exported ${exportedAt.toISOString().slice(0, 16).replace("T", " ")} UTC from Spark`];
  let count = 0;
  for (const row of rows) {
    const text = typeof row.text === "string" ? row.text.trim() : "";
    if (!text) continue;
    if (row.kind === "userInput" && (row.origin === "realUser" || row.origin === undefined)) {
      parts.push(`## You\n\n${text}`);
      count += 1;
    } else if (row.kind === "assistantText") {
      parts.push(`## Assistant\n\n${text}`);
      count += 1;
    }
  }
  if (count === 0) parts.push("(No messages to export.)");
  return `${parts.join("\n\n")}\n`;
}

export function exportFileName(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `spark-chat-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.md`;
}

export function countExportable(rows: readonly ExportableRow[]): number {
  return rows.filter(
    (r) =>
      typeof r.text === "string" &&
      r.text.trim() !== "" &&
      ((r.kind === "userInput" && (r.origin === "realUser" || r.origin === undefined)) || r.kind === "assistantText"),
  ).length;
}
