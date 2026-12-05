/**
 * The fast / full tiers of the fault matrix (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md "Verification").
 *
 * Only the fast tier runs by default (at least one cell per row, the default suite and CI); `SPARK_FAULT_MATRIX=full` expands to every cell
 * of the spec matrix table (`pnpm test:fault-matrix`). Both tiers share the same test files and the same cell table, only the list lengths differ.
 */

import type { WireFormat } from "./fake-provider-server.js";
import type { ScriptShape } from "./fault-matrix-scripts.js";

const FAULT_MATRIX_FULL: boolean = process.env.SPARK_FAULT_MATRIX === "full";

/** The coordinates of one cell: shape + wire format (Anthropic by default, the spec primary format). */
export interface CellCoordinate {
  shape: ScriptShape;
  apiFormat?: WireFormat;
}

/** Fast-tier cells + full-tier-only cells; the full tier = the union of both. */
export function cells(quick: CellCoordinate[], fullOnly: CellCoordinate[] = []): CellCoordinate[] {
  return FAULT_MATRIX_FULL ? [...quick, ...fullOnly] : quick;
}

/** For the `it.each` title: `W4/anthropic-messages`. */
export function cellName(cell: CellCoordinate): string {
  return `${cell.shape}/${cell.apiFormat ?? "anthropic-messages"}`;
}

/** The per-cell `it` timeout: sandbox subprocess + retry curve; the spec 8 s is the target, buffered here against CI jitter. */
export const CELL_TIMEOUT_MS = 30_000;

/** How long to wait after settlement before rechecking "zero requests" (spec invariant 5). */
export const POST_SETTLE_GRACE_MS = 200;
