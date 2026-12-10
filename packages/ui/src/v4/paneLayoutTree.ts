// The model and pure state machine of the split-screen Layout layer binary split tree.
// Alignment: Focus points to a Layout pane,
// a pane points to (workspaceScope, sessionId), and SessionDataLayer is unaware of the two layers above.
//
// Design boundaries:
// - Layout = binary split tree (the VS Code editor groups model): any pane can split to the right/down,
//   and nesting gives grids such as 2x2; the leaf cap is MAX_WORKBENCH_PANES (performance baseline 4 panes).
// - Pane binding = { workspaceScope, sessionId }: a pane carries its own workspace ownership (including remote
//   remoteSessionId), and is no longer restricted to the same workspace; the early rule "do not render a split when it belongs to another workspace"
//   is deleted - panes stay resident across workspace tabs.
// - workspaceScope semantics = the primary workspace the session belongs to, which is the connection routing key;
//   it is not "all paths the session can reach" (the auxiliary paths of a future cross-workspace session are
//   session properties, and do not enter the layout layer).
// - The primary pane (workspace-main) is a reserved leaf: it does not enter panes, and its binding follows the existing selection state
//   (activeTaskId -> shell props), to avoid double-writing with sparkSessionStore/tabStore;
//   tabStore (workspace tab semantics) is left completely untouched.
// All transition functions are side-effect free; when nothing changes the original reference is returned (zustand skips re-rendering).

/** The fixed id of the primary pane (reusing the hardcoded paneId, with the testid contract unchanged). */
export const V4_PRIMARY_PANE_ID = "workspace-main";

/** The cap on the number of leaf panes (performance acceptance baseline "4 panes streaming at once without dropped frames"; also the soft cap on CLI child processes). */
export const MAX_WORKBENCH_PANES = 4;

/** Split ratio bounds: the first subtree takes at least 25% and at most 75% (dragging and persistence share the same clamp). */
export const SPLIT_RATIO_MIN = 0.25;
export const SPLIT_RATIO_MAX = 0.75;
export const DEFAULT_SPLIT_RATIO = 0.5;

export function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) {
    return DEFAULT_SPLIT_RATIO;
  }
  return Math.min(SPLIT_RATIO_MAX, Math.max(SPLIT_RATIO_MIN, ratio));
}

/**
 * The workspace ownership of a pane (= the session's primary workspace, the connection routing key).
 * - Local: only workspacePath;
 * - Remote (SSH/WSL/Docker): workspaceIdentity is required (Workspace Identity constraint),
 *   and remoteSessionId points to the connection of remoteWorkspaceSessionStore (resolved by identity when absent).
 */
export interface PaneWorkspaceScope {
  readonly workspacePath: string;
  readonly workspaceIdentity?: string;
  readonly remoteSessionId?: string;
}

/** The unified convention for identity/isolation semantics: workspaceKey = workspaceIdentity?.trim() || workspacePath. */
export function paneWorkspaceKey(scope: PaneWorkspaceScope): string {
  return scope.workspaceIdentity?.trim() || scope.workspacePath;
}

export function paneBindingMatchesSession(
  binding: PaneBinding | null | undefined,
  scope: PaneWorkspaceScope,
  sessionId: string,
): boolean {
  return Boolean(
    binding?.sessionId === sessionId &&
    paneWorkspaceKey(binding.workspaceScope) === paneWorkspaceKey(scope),
  );
}

export interface PaneBinding {
  /** = the primary workspace the session belongs to (connection routing key); auxiliary paths are not here. */
  readonly workspaceScope: PaneWorkspaceScope;
  /** The bound CLI session; null = draft (empty-pane flow: bound in place after the first send's createSession). */
  readonly sessionId: string | null;
  /** A read-only pane renders no composer/input; currently used for the child session opened to the side from a subagent row. */
  readonly readOnly?: boolean;
  /**
   * A binding restored from persistence that has not yet been verified to exist by that scope's sessions-index (the marker itself is not persisted).
   * Present -> cleared by confirmRestoredPaneSession; deleted -> closePane collapses gracefully.
   */
  readonly restoredUnvalidated?: boolean;
}

export type SplitDirection = "row" | "column";

/** IDE-style drag split direction: left/up insert before the anchor, right/down insert after the anchor. */
export type PaneSplitSide = "left" | "right" | "up" | "down";

