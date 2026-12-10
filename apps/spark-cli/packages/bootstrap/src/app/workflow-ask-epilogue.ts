// ============================================================
// The quality epilogue of a dwf ask
// ============================================================
//
// A file of its own: workflow-driver.ts is long past max-lines, and this stretch is pure copy plus one schema probe,
// unrelated to the driver state machine.
//
// The epilogue once branched by the persona tool tier - a zero-tool GLM sub-agent, reading "every finding
// cites what you read or ran", went looking for tools it did not have and emitted `escalate("placeholder")`.
// The tool tier retired wholesale; every sub-agent
// has the full working toolset, and the epilogue is back to one text.

/**
 * The quality epilogue of every ask: the content standard for results - evidence,
 * the "ran it" vs "believe it" distinction, say honestly what could not be done, escalate when blocked. Added to typed and untyped alike; on typed,
 * the schema epilogue follows right after. When the schema top-level properties contain `evidence` / `confidence`, name those two
 * fields; otherwise do not mention them.
 * The format (this comment is the contract): two blank lines + a separator line + a title line + a bullet list.
 */
export function qualityEpilogue(schema: unknown): string {
  const fields = topLevelSchemaProperties(schema);
  return [
    "",
    "",
    "---",
    "Standard for this result:",
    "- Every finding cites what you read or ran: path and line for code; the exact command and its output for a check; the part of the ask for material the ask itself gave you.",
    "- A check counts as passed only if you ran it during this ask. Otherwise report it as not run.",
    // A sub-agent picks the fastest-to-green command as "tests ran" - the ask says the whole suite, it runs one file;
    // the ask says e2e, it runs unit tests. The contract only governs its honesty; this line governs its scale: a stand-in is reported as a stand-in, saying which one ran.
    "- Run the check the ask names, at the scale it names. A narrower or faster substitute — one test file for the suite, a build for the tests — is reported as what it is, never as the ask's check; say the exact command you ran.",
    "- Anything you could not do, verify, or find is stated as such — never filled with a plausible guess.",
    ...(fields.has("evidence") ? ["- Put each finding's citation in its `evidence` field."] : []),
    ...(fields.has("confidence")
      ? ["- Rate `confidence` honestly; a low value with a reason beats a confident guess."]
      : []),
    "- If you are blocked by something outside your reach, call `escalate` instead of inventing a value.",
  ].join("\n");
}

/** The key set of the schema top-level `properties`; empty for a non-object schema or when absent. */
function topLevelSchemaProperties(schema: unknown): Set<string> {
  if (typeof schema !== "object" || schema === null) return new Set();
  const properties = (schema as { properties?: unknown }).properties;
  if (typeof properties !== "object" || properties === null) return new Set();
  return new Set(Object.keys(properties as Record<string, unknown>));
}
