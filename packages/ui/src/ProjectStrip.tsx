import { useEffect, useMemo, useState } from "react";
import { buildStrip, projectKeyOf, stripShortcutIndex, type StripTask } from "@/lib/sparkProjectStrip.js";
import { readFrameColorSeparation, readProjectFrameColor, setProjectFrameColor, subscribeFrameColors } from "@/lib/sparkFrameColor.js";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu.js";
import { X } from "lucide-react";

/** Row of coloured dots, one per project. Click or Alt+1..8 opens that project's newest chat. */
export function ProjectStrip<T extends StripTask>({
  tasks,
  activeKey,
  onOpen,
}: {
  tasks: readonly T[];
  activeKey?: string;
  onOpen: (task: T) => void;
}) {
  const entries = useMemo(() => buildStrip(tasks), [tasks]);
  const [, bump] = useState(0);
  useEffect(() => subscribeFrameColors(() => bump((n) => n + 1)), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const i = stripShortcutIndex(e);
      if (i === null || !entries[i]) return;
      e.preventDefault();
      onOpen(entries[i].newest);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [entries, onOpen]);
  if (entries.length < 2 || !readFrameColorSeparation()) return null;
  return (
    <div data-testid="spark-project-strip" className="mx-3 mb-2 flex flex-wrap items-center gap-2 rounded-xl bg-[var(--spark-pill-surface)] px-2 py-1.5">
      {entries.map((entry, i) => {
        const active = entry.key === (activeKey ?? projectKeyOf(entry.newest)) && activeKey !== undefined;
        return (
          <ContextMenu key={entry.key}>
            <ContextMenuTrigger asChild>
              <button
                type="button"
                title={`${entry.label} (Alt+${i + 1})`}
                aria-label={`${entry.label}, Alt+${i + 1}`}
                aria-pressed={active}
                data-spark-strip-dot={entry.key}
                onClick={() => onOpen(entry.newest)}
                className="size-5 shrink-0 rounded-full border border-black/10 outline-offset-2 transition-transform hover:scale-110 aria-pressed:outline aria-pressed:outline-2 aria-pressed:outline-[var(--spark-sidebar-ink)]"
                style={{ backgroundColor: readProjectFrameColor(entry.key) }}
              />
            </ContextMenuTrigger>
            <ContextMenuContent>
              {/* v116 item 35: right click a colour circle, one option with a cross removes that project's colour. */}
              <ContextMenuItem data-testid="spark-strip-remove-colour" onSelect={() => setProjectFrameColor(entry.key, null)}>
                <X className="mr-2 size-3.5" />
                Remove colour
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
        );
      })}
    </div>
  );
}