export type PaneLayoutNode =
  | { readonly type: "leaf"; readonly paneId: string }
  | {
      readonly type: "split";
      /** The split node id (the positioning key for the drag CSS variable and setSplitRatio). */
      readonly id: string;
      readonly direction: SplitDirection;
      /** The ratio of the first subtree, clamped to [0.25, 0.75]. */
      readonly ratio: number;
      readonly first: PaneLayoutNode;
      readonly second: PaneLayoutNode;
    };

export interface PaneLayoutSnapshot {
  readonly root: PaneLayoutNode;
  /** The binding of a non-primary pane; the primary binding follows shell props (activeTaskId) and does not enter this table. */
  readonly panes: Readonly<Record<string, PaneBinding>>;
  /** The app-wide single "current" pane (a single value in the Focus layer). */
  readonly focusedPaneId: string;
}

export const PRIMARY_LEAF: PaneLayoutNode = {
  type: "leaf",
  paneId: V4_PRIMARY_PANE_ID,
};

export const INITIAL_PANE_LAYOUT: PaneLayoutSnapshot = {
  root: PRIMARY_LEAF,
  panes: {},
  focusedPaneId: V4_PRIMARY_PANE_ID,
};

// ============================================================================
// Tree utilities (unchanged paths keep structural sharing = the original reference).
// ============================================================================

/** Collect leaf paneIds in pre-order. */
export function leafPaneIds(node: PaneLayoutNode): string[] {
  if (node.type === "leaf") {
    return [node.paneId];
  }
  return [...leafPaneIds(node.first), ...leafPaneIds(node.second)];
}

export function countPanes(state: PaneLayoutSnapshot): number {
  return leafPaneIds(state.root).length;
}

/** Whether a new pane can still be split off (leaf count < MAX_WORKBENCH_PANES). */
export function canAddPane(state: PaneLayoutSnapshot): boolean {
  return countPanes(state) < MAX_WORKBENCH_PANES;
}

function leafExists(node: PaneLayoutNode, paneId: string): boolean {
  if (node.type === "leaf") {
    return node.paneId === paneId;
  }
  return leafExists(node.first, paneId) || leafExists(node.second, paneId);
}

/** Falls back to primary when the focused pane is not in the tree (for example just closed / restored data is abnormal). */
export function effectiveFocusedPaneId(state: PaneLayoutSnapshot): string {
  return leafExists(state.root, state.focusedPaneId)
    ? state.focusedPaneId
    : V4_PRIMARY_PANE_ID;
}

/** Allocate a new pane id: pane-<n>, n = the largest existing sequence number in the tree + 1 (no collision with the workspace-main/split reserved ids). */
function allocatePaneId(root: PaneLayoutNode): string {
  let max = 0;
  for (const paneId of leafPaneIds(root)) {
    const match = /^pane-(\d+)$/.exec(paneId);
    if (match) {
      max = Math.max(max, Number(match[1]));
    }
  }
  return `pane-${max + 1}`;
}

function splitNodeIds(node: PaneLayoutNode): string[] {
  if (node.type === "leaf") {
    return [];
  }
  return [node.id, ...splitNodeIds(node.first), ...splitNodeIds(node.second)];
}

/** Allocate a new split node id: n<k> (a short id, entering the CSS variable name --v4-split-<id>). */
function allocateSplitNodeId(root: PaneLayoutNode): string {
  let max = 0;
  for (const id of splitNodeIds(root)) {
    const match = /^n(\d+)$/.exec(id);
    if (match) {
      max = Math.max(max, Number(match[1]));
    }
  }
  return `n${max + 1}`;
}

/** Replace the paneId leaf with replacement; paths not hit keep the original reference. */
function replaceLeaf(
  node: PaneLayoutNode,
  paneId: string,
  replacement: PaneLayoutNode,
): PaneLayoutNode {
  if (node.type === "leaf") {
    return node.paneId === paneId ? replacement : node;
  }
  const first = replaceLeaf(node.first, paneId, replacement);
  const second = replaceLeaf(node.second, paneId, replacement);
  if (first === node.first && second === node.second) {
    return node;
  }
  return { ...node, first, second };
}

