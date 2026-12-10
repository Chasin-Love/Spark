// The prefill text of the hub's "Create via chat / Revise in chat".
// They are ordinary user messages: they only prefill the draft and do not send automatically, and the user goes on to write what to change / what to create.
// The text of "Promote to global" (buildSavedWorkflowPromotePrompt) is an exception: as createSession.firstInput it is
// **sent automatically**, so it is a complete instruction rather than an opening.

function isZh(locale: string): boolean {
  return locale.toLowerCase().startsWith("zh");
}

/** "Revise in chat": only prefill, do not send automatically - the user goes on to write what to change. */
export function buildSavedWorkflowRevisePrompt(input: {
  name: string;
  path: string;
  locale: string;
  scope?: "project" | "global";
}): string {
  // When revising a global-tier workflow, append one line "keep scope: "global"", so that the model's overwrite save lands back in the same tier.
  const globalReminderZh =
    input.scope === "global" ? 'It is a global workflow. Keep scope: "global" when saving.' : "";
  const globalReminderEn =
    input.scope === "global" ? 'It is a global workflow; keep scope: "global" when saving. ' : "";
  return isZh(input.locale)
    ? `Revise the saved workflow "${input.name}" (${input.path}): ${globalReminderZh}`
    : `Please revise the saved workflow "${input.name}" (${input.path}): ${globalReminderEn}`;
}

/** Empty state / top bar "Create via chat": prefill an opening. */
export function buildSavedWorkflowCreatePrompt(
  locale: string,
  scope?: "project" | "global",
): string {
  if (scope === "global") {
    return isZh(locale)
      ? 'Design a workflow for me. Once it runs well, save it as a global workflow with SaveWorkflow (scope: "global"):'
      : 'Help me design a workflow and save it as a global workflow (scope: "global") with SaveWorkflow once it works: ';
  }
  return isZh(locale)
    ? "Design a workflow for me. Once it runs well, save it to this project:"
    : "Help me design a workflow and save it to this project once it works: ";
}

/**
 * "Promote to global": a complete instruction to summarize a project-tier workflow into a global-tier one (sent automatically, not a prefilled opening).
 *
 * Give only the name and the path, and the model reads the file itself. The checklist is a user ruling, as claimed in this code comment: read -> find repo-specific references -> extract into args or neutral
 * wording -> keep the causal structure -> SaveWorkflow(scope: "global", the name may change) -> summarize; when it is naturally bound to a project it may say no.
 * It states explicitly "do not change the original file": two copies coexisting and the user deleting by themselves is the established boundary (invariant 9).
 */
export function buildSavedWorkflowPromotePrompt(input: {
  name: string;
  path: string;
  locale: string;
}): string {
  if (isZh(input.locale)) {
    return [
      `Promote the saved project workflow "${input.name}" (${input.path}) to a global workflow. A global workflow is visible to every project and runs in any project, so it must not depend on anything in this repository. Follow these steps:`,
      "1. Read this file and understand its causal structure (which sub-agents, in what order, with what handoffs).",
      "2. Find everything that refers to this repository: specific paths, commands, folder layout, naming conventions, branch names and so on.",
      "3. Turn them into `args` declarations (with descriptions and sensible defaults), or rewrite them in neutral wording that does not depend on the project. Keep the causal structure unchanged.",
      '4. Save it with SaveWorkflow using scope: "global". You may keep the name or pick a better one. Do not change the original project workflow file.',
      "5. Finish with a few sentences on what you generalized and which points became parameters.",
      "If this workflow is tied to this project and cannot be generalized in a meaningful way, say why, stop, and do not save it.",
    ].join("\n");
  }
  return [
    `Promote the saved project workflow "${input.name}" (${input.path}) to a global workflow. Global workflows are visible to every project and can run from any of them, so it must not depend on anything in this repository. Follow these steps:`,
    "1. Read the file and understand its causal structure (which subagents, in what order, with what hand-offs).",
    "2. Find everything that refers to this repository: concrete paths, commands, directory layout, naming conventions, branch names, and so on.",
    "3. Lift those into `args` declarations (with descriptions and sensible defaults) or rewrite them in project-neutral terms, keeping the causal structure intact.",
    '4. Save it with SaveWorkflow using scope: "global". Keep the name or pick a better one. Do not modify the original project workflow file.',
    "5. Finish with a short summary of what you generalized and which points became arguments.",
    "If the workflow is inherently bound to this project and cannot be generalized meaningfully, say why and stop without saving.",
  ].join("\n");
}
