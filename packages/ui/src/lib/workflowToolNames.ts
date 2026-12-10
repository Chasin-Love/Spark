/**
 * **By-name** recognition of the workflow family of tools, merging three copies of the same matcher that each place originally had:
 * - Reusable workflows: `SaveWorkflow` / `ListSavedWorkflows`;
 * - Escalation Q&A: `escalate` / `ResolveWorkflowQuestion`;
 * - Observation and resume: `GetWorkflowRun` / `ListWorkflowRuns` / `EvalWorkflowSnippet` and `ResumeWorkflowRun`;
 * - Model catalog: `ListModels`.
 *
 * Why not go through `resolveToolCallIdentity`: none of these tool names is in `SPARK_KNOWN_TOOL_NAMES` of
 * `packages/shared`, so identity would only return `unknown` for them, and the routing would fall into the raw JSON fallback card.
 *
 * Also, these judgments must come **before** the family routing: the fallback branch of the `workflow` family is the CreateWorkflow
 * card (`resolveRenderer.ts`) and the run confirmation block (`PermissionDialog.tsx`); once someone registers these names
 * into the workflow family, save and list would silently render as "Create Workflow", and the save confirmation window would even grow
 * a causal graph and Refine options. Judging by name first makes both worlds, before and after registration, hold.
 */

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeToolToken(value: unknown): string {
  // Same normalization as cron-create.tsx: erase case and separators, so `SaveWorkflow` / `save_workflow`
  // Both wire spellings hit.
  return typeof value === "string" ? value.toLowerCase().replace(/[^a-z0-9]/gu, "") : "";
}

interface WorkflowToolNameSource {
  toolName?: string | null;
  kind?: string | null;
  title?: string | null;
  raw?: unknown;
}

function matchesToolName(source: WorkflowToolNameSource, token: string): boolean {
  const rawNames = isPlainRecord(source.raw)
    ? [source.raw.toolName, source.raw.tool_name, source.raw.name]
    : [];
  return [source.toolName, source.kind, source.title, ...rawNames].some(
    (value) => normalizeToolToken(value) === token,
  );
}

export function isSaveWorkflowToolCall(source: WorkflowToolNameSource): boolean {
  return matchesToolName(source, "saveworkflow");
}

export function isListSavedWorkflowsToolCall(source: WorkflowToolNameSource): boolean {
  return matchesToolName(source, "listsavedworkflows");
}

export function isEscalateToolCall(source: WorkflowToolNameSource): boolean {
  return matchesToolName(source, "escalate");
}

export function isResolveWorkflowQuestionToolCall(source: WorkflowToolNameSource): boolean {
  return matchesToolName(source, "resolveworkflowquestion");
}

export function isGetWorkflowRunToolCall(source: WorkflowToolNameSource): boolean {
  return matchesToolName(source, "getworkflowrun");
}

export function isListWorkflowRunsToolCall(source: WorkflowToolNameSource): boolean {
  return matchesToolName(source, "listworkflowruns");
}

export function isEvalWorkflowSnippetToolCall(source: WorkflowToolNameSource): boolean {
  return matchesToolName(source, "evalworkflowsnippet");
}

export function isResumeWorkflowRunToolCall(source: WorkflowToolNameSource): boolean {
  return matchesToolName(source, "resumeworkflowrun");
}

/**
 * Model catalog. The same by-name judgment:
 * `ListModels` is also not in the known tool table, and the fallback card would spread out that model-surface text starting with providerId as is.
 */
export function isListModelsToolCall(source: WorkflowToolNameSource): boolean {
  return matchesToolName(source, "listmodels");
}

/**
 * Creation entry. Render routing still goes through the `workflow` family (its fallback is the create card); this by-name judgment is only for readers that do not go through routing:
 * the draft-number join of compile feedback must recognize
 * every creation within the row window, while the family would count revisions too.
 */
export function isCreateWorkflowToolCall(source: WorkflowToolNameSource): boolean {
  return matchesToolName(source, "createworkflow");
}

/**
 * Revision entry. It is **already registered** in the workflow
 * family (the confirmation window picks the run confirmation block by family), but the tool row is still judged by name first: the same create-workflow renderer switches to
 * a revision vocabulary, instead of letting the family fallback draw it as an ordinary "Create Workflow" card.
 */
export function isAmendWorkflowToolCall(source: WorkflowToolNameSource): boolean {
  return matchesToolName(source, "amendworkflow");
}

/**
 * Hole filling (docs/dynamic-workflow/launch.md "The `FillWorkflowHole` tool"). The same path as revision: already registered in the
 * workflow family (the confirmation window picks the run confirmation block by family), and the tool row is switched by the create-workflow renderer to a hole vocabulary
 * : "正在补全留白 / 留白补全草稿 / 留白已补全" (filling the hole / hole-fill draft / hole filled) (docs/dynamic-workflow/presentation.md "The fill row").
 */
export function isFillWorkflowHoleToolCall(source: WorkflowToolNameSource): boolean {
  return matchesToolName(source, "fillworkflowhole");
}
