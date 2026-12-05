import { useCallback, useRef, useState } from "react";
import type { RemoteProjectEntry, VirtualProject } from "@/project-sidebar/contract.js";
import {
  formatCountMessage,
  type ProjectManagementRow,
} from "@/project-sidebar/project-management-view.js";
import { useProjectDirectory } from "@/project-sidebar/ProjectDirectoryProvider.js";
import { formatProjectError, projectKey } from "@/project-sidebar/view.js";
import { dismissToast, toast, updateToast } from "@/components/ui/toast.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { formatBytes } from "@/resource-manager/resourceUsageView.js";

/** Items successfully removed in this batch; a remote entry is captured before removal, and on undo it is re-registered by the original projectId / roots / membership. */
interface RemovedProject {
  row: ProjectManagementRow;
  entry?: RemoteProjectEntry;
  membershipId?: string;
}
export interface ProjectManagementFailure {
  kind: "remove" | "undo" | "restore" | "purge";
  count: number;
  name: string;
  reason: string;
  retry(): Promise<void>;
}

/** The measurement summary for "Also delete Spark data" in the confirmation dialog; contains only local candidates. */
export interface ProjectDataTotals {
  projects: number;
  sessions: number;
  sessionBytes: number;
  checkpointBytes: number;
  memoryBytes: number;
  totalBytes: number;
}
export interface ProjectRemovalOptions {
  /** The total measured at confirmation time when delete-data is ticked; may be absent on retry (progress advances only by project count). */
  deleteData?: { totalBytes?: number };
}

/** Data is deleted only locally: the data of a remote project is on its device, and removing the entry does not involve data either. */
export const isProjectDataCandidate = (row: ProjectManagementRow) =>
  row.removal === "delete" && row.project.hostId === "local";

