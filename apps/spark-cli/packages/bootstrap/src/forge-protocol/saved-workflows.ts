// The GUI hub for saved workflows: workspace-level, session-free methods.
//
// Same precedent as skills/referenceCatalog: no sessionId, every call re-scans the directory - a mount-time snapshot would miss
// files the user hand-edited or the model just persisted via SaveWorkflow.
// Parser and serializer come only from @spark/core: no frontmatter parsed here, no YAML assembled.
//
// Global scope: the five methods accept an optional `scope` param (default
// `project`). With `global`, operations switch to the machine-global root (`~/.spark/workflows/`), and `workspace` is only the **carrier** -
// the handler never reads its path for a global file. `workflows/move` moves a global file back into the `workspace` project (this direction only).
import { unlink, writeFile } from "node:fs/promises";
import { SavedWorkflowMetaSchema, isValidSavedWorkflowName } from "@spark/contracts";
import {
  listSavedWorkflows,
  moveSavedWorkflow,
  resolveSavedWorkflow,
  savedWorkflowPath,
  savedWorkflowRoot,
  serializeSavedWorkflow,
  type SavedWorkflowResolveFailure,
} from "@spark/core";
import {
  SPARK_WORKFLOWS_RUNS_MAX_LIMIT,
  sparkWorkflowsDeleteParamsSchema,
  sparkWorkflowsGetParamsSchema,
  sparkWorkflowsListParamsSchema,
  sparkWorkflowsMoveParamsSchema,
  sparkWorkflowsRunsParamsSchema,
  sparkWorkflowsUpdateMetaParamsSchema,
  type SparkSavedWorkflowRun,
  type SparkSavedWorkflowScope,
  type SparkWorkflowsDeleteResult,
  type SparkWorkflowsGetResult,
  type SparkWorkflowsListResult,
  type SparkWorkflowsMoveResult,
  type SparkWorkflowsRunsResult,
  type SparkWorkflowsUpdateMetaResult,
} from "@spark/shared";
import type { JournalStorePort } from "@spark/dynamic-workflow";
import { artifactsOf } from "../app/dynamic-workflow-run-observation.js";
import {
  resolveDynamicWorkflowJournalStore,
  supportsRunIntrospection,
} from "../app/dynamic-workflow-run-service.js";
import { parseParams, type ForgeProtocolAgentServerContext } from "./server-types.js";

// Default is `project`: old GUI and project-file calls with no scope run verbatim against this project root, shape unchanged (version skew).
function scopeOf(params: { scope?: SparkSavedWorkflowScope }): SparkSavedWorkflowScope {
  return params.scope ?? "project";
}