/** Remove a leaf: the parent split node collapses into the sibling subtree; returns null meaning the whole tree was removed (only when the root is that leaf). */
function removeLeaf(
  node: PaneLayoutNode,
  paneId: string,
): PaneLayoutNode | null {
  if (node.type === "leaf") {
    return node.paneId === paneId ? null : node;
  }
  const first = removeLeaf(node.first, paneId);
  if (first === null) {
    return node.second;
  }
  const second = removeLeaf(node.second, paneId);
  if (second === null) {
    return node.first;
  }
  if (first === node.first && second === node.second) {
    return node;
  }
  return { ...node, first, second };
}

function replaceSplitRatio(
  node: PaneLayoutNode,
  splitId: string,
  ratio: number,
): PaneLayoutNode {
  if (node.type === "leaf") {
    return node;
  }
  if (node.id === splitId) {
    return node.ratio === ratio ? node : { ...node, ratio };
  }
  const first = replaceSplitRatio(node.first, splitId, ratio);
  const second = replaceSplitRatio(node.second, splitId, ratio);
  if (first === node.first && second === node.second) {
    return node;
  }
  return { ...node, first, second };
}

// ============================================================================
// Pure state machine (the unit test target)
// ============================================================================

/**
 * Split at the anchor pane: the anchor leaf is replaced by a split node { anchor, new pane },
 * the new pane is bound to binding (draft or an existing session) and takes over focus.
 * anchor not in the tree / leaf count at the cap -> no-op (original reference).
 */
export function splitPaneAt(
  state: PaneLayoutSnapshot,
  anchorPaneId: string,
  direction: SplitDirection,
  binding: PaneBinding,
): PaneLayoutSnapshot {
  if (!leafExists(state.root, anchorPaneId) || !canAddPane(state)) {
    return state;
  }
  const newPaneId = allocatePaneId(state.root);
  const splitNode: PaneLayoutNode = {
    type: "split",
    id: allocateSplitNodeId(state.root),
    direction,
    ratio: DEFAULT_SPLIT_RATIO,
    first: { type: "leaf", paneId: anchorPaneId },
    second: { type: "leaf", paneId: newPaneId },
  };
  return {
    root: replaceLeaf(state.root, anchorPaneId, splitNode),
    panes: { ...state.panes, [newPaneId]: binding },
    focusedPaneId: newPaneId,
  };
}

/**
 * Split around the anchor pane: left/up put the new pane before the anchor, right/down after it.
 * Drag-to-split needs to keep the user's directional intent; the old splitPaneAt keeps the contract "anchor first, new pane after".
 */
export function splitPaneAtSide(
  state: PaneLayoutSnapshot,
  anchorPaneId: string,
  side: PaneSplitSide,
  binding: PaneBinding,
): PaneLayoutSnapshot {
  if (!leafExists(state.root, anchorPaneId) || !canAddPane(state)) {
    return state;
  }
  const newPaneId = allocatePaneId(state.root);
  const anchorLeaf: PaneLayoutNode = { type: "leaf", paneId: anchorPaneId };
  const newLeaf: PaneLayoutNode = { type: "leaf", paneId: newPaneId };
  const before = side === "left" || side === "up";
  const splitNode: PaneLayoutNode = {
    type: "split",
    id: allocateSplitNodeId(state.root),
    direction: side === "left" || side === "right" ? "row" : "column",
    ratio: DEFAULT_SPLIT_RATIO,
    first: before ? newLeaf : anchorLeaf,
    second: before ? anchorLeaf : newLeaf,
  };
  return {
    root: replaceLeaf(state.root, anchorPaneId, splitNode),
    panes: { ...state.panes, [newPaneId]: binding },
    focusedPaneId: newPaneId,
  };
}

/**
 * Close a pane: the leaf is removed, the parent split node collapses into the sibling subtree; the binding is removed.
 * primary cannot be closed; pane not in the tree -> no-op. When focus is on the closed pane it is returned to primary.
 * Closing a pane != stopping the session: it only unsubscribes the view, and the session keeps running in the CLI.
 */
export function closePane(
  state: PaneLayoutSnapshot,
  paneId: string,
): PaneLayoutSnapshot {
  if (paneId === V4_PRIMARY_PANE_ID || !leafExists(state.root, paneId)) {
    return state;
  }
  const root = removeLeaf(state.root, paneId) ?? PRIMARY_LEAF;
  const panes = { ...state.panes };
  delete panes[paneId];
  return {
    root,
    panes,
    focusedPaneId:
      state.focusedPaneId === paneId ? V4_PRIMARY_PANE_ID : state.focusedPaneId,
  };
}

