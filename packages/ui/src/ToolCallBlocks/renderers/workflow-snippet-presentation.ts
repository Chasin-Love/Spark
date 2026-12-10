import type { ToolCallEvalWorkflowSnippetDisplay } from "@spark/shared/forge-protocol-v4";

/** The handler's response is model-facing and contains duplicate durations/logs; unwrap only known formats, keep unknown/truncated content. */
export function snippetResponse(display: ToolCallEvalWorkflowSnippetDisplay): string | undefined {
  let text = display.response;
  const logs = display.logs.length
    ? `\n\nLogs:\n${display.logs.map((line) => `- ${line}`).join("\n")}`
    : undefined;
  if (
    logs &&
    (text.startsWith(`The snippet completed in ${display.durationMs}ms.\n`) ||
      text.startsWith("The snippet failed ("))
  ) {
    for (const suffix of [logs, `${logs}\n- … (logs truncated)`]) {
      if (text.endsWith(suffix)) {
        text = text.slice(0, -suffix.length);
        break;
      }
    }
  }
  if (display.ok) {
    const prefix = `The snippet completed in ${display.durationMs}ms.\n`;
    if (text.startsWith(prefix)) {
      text = text.slice(prefix.length);
      if (text === "It returned no value.") return undefined;
      if (text.startsWith("Return value:\n")) text = text.slice("Return value:\n".length);
    }
  } else if (
    display.diagnostics.length &&
    // Diagnostics belong to the compile feedback card. This used to compare by verbatim `L:C` joins, but rows from path sources are `<file>:L:C`, never match,
    // and the card redrew the full model-facing text (with local absolute paths). Match only head and tail: truncated content never reaches the tail sentence and stays.
    text.startsWith("The snippet has errors:\n") &&
    text.endsWith(
      "\n\nNOTE: The snippet was NOT executed — fix the errors above and call the tool again.",
    )
  ) {
    return undefined;
  }
  return text.trim() ? text : undefined;
}

export function snippetValue(value: string): { code: string; language: string } {
  try {
    return { code: JSON.stringify(JSON.parse(value), null, 2), language: "json" };
  } catch {
    return { code: value, language: "text" };
  }
}