export function useProjectManagement() {
  const directory = useProjectDirectory();
  const { intl } = useSparkIntl();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ProjectManagementFailure | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const pending = useRef(0);
  const latest = useRef(directory);
  latest.current = directory;
  // The banner shows only the reason itself, without the "Error:" prefix; known error codes are still translated by the project copy.
  const format = (cause: unknown) =>
    formatProjectError(cause instanceof Error ? cause.message : cause, intl.formatMessage);

  /**
   * Batches execute in the order initiated: not concurrent, and not discarded. body may return a result callback, executed after this batch's refresh ends (also executed if the refresh fails).
   * Bugfix: previously an operation initiated while a batch was in flight was ignored outright. A toast always closes after a click, so in two cases clicking "Undo"
   * was silently swallowed and the project could never be undone: (1) the undo toast popped up before this batch's refresh() ended; (2) the previous batch's toast
   * was still visible when the user started a new batch (a remote removal can take several seconds). Now the toast pops up only after this batch ends, and a later operation
   * queues and waits instead of being discarded. A queued duplicate removal is skipped because the row is no longer in the tree; undo and restore are themselves idempotent.
   */
  const exclusive = (body: () => Promise<(() => void) | void>) => {
    pending.current++;
    setBusy(true);
    const run = queue.current.then(async () => {
      setFailure(null);
      let report: (() => void) | void = undefined;
      try {
        report = await body();
        await latest.current.refresh();
      } finally {
        if (--pending.current === 0) setBusy(false);
        report?.();
      }
    });
    queue.current = run.catch(() => {});
    return run;
  };
  const fail = (
    kind: ProjectManagementFailure["kind"],
    failed: { name: string; cause: unknown }[],
    retry: () => Promise<void>,
  ) => {
    if (!failed.length) return;
    setFailure({
      kind,
      count: failed.length,
      name: failed[0]!.name,
      reason: format(failed[0]!.cause),
      retry,
    });
  };

  /** Read-only measurement; returns null when an old Agent does not support it or the service is unavailable, and the dialog hides the option accordingly. */
  // Stable reference: the dialog triggers measurement by "batch + measuring function", and a function that changes on every render would re-measure repeatedly.
  const measureData = useCallback(
    async (rows: readonly ProjectManagementRow[]): Promise<ProjectDataTotals | null> => {
      const ids = rows.filter(isProjectDataCandidate).map((row) => row.project.id);
      const service = latest.current.service;
      if (!ids.length || !service) return null;
      try {
        const { projects } = await service.measureProjectData(ids, "local");
        const sum = (pick: (entry: (typeof projects)[number]) => number) =>
          projects.reduce((total, entry) => total + pick(entry), 0);
        const totals = {
          projects: ids.length,
          sessions: sum((entry) => entry.sessions),
          sessionBytes: sum((entry) => entry.sessionBytes),
          checkpointBytes: sum((entry) => entry.checkpointBytes),
          memoryBytes: sum((entry) => entry.memoryBytes),
        };
        return {
          ...totals,
          totalBytes: totals.sessionBytes + totals.checkpointBytes + totals.memoryBytes,
        };
      } catch (cause) {
        logger.warn("[project-management] Failed to measure the project data", { count: ids.length, cause });
        return null;
      }
    },
    [],
  );

  /**
   * Deletes the data of removed local projects one by one, showing a resident progress toast meanwhile. A project kept because its session is still running, or with a file that cannot be deleted,
   * counts as failed: it stays soft-deleted, recoverable, and only this step can be retried.
   */
  const purgeRows = async (rows: readonly ProjectManagementRow[], totalBytes?: number) => {
    const failed: { row: ProjectManagementRow; cause: unknown }[] = [];
    let freed = 0;
    let done = 0;
    const progress = () => ({
      value: totalBytes ? freed / totalBytes : done / rows.length,
      label: totalBytes
        ? intl.formatMessage(
            { id: "projectManagement.data.progressAmount" },
            { done: formatBytes(freed), total: formatBytes(totalBytes) },
          )
        : formatBytes(freed),
      tone: "destructive" as const,
    });
    const id = toast(formatCountMessage(intl, "projectManagement.data.progress", rows.length), {
      position: "bottom-center",
      dedupeKey: "project-management-data-progress",
      variant: "info",
      durationMs: 0,
      progress: progress(),
    });
    for (const row of rows) {
      try {
        if (!latest.current.service) throw new Error("project.service-unavailable");
        const result = await latest.current.service.deleteProjectData(row.project.id, "local");
        freed += result.freedBytes;
        if (result.runningSessions > 0) throw new Error("project.data-session-running");
        if (result.referencedSessions > 0) throw new Error("project.data-session-referenced");
        if (result.failed > 0) throw new Error("project.data-delete-failed");
      } catch (cause) {
        failed.push({ row, cause });
        logger.error("[project-management] Failed to delete the project data", {
          projectId: row.project.id,
          cause,
        });
      }
      done++;
      updateToast(id, { progress: progress() });
    }
    dismissToast(id);
    return { freed, failed };
  };

  const purge = (rows: readonly ProjectManagementRow[]) =>
    exclusive(async () => {
      const { freed, failed } = await purgeRows(rows);
      fail(
        "purge",
        failed.map(({ row, cause }) => ({ name: row.project.name, cause })),
        () => purge(failed.map(({ row }) => row)),
      );
      const succeeded = rows.length - failed.length;
      if (!succeeded) return;
      return () =>
        resultToast(
          formatCountMessage(intl, "projectManagement.data.deletedToast", succeeded, {
            size: formatBytes(freed),
          }),
        );
    });

  const resultToast = (message: string) =>
    toast(message, {
      position: "bottom-center",
      dedupeKey: "project-management-result",
      variant: "success",
      dismissible: true,
      dismissLabel: intl.formatMessage({ id: "projectManagement.dismiss" }),
    });

  /** purgeAlso: projects already removed and only missing the data deletion (the previous batch's data deletion failed, retried together with the removal failure). */
  const remove = (
    rows: readonly ProjectManagementRow[],
    options: ProjectRemovalOptions = {},
    purgeAlso: readonly ProjectManagementRow[] = [],
  ) =>
    exclusive(async () => {
      // Fix the identity set at confirmation time; later refreshes, searches or repeated clicks cannot expand an already confirmed batch.
      const candidates = [...new Map(rows.map((row) => [row.key, row])).values()];
      const removed: RemovedProject[] = [];
      const failed: { row: ProjectManagementRow; cause: unknown }[] = [];
      for (const row of candidates) {
        const current = latest.current;
        // A row that was deleted elsewhere after confirmation or whose entry has changed is skipped directly, and no command is reissued against the new state.
        const alive = current.tree.projects.some(
          (project) => projectKey(project) === row.key && !project.deleted,
        );
        const entryId = current.availability.get(row.key)?.entryId;
        if (!alive || (row.removal === "entry" && entryId !== row.entryId)) continue;
        try {
          if (row.removal === "delete") {
            if (!current.service) throw new Error("project.service-unavailable");
            await current.service.deleteProject(row.project.id, row.project.hostId);
            removed.push({ row });
          } else if (row.removal === "entry" && row.entryId) {
            if (!current.remoteService) throw new Error("remote-project.entry-not-found");
            const entry = current.directory.entries.find((item) => item.id === row.entryId);
            await current.remoteService.removeEntry(row.entryId);
            removed.push({
              row,
              ...(entry ? { entry } : {}),
              ...(row.host ? { membershipId: row.host.membershipId } : {}),
            });
          }
        } catch (cause) {
          failed.push({ row, cause });
          logger.error("[project-management] Failed to remove the project", {
            projectId: row.project.id,
            hostId: row.project.hostId,
            removal: row.removal,
            cause,
          });
        }
      }
      if (options.deleteData) {
        const local = [
          ...removed.map(({ row }) => row).filter(isProjectDataCandidate),
          ...purgeAlso,
        ];
        // The project leaves the list first and data deletion continues in the background; a refresh failure does not block deletion, and one more refresh happens at the end of this batch.
        if (local.length) await latest.current.refresh().catch(() => {});
        const purged = local.length
          ? await purgeRows(local, options.deleteData.totalBytes)
          : { freed: 0, failed: [] };
        const purgeFailed = purged.failed.map(({ row }) => row);
        // Fix reason: two banners used to write to the same failure one after the other, so a removal failure overwrote a data deletion failure, which then had no retry entry.
        // The removal-failure banner takes priority, and its retry reruns in the same batch together with these data-deletion-failed projects.
        if (failed.length)
          fail(
            "remove",
            failed.map(({ row, cause }) => ({ name: row.project.name, cause })),
            () =>
              remove(
                failed.map(({ row }) => row),
                { deleteData: {} },
                purgeFailed,
              ),
          );
        else
          fail(
            "purge",
            purged.failed.map(({ row, cause }) => ({ name: row.project.name, cause })),
            () => purge(purgeFailed),
          );
        if (!removed.length) return;
        // No undo: a local project can no longer be recovered, and undoing only the remote entry would mislead.
        return () =>
          resultToast(
            formatCountMessage(intl, "projectManagement.data.removedToast", removed.length, {
              size: formatBytes(purged.freed),
            }),
          );
      }
      fail(
        "remove",
        failed.map(({ row, cause }) => ({ name: row.project.name, cause })),
        () => remove(failed.map(({ row }) => row)),
      );
      if (!removed.length) return;
      return () =>
        toast(formatCountMessage(intl, "projectManagement.removedToast", removed.length), {
          position: "bottom-center",
          dedupeKey: "project-management-result",
          // The default style renders no action button; a result with undo uses the notice (info) style.
          variant: "info",
          dismissible: true,
          dismissLabel: intl.formatMessage({ id: "projectManagement.dismiss" }),
          actionLabel: intl.formatMessage({ id: "projectManagement.undo" }),
          onAction: () => void undo(removed),
        });
    });

  const undo = (removed: readonly RemovedProject[]) =>
    exclusive(async () => {
      const failed: { item: RemovedProject; cause: unknown }[] = [];
      let restored = 0;
      for (const item of removed) {
        const { row, entry } = item;
        try {
          if (row.removal === "delete") {
            await latest.current.service!.restoreProject(row.project.id, row.project.hostId);
          } else {
            // An old entry without projectId has no remote identity, and re-registering would become another project, so it can only report a failure.
            if (!entry?.projectId || !latest.current.remoteService)
              throw new Error("project.undo-unavailable");
            await latest.current.remoteService.addEntry({
              hostId: entry.hostId,
              ...(item.membershipId ? { expectedMembershipId: item.membershipId } : {}),
              project: { projectId: entry.projectId, name: entry.name, roots: entry.roots },
            });
          }
          restored++;
        } catch (cause) {
          failed.push({ item, cause });
          logger.error("[project-management] Failed to undo the removal", {
            projectId: row.project.id,
            hostId: row.project.hostId,
            cause,
          });
        }
      }
      if (restored) restoredToast(restored);
      fail(
        "undo",
        failed.map(({ item, cause }) => ({ name: item.row.project.name, cause })),
        () => undo(failed.map(({ item }) => item)),
      );
    });

  const restore = (project: VirtualProject) =>
    exclusive(async () => {
      try {
        await latest.current.service!.restoreProject(project.id, project.hostId);
        restoredToast(1);
      } catch (cause) {
        logger.error("[project-management] Failed to restore the project", { projectId: project.id, cause });
        fail("restore", [{ name: project.name, cause }], () => restore(project));
      }
    });

  const restoredToast = (count: number) =>
    toast(formatCountMessage(intl, "projectManagement.restoredToast", count), {
      position: "bottom-center",
      dedupeKey: "project-management-result",
    });

  return {
    ...directory,
    busy,
    failure,
    remove,
    restore,
    measureData,
    dismissFailure: () => setFailure(null),
  };
}