/** Bind the session in place after the draft pane's first-send createSession. No-op when the pane has no binding / is unchanged (and has no pending-validation marker). */
export function bindPaneSession(
  state: PaneLayoutSnapshot,
  paneId: string,
  sessionId: string,
): PaneLayoutSnapshot {
  const binding = state.panes[paneId];
  if (
    !binding ||
    (binding.sessionId === sessionId && !binding.restoredUnvalidated)
  ) {
    return state;
  }
  // A live binding is authoritative and needs no further validation: rebuild without restoredUnvalidated.
  return {
    ...state,
    panes: {
      ...state.panes,
      [paneId]: { workspaceScope: binding.workspaceScope, sessionId },
    },
  };
}

/**
 * Replace the full session binding of a non-primary pane in place.
 * After a draft split, an ordinary session click used to update only the shell activeTaskId, so the primary
 * draft was overwritten by the new session; here the scope + session owner of the focused secondary is replaced first.
 */
export function replacePaneBinding(
  state: PaneLayoutSnapshot,
  paneId: string,
  binding: PaneBinding,
): PaneLayoutSnapshot {
  if (!state.panes[paneId] || paneId === V4_PRIMARY_PANE_ID) {
    return state;
  }
  return {
    ...state,
    panes: {
      ...state.panes,
      [paneId]: binding,
    },
    focusedPaneId: paneId,
  };
}

export function findPaneIdForSession(
  state: PaneLayoutSnapshot,
  scope: PaneWorkspaceScope,
  sessionId: string,
): string | null {
  for (const [paneId, binding] of Object.entries(state.panes)) {
    if (paneBindingMatchesSession(binding, scope, sessionId)) {
      return paneId;
    }
  }
  return null;
}

/** Drag-resize commit: located by split node id, clamped to [25%, 75%]; returns the original reference when unchanged. */
export function setSplitNodeRatio(
  state: PaneLayoutSnapshot,
  splitId: string,
  ratio: number,
): PaneLayoutSnapshot {
  const root = replaceSplitRatio(state.root, splitId, clampSplitRatio(ratio));
  if (root === state.root) {
    return state;
  }
  return { ...state, root };
}

/** Focus a pane: only accepts leaves that exist in the current tree, and otherwise no-op (original reference). */
export function focusPane(
  state: PaneLayoutSnapshot,
  paneId: string,
): PaneLayoutSnapshot {
  if (state.focusedPaneId === paneId || !leafExists(state.root, paneId)) {
    return state;
  }
  return { ...state, focusedPaneId: paneId };
}

/** After a persistence-restored pane binding is verified present via sessions-index, clear the pending-validation marker. No-op when there is no marker. */
export function confirmRestoredPaneSession(
  state: PaneLayoutSnapshot,
  paneId: string,
): PaneLayoutSnapshot {
  const binding = state.panes[paneId];
  if (!binding?.restoredUnvalidated) {
    return state;
  }
  return {
    ...state,
    panes: {
      ...state.panes,
      [paneId]: {
        workspaceScope: binding.workspaceScope,
        sessionId: binding.sessionId,
      },
    },
  };
}

/**
 * Sidebar/drill-down "open in split": if the session is already in some pane (compared by workspaceKey + sessionId, the
 * ownership/isolation semantics) -> focus it; otherwise split the current focused pane to the right. At the cap with no existing pane -> no-op.
 */
export function openSessionInNewPane(
  state: PaneLayoutSnapshot,
  scope: PaneWorkspaceScope,
  sessionId: string,
): PaneLayoutSnapshot {
  const workspaceKey = paneWorkspaceKey(scope);
  for (const [paneId, binding] of Object.entries(state.panes)) {
    if (
      binding.sessionId === sessionId &&
      paneWorkspaceKey(binding.workspaceScope) === workspaceKey
    ) {
      return focusPane(state, paneId);
    }
  }
  return splitPaneAt(state, effectiveFocusedPaneId(state), "row", {
    workspaceScope: scope,
    sessionId,
  });
}
