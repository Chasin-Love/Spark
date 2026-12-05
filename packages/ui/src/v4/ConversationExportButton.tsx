// v39: small "Export chat" button at the top right of the conversation. Loads all older history first, then saves a .md file.
import { useCallback, useRef, useState } from "react";
import { DownloadIcon } from "lucide-react";
import { toast } from "@/components/ui/toast.js";
import { countExportable, exportFileName, rowsToMarkdown, type ExportableRow } from "@/lib/conversationExport.js";

export function ConversationExportButton({
  getRows,
  canLoadOlder,
  loadAllOlder,
  title,
}: {
  getRows: () => readonly ExportableRow[];
  canLoadOlder: boolean;
  loadAllOlder?: () => Promise<unknown> | void;
  title: string;
}) {
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const onClick = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      let partial = false;
      if (canLoadOlder && loadAllOlder) {
        try {
          await loadAllOlder();
          // v53: wait until the row count stops changing (2 equal checks, up to 3 s) instead of a fixed 150 ms,
          // so the file is not written from a half-updated list while the toast says everything was exported.
          let last = -1;
          let stable = 0;
          let stabilized = false;
          for (let waited = 0; waited < 3000 && stable < 2; waited += 150) {
            await new Promise((resolve) => setTimeout(resolve, 150));
            const n = getRows().length;
            stable = n === last ? stable + 1 : 0;
            last = n;
          }
          stabilized = stable >= 2;
          // v61: if the count never stabilized inside the wait, the list may still be loading;
          // the toast must say so instead of claiming a complete export.
          if (!stabilized) partial = true;
        } catch {
          partial = true;
        }
      } else if (canLoadOlder) {
        partial = true;
      }
      const rows = getRows();
      const now = new Date();
      const blob = new Blob([rowsToMarkdown(rows, title, now)], { type: "text/markdown" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = exportFileName(now);
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      toast(
        partial
          ? `Exported ${countExportable(rows)} messages (only the loaded part; older history could not be loaded)`
          : `Exported ${countExportable(rows)} messages`,
      );
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [canLoadOlder, getRows, loadAllOlder, title]);
  return (
    <button
      type="button"
      data-testid="spark-export-chat"
      aria-label="Export chat as a Markdown file"
      title="Export chat (.md)"
      disabled={busy}
      onClick={onClick}
      className="absolute right-5 top-2 z-20 flex size-7 items-center justify-center rounded-full text-foreground-subtlest outline-none transition-colors hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50"
    >
      <DownloadIcon className="size-4" />
    </button>
  );
}
