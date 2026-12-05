import { useEffect, useRef, useState } from "react";
import { Brain, History, MessageSquare, Trash2 } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { Input } from "@/components/ui/input.js";
import { cn } from "@/components/lib/utils.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import {
  formatCountMessage,
  summarizeProjectRemoval,
  type ProjectManagementRow,
} from "@/project-sidebar/project-management-view.js";
import { DeviceTag } from "@/project-sidebar/ProjectManagementRow.js";
import {
  isProjectDataCandidate,
  type ProjectDataTotals,
  type ProjectRemovalOptions,
} from "@/project-sidebar/useProjectManagement.js";
import { formatBytes } from "@/resource-manager/resourceUsageView.js";

/** undefined = no local candidate in this batch; "measuring" = being computed; null = measurement failed or no data, hide the option. */
type DataState = ProjectDataTotals | "measuring" | null | undefined;

/**
 * The row set at confirmation time is frozen by the caller; the dialog shows only the consequences split by device.
 * A local candidate can tick "Also delete Spark data": unticked by default on every open, and ticking rewrites the title, description and button, and requires typing a confirmation word.
 */
export function ProjectRemovalDialog({
  rows,
  measureData,
  onCancel,
  onConfirm,
}: {
  rows: readonly ProjectManagementRow[] | null;
  measureData?(rows: readonly ProjectManagementRow[]): Promise<ProjectDataTotals | null>;
  onCancel(): void;
  onConfirm(rows: readonly ProjectManagementRow[], options?: ProjectRemovalOptions): void;
}) {
  const { intl, locale } = useSparkIntl();
  const msg = (id: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id: `projectManagement.${id}` }, values);
  const count = (id: string, n: number, values?: Record<string, string | number>) =>
    formatCountMessage(intl, `projectManagement.${id}`, n, values);
  // Keep the previous batch's content during the close animation, so the dialog does not go empty before fading out.
  const last = useRef(rows);
  if (rows) last.current = rows;
  const shown = rows ?? last.current;
  const [data, setData] = useState<DataState>(undefined);
  const [deleteData, setDeleteData] = useState(false);
  const [word, setWord] = useState("");

  // Re-measure on every new batch opened and reset the option to unticked; results of a late old batch are discarded.
  useEffect(() => {
    if (!rows) return;
    setDeleteData(false);
    setWord("");
    if (!measureData || !rows.some(isProjectDataCandidate)) {
      setData(undefined);
      return;
    }
    let current = true;
    setData("measuring");
    void measureData(rows).then((totals) => {
      if (!current) return;
      setData(totals && (totals.sessions > 0 || totals.totalBytes > 0) ? totals : null);
    });
    return () => {
      current = false;
    };
  }, [rows, measureData]);

  const summary = shown ? summarizeProjectRemoval(shown) : null;
  const hasLocal = summary?.devices.some((device) => device.hostId === "local");
  const hasRemote = summary?.devices.some((device) => device.hostId !== "local");
  const localCount = shown?.filter(isProjectDataCandidate).length ?? 0;
  const totals = data && data !== "measuring" ? data : null;
  const confirmWord = msg("confirm.data.word");
  const deleting = deleteData && Boolean(totals);
  const remoteDevices = new Intl.ListFormat(locale, { type: "conjunction" }).format(
    (summary?.devices ?? [])
      .filter((device) => device.hostId !== "local")
      .map((device) => device.label ?? device.hostId),
  );
  const toggleData = (checked: boolean) => {
    setDeleteData(checked);
    // Unticking clears the confirmation word, and ticking again requires typing it again.
    setWord("");
  };
  const [typePrefix, typeSuffix] = msg("confirm.data.type", { word: "\u0000" }).split("\u0000");

  return (
    <AlertDialog open={Boolean(rows)} onOpenChange={(open) => !open && onCancel()}>
      <AlertDialogContent data-testid="project-management-confirm">
        {shown && summary ? (
          <>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {deleting
                  ? count("confirm.data.title", shown.length)
                  : count("confirm.title", shown.length)}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {deleting && totals
                  ? count("confirm.data.description", localCount, {
                      sessions: count("sessionsCount", totals.sessions),
                    })
                  : // When removing only 1 project use a singular sentence (pronouns/verbs in languages such as Russian change with number, and it used to be fixed to plural).
                    count("confirm.description", shown.length, { sessions: summary.sessions })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <div className="divide-y divide-border rounded-xl border border-border bg-surface px-3">
              {summary.devices.map((device) => (
                <div
                  key={device.hostId}
                  data-testid="project-management-confirm-device"
                  data-host-id={device.hostId}
                  className="flex min-w-0 flex-col gap-0.5 py-2.5"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="min-w-0 flex-1 text-ui-base">
                      {count("projectsCount", device.count)}
                    </span>
                    <DeviceTag host={device.host} label={device.label} />
                  </div>
                  {device.hostId !== "local" ? (
                    <span className="text-ui-sm text-foreground-subtle">
                      {formatCountMessage(
                        intl,
                        "projectManagement.confirm.remoteNote",
                        device.count,
                        {
                          device: device.label ?? device.hostId,
                        },
                      )}
                    </span>
                  ) : null}
                </div>
              ))}
            </div>
            {data ? (
              <label
                data-testid="project-management-confirm-data"
                data-checked={deleting ? "true" : "false"}
                className={cn(
                  "flex min-w-0 cursor-pointer items-start gap-2.5 rounded-xl px-3 py-3",
                  deleting
                    ? "bg-destructive-surface text-destructive-surface-foreground"
                    : "border border-border",
                )}
              >
                <Checkbox
                  className="mt-0.5"
                  checked={deleting}
                  disabled={!totals}
                  onCheckedChange={(checked) => toggleData(checked === true)}
                />
                <span
                  className={cn("flex min-w-0 flex-1 flex-col", deleting ? "gap-2" : "gap-0.5")}
                >
                  <span className={cn("flex items-center gap-2", deleting && "font-medium")}>
                    <span className="min-w-0 flex-1 text-ui-base">
                      {count("confirm.data.option", localCount)}
                    </span>
                    <span
                      className={cn("shrink-0 tabular-nums", !deleting && "text-foreground-subtle")}
                    >
                      {totals ? formatBytes(totals.totalBytes) : msg("confirm.data.calculating")}
                    </span>
                  </span>
                  {deleting && totals ? (
                    <>
                      <span className="flex flex-col gap-1.5">
                        <DataLine
                          icon={MessageSquare}
                          label={count("confirm.data.sessions", totals.sessions)}
                          bytes={totals.sessionBytes}
                        />
                        {totals.checkpointBytes > 0 ? (
                          <DataLine
                            icon={History}
                            label={msg("confirm.data.checkpoints")}
                            bytes={totals.checkpointBytes}
                          />
                        ) : null}
                        {totals.memoryBytes > 0 ? (
                          <DataLine
                            icon={Brain}
                            label={msg("confirm.data.memory")}
                            bytes={totals.memoryBytes}
                          />
                        ) : null}
                      </span>
                      <span className="text-ui-sm">
                        {hasRemote
                          ? msg("confirm.data.notDeletedRemote", { devices: remoteDevices })
                          : msg("confirm.data.notDeleted")}
                      </span>
                    </>
                  ) : (
                    <span className="text-ui-sm text-foreground-subtle">
                      {count("confirm.data.note", localCount)}
                    </span>
                  )}
                </span>
              </label>
            ) : null}
            {deleting ? (
              <>
                <span className="text-ui-sm text-foreground-subtle">
                  {count("confirm.data.noRestore", localCount)}
                </span>
                <label className="flex flex-col gap-1.5">
                  <span className="text-ui-sm text-foreground-subtle">
                    {typePrefix}
                    <b className="font-mono font-medium text-foreground">{confirmWord}</b>
                    {typeSuffix}
                  </span>
                  <Input
                    data-testid="project-management-confirm-data-word"
                    size="lg"
                    className="font-mono"
                    autoComplete="off"
                    spellCheck={false}
                    value={word}
                    onChange={(event) => setWord(event.target.value)}
                  />
                </label>
              </>
            ) : (
              <div className="flex flex-col gap-1 text-ui-sm text-foreground-subtle">
                {hasLocal ? <span>{msg("confirm.restoreLocal")}</span> : null}
                {hasRemote ? <span>{msg("confirm.restoreRemote")}</span> : null}
              </div>
            )}
            <AlertDialogFooter>
              <AlertDialogCancel size="lg">{msg("confirm.cancel")}</AlertDialogCancel>
              <AlertDialogAction
                data-testid="project-management-confirm-remove"
                variant="destructive"
                size="lg"
                disabled={!rows || (deleting && word.trim() !== confirmWord)}
                onClick={() =>
                  rows &&
                  onConfirm(
                    rows,
                    deleting && totals ? { deleteData: { totalBytes: totals.totalBytes } } : {},
                  )
                }
              >
                {deleting && totals ? (
                  <>
                    <Trash2 className="size-4" aria-hidden="true" />
                    {msg("confirm.data.confirm", { size: formatBytes(totals.totalBytes) })}
                  </>
                ) : (
                  count("removeSelected", shown.length)
                )}
              </AlertDialogAction>
            </AlertDialogFooter>
          </>
        ) : null}
      </AlertDialogContent>
    </AlertDialog>
  );
}

function DataLine({
  icon: Icon,
  label,
  bytes,
}: {
  icon: typeof MessageSquare;
  label: string;
  bytes: number;
}) {
  return (
    <span className="flex items-center gap-2 text-ui-sm">
      <Icon className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1">{label}</span>
      <span className="tabular-nums">{formatBytes(bytes)}</span>
    </span>
  );
}