export async function listSavedWorkflowsOp(
  _context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<SparkWorkflowsListResult> {
  const params = parseParams(sparkWorkflowsListParamsSchema, rawParams);
  const cwd = params.workspace.workspacePath;
  const scope = scopeOf(params);
  // The hub PROJECT group lists only this projects copy, the global group only the global one - **always** pass a directed scope, never the
  // undirected variant (two-root first-wins would mix global into the project group and hide a shadowed global from the global group).
  const listed = listSavedWorkflows({ cwd, scope });
  // Scanned directories (returned even when missing): the GUI file watcher watches through them.
  return {
    workflows: listed.entries,
    invalid: listed.invalid,
    dir: savedWorkflowRoot(cwd, scope).dir,
  };
}

export async function getSavedWorkflowOp(
  _context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<SparkWorkflowsGetResult> {
  const params = parseParams(sparkWorkflowsGetParamsSchema, rawParams);
  // Directed scope: `global` queries only the global root with no shadowing - the hub global group must see the copy shadowed by a project file.
  const resolved = resolveSavedWorkflow({
    cwd: params.workspace.workspacePath,
    name: params.name,
    scope: scopeOf(params),
  });
  if (!resolved.ok) return toFailure(resolved);
  return {
    ok: true,
    name: resolved.name,
    path: resolved.path,
    scope: resolved.scope,
    meta: resolved.meta,
    script: resolved.script,
  };
}

/**
 * Only the metadata at the top of the file is rewritten: read the current script body back, then overwrite the whole file as `serialize(newMeta, script)`.
 * Read-modify-write completes within one call; no three-way merge (small files, single machine, the user edits them).
 */
export async function updateSavedWorkflowMetaOp(
  _context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<SparkWorkflowsUpdateMetaResult> {
  const params = parseParams(sparkWorkflowsUpdateMetaParamsSchema, rawParams);
  // The meta schemas of shared and contracts are aligned verbatim, but the serializer accepts the contracts type; passing it through once more
  // lets a drift between the two sides blow up here as -32602 instead of writing a file that cannot be read back.
  const meta = SavedWorkflowMetaSchema.parse(params.meta);
  const resolved = resolveSavedWorkflow({
    cwd: params.workspace.workspacePath,
    name: params.name,
    scope: scopeOf(params),
  });
  if (!resolved.ok) return toFailure(resolved);
  await writeFile(resolved.path, serializeSavedWorkflow(meta, resolved.script), "utf8");
  return { ok: true, path: resolved.path };
}

/**
 * Delete by name only: `isValidSavedWorkflowName` runs before path assembly - this ordering is itself the path-traversal defense
 * (the same argument as store.ts), so the protocol takes no path and accepts no `..`. The root is chosen by scope (no longer hardwired to roots[0]):
 * `global` deletes the copy at the machine-global root. A legacy `.workflow.js` of the same name belongs to another parser and is out of view.
 */
export async function deleteSavedWorkflowOp(
  _context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<SparkWorkflowsDeleteResult> {
  const params = parseParams(sparkWorkflowsDeleteParamsSchema, rawParams);
  if (!isValidSavedWorkflowName(params.name)) {
    return { ok: false, reason: "invalid_name" };
  }
  const root = savedWorkflowRoot(params.workspace.workspacePath, scopeOf(params));
  const path = savedWorkflowPath(root, params.name);
  try {
    await unlink(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") return { ok: false, reason: "not_found" };
    return { ok: false, reason: "read_error", detail: describeError(error) };
  }
  return { ok: true, path };
}

/**
 * Run history, attributed to the workflow by `dwf_run.name`. Read-only journal: the hub lives outside any session and cannot see the
 * registry gap of submit-returned-but-row-not-yet-written - those few microtasks are picked up by the next refresh, not worth binding the hub to a session for.
 * When the journal is absent (an injected test store, an implementation without introspection queries) an empty page is returned instead of throwing: the hub shows not-run-yet from it.
 *
 * `project` (default): queries only `dwf_run.cwd === workspacePath`. `global`: does **not** filter by cwd, taking the run history
 * of that name across all projects (a global workflow runs in any project, so its history spans cwd values); each row returns `cwd` for the GUI to label the project.
 */
export async function listSavedWorkflowRunsOp(
  context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<SparkWorkflowsRunsResult> {
  const params = parseParams(sparkWorkflowsRunsParamsSchema, rawParams);
  const journal = resolveDynamicWorkflowJournalStore(context.deps.sessionStore);
  if (journal === undefined || !supportsRunIntrospection(journal)) return { runs: [] };
  const limit = Math.min(SPARK_WORKFLOWS_RUNS_MAX_LIMIT, params.limit);
  const global = scopeOf(params) === "global";
  // Fetch one extra row **only to decide truncated** (the same convention as the run service).
  // The global variant drops the cwd predicate (journal cwd optional = across all projects); the project variant passes cwd, verbatim unchanged.
  const rows = journal.listRuns({
    ...(global ? {} : { cwd: params.workspace.workspacePath }),
    limit: limit + 1,
    ...(params.name === undefined ? {} : { name: params.name }),
  });
  const truncated = rows.length > limit;
  const page = truncated ? rows.slice(0, limit) : rows;
  // Artifact summary: one `listArtifactRows` per row (the journal persistent home), done only when the capability is present - absence means
  // the whole field absent, and the hub chips simply do not render. Data is fetched **only for the rows of this page**, so cost scales with page size (<= 50).
  const artifactsByRun = savedWorkflowRunArtifacts(journal, page);
  const runs: SparkSavedWorkflowRun[] = page.map((row) => ({
    runId: row.runId,
    ...(row.name === undefined ? {} : { name: row.name }),
    status: row.status,
    ...(row.stopReason === undefined ? {} : { stopReason: row.stopReason }),
    createdAt: row.timeCreated,
    updatedAt: row.timeUpdated,
    spentTokens: row.spentTokens,
    ...(row.parentSessionId === undefined ? {} : { parentSessionId: row.parentSessionId }),
    ...(row.toolCallId === undefined ? {} : { toolCallId: row.toolCallId }),
    ...(row.args === undefined ? {} : { args: row.args }),
    // The project directory the run actually ran in: the global variant uses it to label each row; in the project variant it always equals workspacePath, harmless.
    ...(row.cwd === undefined ? {} : { cwd: row.cwd }),
    ...(artifactsByRun.get(row.runId) === undefined
      ? {}
      : { artifacts: artifactsByRun.get(row.runId)! }),
  }));
  return { runs, ...(truncated ? { truncated: true } : {}) };
}

/** Hub chips upper bound: the number of kind icons that fit on one row (same value as the protocol schema `.max(8)`). */
const SAVED_WORKFLOW_RUN_ARTIFACTS_LIMIT = 8;

/**
 * One page of run rows -> the **user-facing artifact** summary of each row.
 *
 * Note on terms: artifact here is output the script publishes to the user via `artifact.*`, not the script top-level return value
 * (the engine-internal `RunSettlement.artifact`).
 *
 * Data is fetched via {@link artifactsOf}: the **same merge rule** as snapshots / `GetWorkflowRun` (only completed rows,
 * same id ascending by version, top-level fields from the latest version); the hub writing the rule again would make the same run artifacts look
 * different between hub and side panel. `listArtifactRows` is not on the engine port, so capability probing happens inside `artifactsOf`:
 * absent => every row gets no entries => the whole field absent (old CLI / injected test store verbatim unchanged).
 *
 * Runs of parts do not enter the table - the caller omits the whole field accordingly, instead of emitting an empty array.
 */
function savedWorkflowRunArtifacts(
  journal: JournalStorePort,
  page: readonly { runId: string }[],
): Map<string, SparkSavedWorkflowRun["artifacts"]> {
  const byRun = new Map<string, SparkSavedWorkflowRun["artifacts"]>();
  for (const row of page) {
    const { artifacts } = artifactsOf(row.runId, journal);
    if (artifacts === undefined || artifacts.length === 0) continue;
    byRun.set(
      row.runId,
      artifacts.slice(0, SAVED_WORKFLOW_RUN_ARTIFACTS_LIMIT).map((artifact) => ({
        id: artifact.id,
        kind: artifact.kind,
        ...(artifact.title === undefined ? {} : { title: artifact.title }),
        version: artifact.version,
        ...(artifact.contentType === undefined ? {} : { contentType: artifact.contentType }),
      })),
    );
  }
  return byRun;
}

/**
 * Move the same-named file from the machine-global root to the `workspace` project root (this direction only: project->global is the model generalization promote-to-global, not a file move). Moved byte-for-byte
 * (frontmatter stores no scope), never overwriting (refuse if the target exists, invariant 7). The name is validated before path assembly.
 * `workspace` is both carrier and target project: core computes the two roots from its cwd and the machine home.
 */
export async function moveSavedWorkflowOp(
  _context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<SparkWorkflowsMoveResult> {
  const params = parseParams(sparkWorkflowsMoveParamsSchema, rawParams);
  const result = moveSavedWorkflow({ cwd: params.workspace.workspacePath, name: params.name });
  if (result.ok) {
    return { ok: true, from: result.from, to: result.to };
  }
  // Core failure branches align with the protocol result verbatim; path / detail are carried through as-is when present (the key omitted when absent).
  switch (result.reason) {
    case "invalid_name":
      return { ok: false, reason: "invalid_name", detail: result.detail };
    case "not_found":
      return { ok: false, reason: "not_found" };
    case "target_exists":
      return { ok: false, reason: "target_exists", path: result.path };
    case "read_error":
    case "write_error":
      return { ok: false, reason: result.reason, path: result.path, detail: result.detail };
  }
}

function toFailure(failure: SavedWorkflowResolveFailure) {
  switch (failure.reason) {
    case "invalid_name":
      return { ok: false as const, reason: failure.reason, detail: failure.detail };
    case "not_found":
      return { ok: false as const, reason: failure.reason };
    case "parse_error":
    case "read_error":
      return { ok: false as const, reason: failure.reason, detail: failure.detail };
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
