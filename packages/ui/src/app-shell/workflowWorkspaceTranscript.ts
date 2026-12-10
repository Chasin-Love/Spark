// ============================================================
// The script transcript's pure model
// ============================================================
// One journal node row -> the material for one tool card: kind (Read / Search / Git / Terminal), main text, command line,
// owning phase and round, status word, footer numbers. No React, no DOM, no fetching.
//
// Kind dispatches by **op**, not by kind: `kind` only splits world-read / world-run, while the card wants the four verbs "read file",
// "find something", "git", "run command" - exactly how the files / git / world facade containers are divided.
// Historical rows from before the upgrade have no op (`input_json` is NULL); they fall back to the static graph's step label, with the generic kind "step".

import type { WorkflowRunState, WorkflowRunWorkspaceNode } from "@spark/shared/forge-protocol-v4";
import type { WorkflowCausalityGraphData } from "@/components/workflow-graph/types.js";
import type { PhaseNaming } from "@/components/workflow-graph/phase-name.js";

export type WorkspaceCardKind = "read" | "search" | "git" | "terminal" | "step";

/** A card's static material (excluding state - state lives in `workspaceCardStatus`, because it also overlays the live projection). */
export interface WorkspaceCardModel {
  /** The React key and ToolLayout's toolId / expand-state memory key. */
  key: string;
  node: WorkflowRunWorkspaceNode;
  kind: WorkspaceCardKind;
  op: string | undefined;
  /** Read: path; Search: pattern (glob / grep); Git: subcommand + arguments; Terminal: command line; Step: step label. */
  primary: string;
  /** Search's second argument (grep's glob scope); Git diff's path. */
  secondary?: string;
  /** Terminal: `cmd arg...` (the line after `$` in the expanded panel). */
  command?: string;
  /** The owning phase (looked up by site on the static graph); absent when the graph is unavailable or the site is not on it. */
  phase?: PhaseNaming;
  /** Which invocation of this site this is (journal ordinal); when > 1 the source chip carries a cycle-n marker. */
  round: number;
}

interface WorkspaceCardStatus {
  status: WorkflowRunWorkspaceNode["status"];
  /** The live projection says this step is a resume cache hit (the `replayed` chip). */
  replayed: boolean;
}

