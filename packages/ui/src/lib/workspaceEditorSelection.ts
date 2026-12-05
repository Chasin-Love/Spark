import type { EditorInfo, OpenInEditorRemoteTarget, RemoteTarget } from "@spark/shared";
import { sortInstalledEditorsForOpenWith } from "@/lib/openWithEditors.js";

const REMOTE_SSH_EDITOR_IDS = ["vscode", "vscode-insiders"];
const REMOTE_WSL_EDITOR_IDS = ["vscode", "vscode-insiders", "explorer"];

export type WorkspaceEditorSelectionKind = "preferred" | "fallback" | "empty" | "explicit";

export interface WorkspaceEditorSelectionState {
  availableEditors: EditorInfo[];
  selectedEditor: EditorInfo | null;
  selectionKind: Exclude<WorkspaceEditorSelectionKind, "explicit">;
}

export function resolveWorkspaceFileManagerEditor(
  availableEditors: EditorInfo[],
  remoteTarget?: RemoteTarget | OpenInEditorRemoteTarget,
): EditorInfo | null {
  // The WSL Explorer already has UNC mapping capability, so "Open in Explorer" should
  // reuse the same editor entry as "Open with → Explorer"; SSH/Docker still fail closed.
  if (remoteTarget?.kind !== "wsl") {
    return null;
  }
  return availableEditors.find((editor) => editor.id === "explorer") ?? null;
}

function filterEditorsByIdOrder(
  installedEditors: EditorInfo[],
  orderedIds: string[],
): EditorInfo[] {
  return orderedIds
    .map((id) => installedEditors.find((editor) => editor.id === id) ?? null)
    .filter((editor): editor is EditorInfo => editor !== null);
}

export function resolveWorkspaceEditorSelection({
  installedEditors,
  selectedEditorId,
  remoteTarget,
}: {
  installedEditors: EditorInfo[];
  selectedEditorId: string | null;
  remoteTarget?: RemoteTarget | OpenInEditorRemoteTarget;
}): WorkspaceEditorSelectionState {
  let availableEditors: EditorInfo[];

  if (remoteTarget?.kind === "ssh") {
    // An SSH workspace path exists only on the remote, and local apps such as Finder/Explorer/Terminal
    // cannot open `/root/...` directly, otherwise they would land on a directory that does not exist locally or is wrong.
    availableEditors = filterEditorsByIdOrder(installedEditors, REMOTE_SSH_EDITOR_IDS);
  } else if (remoteTarget?.kind === "wsl") {
    // A WSL workspacePath is a Linux path, and only the VS Code Remote-WSL and Windows Explorer UNC
    // boundaries can consume it correctly; other local editors cannot keep taking a bare `/home/...`.
    availableEditors = filterEditorsByIdOrder(installedEditors, REMOTE_WSL_EDITOR_IDS);
  } else if (remoteTarget) {
    // A remote path such as Docker has no URI/UNC mapping that a local editor can consume;
    // continuing to show local apps would only make them treat a Linux path as a local path, so it must fail closed at the capability selection layer.
    availableEditors = [];
  } else {
    availableEditors = sortInstalledEditorsForOpenWith(installedEditors);
  }
  const preferredEditor =
    selectedEditorId === null
      ? null
      : availableEditors.find((editor) => editor.id === selectedEditorId) ?? null;
  const fallbackEditor = availableEditors[0] ?? null;

  if (preferredEditor) {
    return {
      availableEditors,
      selectedEditor: preferredEditor,
      selectionKind: "preferred",
    };
  }

  return {
    availableEditors,
    selectedEditor: fallbackEditor,
    selectionKind: fallbackEditor ? "fallback" : "empty",
  };
}

export function shouldPersistWorkspaceEditorSelection(
  selectionKind: WorkspaceEditorSelectionKind,
): boolean {
  // An SSH workspace may automatically fall back to VS Code because local apps are filtered out.
  // Such a fallback is not an explicit user choice and must not override the global editor preference that local workspaces keep using.
  return selectionKind === "explicit";
}
