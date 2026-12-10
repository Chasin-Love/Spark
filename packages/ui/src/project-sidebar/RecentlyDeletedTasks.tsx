import { useCallback, useEffect, useRef, useState } from "react";
import { RotateCcw, Trash2 } from "lucide-react";
import type { SparkTrashedTask } from "@spark/services";
import { Button } from "@/components/ui/button.js";
import { useBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { logger } from "@/logger.js";

/**
 * Spark: "Recently deleted". Lists the safety copies Delete writes to ~/.spark/v2/trash and lets the
 * user bring a task back. Restore never erases the backup file. Warns, never blocks.
 */
export function RecentlyDeletedTasks() {
  const { intl } = useSparkIntl();
  const msg = (id: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id: `recentlyDeleted.${id}` }, values);
  const { sparkTaskService: service } = useBaseWorkspaceServices();
  const [items, setItems] = useState<SparkTrashedTask[] | null>(null);
  const [error, setError] = useState(false);
  const [busyFile, setBusyFile] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const confirm = useConfirmDialog();
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );
  const load = useCallback(async () => {
    setError(false);
    try {
      const list = (await service.listTrashedTasks?.()) ?? [];
      if (alive.current) setItems(list);
    } catch (e) {
      logger.warn("[recently-deleted] list failed", { error: e });
      if (alive.current) setError(true);
    }
  }, [service]);
  useEffect(() => {
    void load();
  }, [load]);
  const restore = async (item: SparkTrashedTask) => {
    if (!service.restoreTrashedTask || busyFile) return;
    setBusyFile(item.fileName);
    setNote(null);
    try {
      const result = await service.restoreTrashedTask({ fileName: item.fileName });
      if (alive.current)
        setNote(
          result.status === "restored"
            ? msg("restored", { title: item.title })
            : msg("notRestorable", { title: item.title, reason: result.reason ?? "unavailable" }),
        );
    } catch (e) {
      logger.warn("[recently-deleted] restore failed", { error: e });
      if (alive.current) setNote(msg("restoreFailed", { title: item.title }));
    } finally {
      if (alive.current) setBusyFile(null);
      await load();
    }
  };
  const emptyTrash = async () => {
    if (!service.emptyTrash || busyFile || !items?.length) return;
    const ok = await confirm({
      intent: "recently-deleted-empty-trash",
      title: msg("emptyTitle", { count: items.length }),
      description: msg("emptyDescription"),
      confirmLabel: msg("emptyConfirm"),
      confirmVariant: "destructive",
    });
    if (!ok) return;
    setBusyFile("*");
    try {
      const result = await service.emptyTrash();
      if (alive.current) setNote(msg("emptied", { removed: result.removed, failed: result.failed }));
    } catch (e) {
      logger.warn("[recently-deleted] empty trash failed", { error: e });
      if (alive.current) setNote(msg("emptyFailed"));
    } finally {
      if (alive.current) setBusyFile(null);
      await load();
    }
  };
  return (
    <section data-testid="recently-deleted" className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-ui-xl font-medium">{msg("title")}</h2>
          <p className="text-ui-sm text-foreground-subtle">{msg("description")}</p>
        </div>
        <Button
          data-testid="recently-deleted-empty-trash"
          variant="ghost"
          disabled={busyFile !== null || !items?.length || !service.emptyTrash}
          className="bg-destructive-surface text-destructive-surface-foreground hover:bg-destructive-surface"
          onClick={() => void emptyTrash()}
        >
          <Trash2 className="size-4" />
          {msg("emptyButton")}
        </Button>
      </div>
      {error ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-ui-base text-destructive">
          <span>{msg("loadFailed")}</span>
          <Button variant="outline" onClick={() => void load()}>
            {msg("retry")}
          </Button>
        </div>
      ) : null}
      {note ? (
        <p role="status" data-testid="recently-deleted-note" className="text-ui-sm text-foreground-subtle">
          {note}
        </p>
      ) : null}
      {items === null && !error ? (
        <p role="status" className="py-4 text-ui-base text-foreground-subtle">
          {msg("loading")}
        </p>
      ) : items && items.length === 0 ? (
        <p className="py-4 text-ui-base text-foreground-subtle">{msg("empty")}</p>
      ) : (
        <ul className="space-y-2">
          {(items ?? []).map((item) => (
            <li
              key={item.fileName}
              data-testid={`recently-deleted-row-${item.taskId}`}
              className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-md border border-border px-3 py-2"
            >
              <div className="min-w-0">
                <div className="truncate text-ui-base font-medium">{item.title}</div>
                <div className="truncate text-ui-sm text-foreground-subtle">
                  {item.workspacePath} · {new Date(item.exportedAt).toLocaleString()}
                  {item.messageCount !== null ? ` · ${msg("messages", { count: item.messageCount })}` : ""}
                </div>
              </div>
              {item.status === "deleted" ? (
                <Button
                  variant="outline"
                  data-testid={`recently-deleted-restore-${item.taskId}`}
                  disabled={busyFile !== null}
                  onClick={() => void restore(item)}
                >
                  <RotateCcw className="size-4" />
                  {msg("restore")}
                </Button>
              ) : (
                <span className="text-ui-sm text-foreground-subtle">
                  {msg(item.status === "restored" ? "alreadyRestored" : "purged")}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