function argString(args: readonly unknown[] | undefined, index: number): string | undefined {
  const value = args?.[index];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function argList(args: readonly unknown[] | undefined, index: number): string[] {
  const value = args?.[index];
  if (Array.isArray(value)) return value.map((item) => String(item));
  // In truncated mode an array argument is already JSON preview text.
  if (typeof value === "string" && value.startsWith("[")) return [value];
  return [];
}

/** The display of one argv entry: arguments containing spaces get quotes, matching how they are typed in a terminal. */
export function formatCommandLine(cmd: string, args: readonly string[]): string {
  const quote = (part: string) => (/[\s"']/.test(part) ? JSON.stringify(part) : part);
  return [cmd, ...args].map(quote).join(" ");
}

export function workspaceCardKindOf(op: string | undefined): WorkspaceCardKind {
  if (op === undefined) return "step";
  if (op === "read") return "read";
  if (op === "glob" || op === "grep") return "search";
  if (op.startsWith("git-")) return "git";
  if (op === "run") return "terminal";
  return "step";
}

/** `git-changed-files` -> `changed-files`; used by both the source chip and the main text. */
function gitSubcommand(op: string): string {
  return op.slice("git-".length);
}

/**
 * The site -> phase lookup table. A static graph's step carries `phase`; `source ?? id` is the site id (a may-set-expanded
 * copy carries `source`). A script with no `phase()` marker has no phases, the table is empty, and no card carries a source chip.
 */
function phaseBySiteId(
  graph: WorkflowCausalityGraphData | undefined,
): Map<string, PhaseNaming> {
  const table = new Map<string, PhaseNaming>();
  if (graph === undefined) return table;
  const phases = new Map((graph.phases ?? []).map((phase) => [phase.id, phase] as const));
  for (const step of graph.steps) {
    if (step.phase === undefined) continue;
    const phase = phases.get(step.phase);
    if (phase === undefined) continue;
    table.set(step.source ?? step.id, { id: phase.id, name: phase.name });
  }
  return table;
}

/** Site -> static step label (the fallback main text for historical rows). */
function stepLabelBySiteId(
  graph: WorkflowCausalityGraphData | undefined,
): Map<string, string> {
  const table = new Map<string, string>();
  for (const step of graph?.steps ?? []) table.set(step.source ?? step.id, step.label);
  return table;
}

export function buildWorkspaceCards(
  nodes: readonly WorkflowRunWorkspaceNode[],
  graph: WorkflowCausalityGraphData | undefined,
): WorkspaceCardModel[] {
  const phases = phaseBySiteId(graph);
  const labels = stepLabelBySiteId(graph);
  return nodes.map((node) => {
    const op = node.op;
    const kind = workspaceCardKindOf(op);
    const phase = phases.get(node.siteId);
    const base = {
      key: `${node.siteId}@${node.ordinal}`,
      node,
      kind,
      op,
      round: node.ordinal,
      ...(phase === undefined ? {} : { phase }),
    };
    const fallback = labels.get(node.siteId) ?? node.siteId;
    switch (kind) {
      case "read":
        return { ...base, primary: argString(node.args, 0) ?? fallback };
      case "search": {
        const scope = argString(node.args, 1);
        return {
          ...base,
          primary: argString(node.args, 0) ?? fallback,
          ...(scope === undefined ? {} : { secondary: scope }),
        };
      }
      case "git": {
        const sub = gitSubcommand(op!);
        const target = argString(node.args, 0);
        const shown = node.args?.map((arg) =>
          typeof arg === "string" ? arg : JSON.stringify(arg),
        );
        return {
          ...base,
          primary: `git ${formatCommandLine(sub, shown ?? [])}`,
          ...(target === undefined ? {} : { secondary: target }),
        };
      }
      case "terminal": {
        const cmd = argString(node.args, 0) ?? fallback;
        const command = formatCommandLine(cmd, argList(node.args, 1));
        return { ...base, primary: command, command };
      }
      default:
        return { ...base, primary: fallback };
    }
  });
}

/**
 * The live projection's overlay: only `cached` is added (the replayed chip). State follows the journal row - the beat where the projection says settled while
 * the journal still says running is query lag, caught up on the next `lastEventSequence` rise; conversely, when
 * the journal is ahead of the projection (admission lands before the event is emitted), the projection simply lacks this node.
 */
export function workspaceCardStatus(
  node: WorkflowRunWorkspaceNode,
  run: WorkflowRunState | undefined,
): WorkspaceCardStatus {
  const live = run?.nodes.find(
    (candidate) => candidate.siteId === node.siteId && candidate.ordinal === node.ordinal,
  );
  return { status: node.status, replayed: live?.cached === true };
}

/** The landing spot: the index of the phase's first card; the phase not reached yet (no cards) -> -1 (the panel scrolls to the end). */
export function firstCardIndexOfPhase(
  cards: readonly WorkspaceCardModel[],
  phaseId: string,
): number {
  return cards.findIndex((card) => card.phase?.id === phaseId);
}

/** `1.3s` / `840ms` / `2m 05s`: one step's duration. */
export function formatWorkspaceDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
}

/** `4.1 KB` / `312 B` / `1.2 MB`: the body's size. */
export function formatWorkspaceBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** The status-word criterion for a failed row: the driver's timeout code says "timed out", the rest say the code itself. */
export function isTimeoutError(error: { code: string; message: string } | undefined): boolean {
  if (error === undefined) return false;
  return /timeout|timed ?out/i.test(error.code) || /timed out|timeout/i.test(error.message);
}
