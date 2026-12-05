import type { IProjectService, ProjectTask, ProjectTree } from "#src/project/contract.js";
import type { ProjectDisplayOrderKey } from "#src/window-controller/windowController.js";
import type {
  PendingInteractionSummary,
  WindowHostControllerTaskRow,
} from "@spark/shared/zcode-protocol-v4";

/**
 * The live pending-interaction overlay of the phone project tree.
 *
 * 3.16 The phone reads the task list through RPC `project.readTree`; readTree reads only SQLite and cannot get the live interactions in sessions-index,
 * so the phone list could not show 'pending'. Here, on the project service of the phone attachment,
 * the WindowHostController projection rows (from the same source as the desktop sidebar activity) are used to add to each task:
 * - `pendingInteractions`: { permissionCount, userInputCount } (RN contract format)
 * - `pendingInteraction`: a lightweight `{ kind }` marker (the existing KMP ProjectTreeTask only checks whether this field exists);
 *   the projection rows have only counts and no interaction id, so no interactionId is sent, and no sensitive content such as questions/commands is carried
 * When interactions are added or removed, broadcast `state:projects` once, reusing the phone's existing 'reread on receipt' chain.
 *
 * Project order (2026-11-12): the desktop sidebar's manual order exists only in the renderer's sidebar preferences (not written to Host / remote
 * `projects.position`, see docs/superpowers/specs/2026-09-09-virtual-project-design.md section 3.4.1),
 * and the phone can only sort by position, so after a drag the two ends' orders do not match. The desktop renderer reports the actual display order through window-controller,
 * and here a top-level `projectOrder` is added on the phone readTree (one list unified for the local and remote Host, pinned area first),
 * and a change of order likewise broadcasts `state:projects`. An old App does not recognize the field, and behavior is unchanged.
 */
/** An on-the-wire extension of the phone readTree: the project order actually shown in the desktop sidebar; omitted when the desktop has not reported it. */
export type WebRemoteProjectTree = ProjectTree & { projectOrder?: ProjectDisplayOrderKey[] };

/** Data reported by the renderer keeps only legal, deduplicated keys; the cap prevents abnormal calls from inflating the response of every readTree. */
const MAX_PROJECT_ORDER = 5000;
export function normalizeProjectDisplayOrder(input: unknown): ProjectDisplayOrderKey[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const order: ProjectDisplayOrderKey[] = [];
  for (const item of input) {
    if (order.length >= MAX_PROJECT_ORDER) break;
    const { hostId, projectId } = (item ?? {}) as Partial<ProjectDisplayOrderKey>;
    if (typeof hostId !== "string" || typeof projectId !== "string" || !hostId || !projectId)
      continue;
    const key = JSON.stringify([hostId, projectId]);
    if (seen.has(key)) continue;
    seen.add(key);
    order.push({ hostId, projectId });
  }
  return order;
}

function sameProjectOrder(
  left: readonly ProjectDisplayOrderKey[] | undefined,
  right: readonly ProjectDisplayOrderKey[],
): boolean {
  return (
    left?.length === right.length &&
    left.every(
      (key, index) =>
        key.hostId === right[index]!.hostId && key.projectId === right[index]!.projectId,
    )
  );
}

export type WebRemoteProjectTask = Omit<ProjectTask, "pendingInteraction"> & {
  pendingInteractions?: PendingInteractionSummary;
  pendingInteraction?: ProjectTask["pendingInteraction"] | { kind: "permission" | "userInput" };
};

type TaskRows = () => readonly WindowHostControllerTaskRow[];

function taskKey(task: { workspacePath: string; workspaceIdentity?: string; taskId: string }) {
  return `${task.workspaceIdentity?.trim() || task.workspacePath}\0${task.taskId}`;
}

/** The pending-interaction count of a row; returns undefined when there is none or all are 0 (the phone does not show 'pending'). */
export function summarizeTaskRowPendingInteractions(
  row: Pick<WindowHostControllerTaskRow, "activity">,
): PendingInteractionSummary | undefined {
  const summary = row.activity?.pendingInteractions;
  if (!summary || summary.permissionCount + summary.userInputCount <= 0) return undefined;
  return { permissionCount: summary.permissionCount, userInputCount: summary.userInputCount };
}

