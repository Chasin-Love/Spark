import { useEffect, useMemo, useState } from "react";
import { buildChatColorStrip, stripShortcutIndex, type StripTask } from "@/lib/sparkProjectStrip.js";
import {
  chatColorKeyOf,
  readExplicitProjectFrameColor,
  readFrameColorSeparation,
  readTaskFrameColor,
  removeTaskFrameColorEverywhere,
  subscribeFrameColors,
} from "@/lib/sparkFrameColor.js";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu.js";
import { X } from "lucide-react";

/**
 * v129: Chasin's colour bubbles. One bubble per colour in use among chats, at the bottom of the sidebar.
 * Clicking a bubble opens that colour's newest chat (click green, the green chat opens). The bubble of the
 * currently open chat carries the ring, and the ring moves the moment the colour is set (no store round-trip
 * wait). Right click a bubble: remove that colour from every chat that carries it. Alt+1..8 opens by position.
 *
 * A chat's colour comes from the chat row's right-click menu ("Chat colour"); a chat without its own colour
 * inherits its project's colour, so colours set before v129 still show as bubbles.
 */
export function ProjectStrip<T extends StripTask>({
  tasks,
  activeTask,
  onOpen,
}: {
  tasks: readonly T[];
  /** The currently open chat (its colour decides which bubble carries the ring); undefined when none is open. */
  activeTask?: T;
  onOpen: (task: T) => void;
}) {
  // v131 root-cause fix (his 1:17 report: bubbles and the ring showed about 49 s late, the third bubble
  // "missing"): v129 kept only the bump SETTER in the memo deps. A state setter identity never changes, so
  // the memo never recomputed on a colour change; new bubbles, the ring and a freshly coloured third chat
  // only appeared when the slow task-list poll replaced the tasks array. Keep the version VALUE and depend
  // on it: every colour write re-reads the store in the same render.
  const [colorVersion, setColorVersion] = useState(0);
  useEffect(() => subscribeFrameColors(() => setColorVersion((n) => n + 1)), []);
  const colorOf = (task: T): string | undefined =>
    readTaskFrameColor(chatColorKeyOf(task)) ??
    readExplicitProjectFrameColor(task.workspaceIdentity?.trim() || task.workspacePath);
  const entries = useMemo(
    () => buildChatColorStrip(tasks, colorOf),
    // colorVersion re-reads the colour store on every change, instantly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tasks, colorVersion],
  );
  const activeColor = activeTask ? colorOf(activeTask) : undefined;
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
  // Only colours in use get a bubble; with no coloured chat the strip stays hidden.
  if (entries.length < 1 || !readFrameColorSeparation()) return null;
  return (
    <div data-testid="spark-project-strip" className="mx-3 mb-2 flex flex-wrap items-center gap-2 rounded-xl bg-[var(--spark-pill-surface)] px-2 py-1.5">
      {entries.map((entry, i) => {
        const active = activeColor !== undefined && entry.color === activeColor;
        return (
          <ContextMenu key={entry.color}>
            <ContextMenuTrigger asChild>
              <button
                type="button"
                title={`Open the newest chat with this colour (Alt+${i + 1})`}
                aria-label={`Colour bubble, Alt+${i + 1} opens its newest chat`}
                aria-pressed={active}
                data-spark-strip-dot={entry.color}
                onClick={() => onOpen(entry.newest)}
                className="size-6 shrink-0 cursor-pointer rounded-full border border-black/10 outline-offset-2 transition-transform hover:scale-110 hover:outline hover:outline-2 hover:outline-[color-mix(in_oklab,var(--spark-sidebar-ink)_55%,transparent)] active:scale-95 aria-pressed:outline aria-pressed:outline-2 aria-pressed:outline-[var(--spark-sidebar-ink)] [app-region:no-drag]"
                style={{ backgroundColor: entry.color }}
              />
            </ContextMenuTrigger>
            <ContextMenuContent>
              <ContextMenuItem
                data-testid="spark-strip-remove-colour"
                onSelect={() => removeTaskFrameColorEverywhere(entry.color)}
              >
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