export function overlayProjectTreeTaskActivity(
  tree: ProjectTree,
  rows: readonly WindowHostControllerTaskRow[],
): ProjectTree {
  if (rows.length === 0 || tree.tasks.length === 0) return tree;
  const byKey = new Map(rows.map((row) => [taskKey(row.address), row]));
  return {
    ...tree,
    // An on-the-wire extension field only (serialized as is by RPC), not consumed on the desktop side, so it is narrowed back to ProjectTree here.
    tasks: tree.tasks.map((task): WebRemoteProjectTask => {
      const row = byKey.get(taskKey(task));
      const summary = row && summarizeTaskRowPendingInteractions(row);
      if (!row || !summary) return task;
      return {
        ...task,
        // Permission first: consistent with the desktop sidebar showing 'waiting for authorization' first.
        pendingInteraction: task.pendingInteraction ?? {
          kind: summary.permissionCount > 0 ? "permission" : "userInput",
        },
        pendingInteractions: summary,
      };
    }) as ProjectTree["tasks"],
  };
}

/** Only tasks that have pending interactions, with counts; the same signature is not broadcast twice. */
export function buildPendingInteractionSignature(
  rows: readonly WindowHostControllerTaskRow[],
): string {
  return rows
    .flatMap((row) => {
      const summary = summarizeTaskRowPendingInteractions(row);
      return summary
        ? [`${taskKey(row.address)}\0${summary.permissionCount}\0${summary.userInputCount}`]
        : [];
    })
    .sort()
    .join("\n");
}

export function decorateProjectServiceWithTaskActivity(
  base: IProjectService,
  readRows: TaskRows,
  readProjectOrder: () => readonly ProjectDisplayOrderKey[] | undefined = () => undefined,
): IProjectService {
  return new Proxy(base, {
    get(target, property, receiver) {
      if (property === "readTree") {
        return async (params?: Parameters<IProjectService["readTree"]>[0]) => {
          const tree = overlayProjectTreeTaskActivity(await target.readTree(params), readRows());
          const projectOrder = readProjectOrder();
          // The readTree of every Host carries the same full list: the phone reads per Host and then merges, and an offline entry must also be able to sort into its original place.
          return projectOrder
            ? ({ ...tree, projectOrder: [...projectOrder] } satisfies WebRemoteProjectTree)
            : tree;
        };
      }
      const value = Reflect.get(target, property, receiver) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/**
 * Start/stop the interaction change listener by phone attachment reference count: with no phone connection, the projection is not subscribed and nothing extra is broadcast,
 * and the desktop sidebar behaves exactly as before the change.
 */
export function createWebRemoteProjectTreeActivityBridge(options: {
  readRows: TaskRows;
  subscribeRows: (onChange: () => void) => { dispose(): void };
  notifyProjectChange: () => void;
}) {
  let retained = 0;
  let subscription: { dispose(): void } | null = null;
  let projectOrder: ProjectDisplayOrderKey[] | undefined;
  return {
    decorate: (base: IProjectService) =>
      decorateProjectServiceWithTaskActivity(base, options.readRows, () => projectOrder),
    /** The sidebar display order reported by the desktop renderer; no broadcast when the content is unchanged, and with no phone connection it only records and does not broadcast. */
    setProjectOrder(input: unknown): void {
      const next = normalizeProjectDisplayOrder(input);
      if (sameProjectOrder(projectOrder, next)) return;
      projectOrder = next;
      if (retained > 0) options.notifyProjectChange();
    },
    retain(): { dispose(): void } {
      retained += 1;
      if (!subscription) {
        let last = buildPendingInteractionSignature(options.readRows());
        subscription = options.subscribeRows(() => {
          const next = buildPendingInteractionSignature(options.readRows());
          if (next === last) return;
          last = next;
          options.notifyProjectChange();
        });
      }
      let released = false;
      return {
        dispose() {
          if (released) return;
          released = true;
          retained -= 1;
          if (retained === 0) {
            subscription?.dispose();
            subscription = null;
          }
        },
      };
    },
  };
}
