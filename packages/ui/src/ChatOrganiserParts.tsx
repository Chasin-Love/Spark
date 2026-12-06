// v38: favourites tiles, folder headers and the "move to folder" menu items for the chat list.
import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Columns2, Folder, FolderPlus, Layers, MessageSquarePlus, Palette, Plus, X } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@/components/ui/context-menu.js";
import type { ChatFolder, ChatOrganise } from "@/lib/sparkChatOrganise.js";
import {
  FRAME_COLOR_PRESETS,
  readEffectiveChatColor,
  readTaskFrameColor,
  removeChatColour,
  setTaskFrameColor,
  subscribeFrameColors,
} from "@/lib/sparkFrameColor.js";

export function SectionLabel({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div
      data-spark-section-label="true"
      className="flex h-6 items-center justify-between px-3 text-[10px] font-semibold uppercase tracking-wide text-foreground-subtlest"
    >
      <span>{children}</span>
      {action}
    </div>
  );
}

type TileTask = { taskId: string; title?: string | null; pinned?: boolean };
function taskTitle(task: TileTask): string {
  return task.title?.trim() || "Untitled";
}

export function FavouritesRow({
  tasks,
  activeTaskId,
  onSelect,
  onRemove,
}: {
  tasks: TileTask[];
  activeTaskId?: string | null;
  onSelect: (taskId: string) => void;
  onRemove: (taskId: string) => void;
}) {
  if (tasks.length === 0) return null;
  // v114 (item 24): the old Favourites strip is now the Pinned section: a grid of rounded-square tiles at the top.
  return (
    <div data-testid="spark-favourites-row" className="mb-1 border-b border-[color-mix(in_oklab,var(--spark-sidebar-ink)_12%,transparent)] pb-1">
      <SectionLabel>Pinned</SectionLabel>
      <div className="grid grid-cols-4 gap-2 px-3 pb-2 pt-1">
        {tasks.map((task) => (
          <button
            key={task.taskId}
            type="button"
            title={`${taskTitle(task)} (unpin from its right-click menu)`}
            data-spark-favourite-tile={task.taskId}
            onClick={() => onSelect(task.taskId)}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onRemove(task.taskId);
            }}
            className={`flex aspect-square w-full items-center justify-center rounded-2xl text-[17px] font-semibold outline-none transition-all hover:scale-[1.04] focus-visible:ring-2 focus-visible:ring-ring/40 ${
              task.taskId === activeTaskId
                ? "bg-[var(--spark-pill-active,var(--color-accent))] text-foreground ring-2 ring-[var(--spark-sidebar-ink)]/50"
                : "bg-[var(--spark-pill-hover,var(--color-accent))] text-foreground-subtle hover:text-foreground"
            }`}
          >
            {Array.from(taskTitle(task))[0]?.toUpperCase()}
          </button>
        ))}
      </div>
    </div>
  );
}

export function FolderHeader({
  folder,
  count,
  startEditing,
  onToggle,
  onRename,
  onDelete,
  onDropTask,
}: {
  folder: ChatFolder;
  count: number;
  startEditing: boolean;
  onToggle: () => void;
  onRename: (name: string) => void;
  onDelete: () => void;
  onDropTask: () => void;
}) {
  const [editing, setEditing] = useState(startEditing);
  const [over, setOver] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);
  const finish = (value: string) => {
    setEditing(false);
    onRename(value);
  };
  return (
    <div
      data-spark-folder-header={folder.id}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        onDropTask();
      }}
      className={`group flex h-7 items-center gap-1 rounded-[9px] px-2 text-ui-base text-foreground-subtle ${
        over ? "bg-[var(--spark-pill-active,var(--color-accent))] ring-2 ring-[var(--spark-sidebar-ink)]/40" : "hover:bg-[var(--spark-pill-hover,var(--color-accent))]"
      }`}
    >
      <button type="button" className="flex min-w-0 flex-1 items-center gap-1.5 text-left outline-none" onClick={onToggle}>
        {folder.open ? <ChevronDown className="size-3.5 shrink-0" /> : <ChevronRight className="size-3.5 shrink-0" />}
        <Folder className="size-3.5 shrink-0" />
        {editing ? (
          <input
            ref={inputRef}
            defaultValue={folder.name}
            className="min-w-0 flex-1 rounded-sm bg-transparent px-1 text-foreground outline-none ring-1 ring-[var(--spark-sidebar-ink)]/40"
            onClick={(e) => e.stopPropagation()}
            onBlur={(e) => finish(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") finish(e.currentTarget.value);
              if (e.key === "Escape") setEditing(false);
            }}
          />
        ) : (
          <span
            className="truncate"
            onDoubleClick={(e) => {
              e.stopPropagation();
              setEditing(true);
            }}
            title="Double click to rename"
          >
            {folder.name}
          </span>
        )}
      </button>
      <span className="text-[11px] text-foreground-subtlest group-hover:hidden">{count}</span>
      <button
        type="button"
        aria-label="Delete folder (chats stay)"
        title="Delete folder (the chats stay)"
        onClick={onDelete}
        className="hidden size-4 items-center justify-center rounded-sm outline-none hover:text-foreground group-hover:flex"
      >
        <X className="size-3" />
      </button>
    </div>
  );
}

export function NewFolderButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label="New folder"
      title="New folder"
      data-testid="spark-new-folder"
      onClick={onClick}
      className="flex size-5 items-center justify-center rounded-sm text-foreground-subtlest outline-none hover:text-foreground"
    >
      <Plus className="size-3.5" />
    </button>
  );
}

/** Item 29: the + in the CHATS header. It no longer makes a folder by itself; it asks what to create. */
export function ChatsPlusMenu({
  onNewChat,
  onNewFolder,
  onNewGroup,
}: {
  onNewChat: () => void;
  onNewFolder: () => void;
  /** Absent when task groups are not available. */
  onNewGroup?: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="Create new"
          title="Create new"
          data-testid="spark-chats-plus"
          className="flex size-5 items-center justify-center rounded-sm text-foreground-subtlest outline-none hover:text-foreground"
        >
          <Plus className="size-3.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={6} className="min-w-48 rounded-xl p-1.5 !shadow-lg duration-150 motion-reduce:animate-none motion-reduce:duration-0">
        <DropdownMenuItem data-testid="spark-plus-new-chat" className="min-h-9 gap-2.5 rounded-lg px-2.5 text-ui-base transition-colors duration-150 motion-reduce:transition-none" onSelect={onNewChat}>
          <MessageSquarePlus className="size-4 text-foreground-subtle" />
          New chat
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem data-testid="spark-plus-new-folder" className="min-h-9 gap-2.5 rounded-lg px-2.5 text-ui-base transition-colors duration-150 motion-reduce:transition-none" onSelect={onNewFolder}>
          <FolderPlus className="size-4 text-foreground-subtle" />
          New folder
        </DropdownMenuItem>
        {onNewGroup ? (
          <DropdownMenuItem data-testid="spark-plus-new-group" className="min-h-9 gap-2.5 rounded-lg px-2.5 text-ui-base transition-colors duration-150 motion-reduce:transition-none" onSelect={onNewGroup}>
            <Layers className="size-4 text-foreground-subtle" />
            New group
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Extra right-click items: favourite on/off and a "Move to folder" submenu. */
export function OrganiseMenuItems({
  taskId,
  folderOrg,
  favourites,
  onToggleFavourite,
  onMove,
  onMoveToNewFolder,
  onOpenBeside,
  chatColorKey,
}: {
  onOpenBeside?: () => void;
  taskId: string;
  folderOrg: ChatOrganise;
  favourites: string[];
  onToggleFavourite: () => void;
  onMove: (folderId: string | null) => void;
  onMoveToNewFolder: () => void;
  /** v129: when set, the menu offers "Chat colour" for this chat (Chasin's colour bubbles). */
  chatColorKey?: string;
}) {
  void favourites;
  void onToggleFavourite;
  const current = folderOrg.assign[taskId] ?? null;
  return (
    <>
      {onOpenBeside ? (
        <ContextMenuItem onSelect={onOpenBeside}>
          <Columns2 className="mr-2 size-3.5" />
          Open beside
        </ContextMenuItem>
      ) : null}
      {chatColorKey ? <ChatColourSubMenu chatColorKey={chatColorKey} /> : null}
      <ContextMenuSub>
        <ContextMenuSubTrigger>
          <Folder className="mr-2 size-3.5" />
          Move to folder
        </ContextMenuSubTrigger>
        <ContextMenuSubContent>
          {folderOrg.folders.map((f) => (
            <ContextMenuItem key={f.id} disabled={f.id === current} onSelect={() => onMove(f.id)}>
              {f.name}
            </ContextMenuItem>
          ))}
          <ContextMenuItem onSelect={onMoveToNewFolder}>
            <Plus className="mr-2 size-3.5" />
            New folder
          </ContextMenuItem>
          {current ? (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem onSelect={() => onMove(null)}>Remove from folder</ContextMenuItem>
            </>
          ) : null}
        </ContextMenuSubContent>
      </ContextMenuSub>
      <ContextMenuSeparator />
    </>
  );
}

/**
 * v129: per-chat colour picker (Chasin's colour bubbles). Sets this chat's colour instantly; the bubble strip
 * at the bottom of the sidebar shows one bubble per colour in use, and the strip's ring follows at once
 * (the swatch ring updates in the click handler, not after a store round-trip). English-only strings, same as
 * the v119 ProjectStrip precedent.
 */
function ChatColourSubMenu({ chatColorKey }: { chatColorKey: string }) {
  const [, bump] = useState(0);
  useEffect(() => subscribeFrameColors(() => bump((n) => n + 1)), []);
  const current = readTaskFrameColor(chatColorKey);
  // v132: also offer Remove when the colour is inherited from the project (the strip shows it too).
  const effective = readEffectiveChatColor(chatColorKey);
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger>
        <Palette className="mr-2 size-3.5" />
        Chat colour
      </ContextMenuSubTrigger>
      <ContextMenuSubContent data-testid="spark-chat-colour-menu" className="w-auto">
        <div className="flex flex-wrap items-center gap-1.5 px-1 py-1">
          {FRAME_COLOR_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              title={preset.name}
              aria-label={preset.name}
              aria-pressed={effective === preset.hex}
              onClick={() => {
                setTaskFrameColor(chatColorKey, preset.hex);
                bump((n) => n + 1);
              }}
              className="size-6 shrink-0 cursor-pointer rounded-full border border-border outline-offset-2 transition-transform hover:scale-110 aria-pressed:outline aria-pressed:outline-2 aria-pressed:outline-foreground"
              style={{ backgroundColor: preset.hex }}
            />
          ))}
          <label
            title="Custom colour"
            className="relative size-6 shrink-0 cursor-pointer overflow-hidden rounded-full border border-border"
            style={{ background: "conic-gradient(#e66, #ee6, #6e6, #6ee, #66e, #e6e, #e66)" }}
          >
            <input
              type="color"
              aria-label="Custom colour"
              value={current ?? "#afb0cc"}
              onChange={(event) => setTaskFrameColor(chatColorKey, event.target.value)}
              className="absolute inset-0 size-full cursor-pointer opacity-0"
            />
          </label>
        </div>
        {effective ? (
          <ContextMenuItem
            data-testid="spark-chat-colour-remove"
            onSelect={() => removeChatColour(chatColorKey)}
          >
            <X className="mr-2 size-3.5" />
            Remove colour
          </ContextMenuItem>
        ) : null}
      </ContextMenuSubContent>
    </ContextMenuSub>
  );
}

import { useSparkChatOrganise } from "@/hooks/useSparkChatOrganise.js";
import { FAVOURITES_KEY, groupTasks, toggleFavourite } from "@/lib/sparkChatOrganise.js";

/** The favourites tiles shown above everything else in the sidebar, across all projects. */
export function SidebarFavourites<T extends TileTask>({
  tasks,
  activeTaskId,
  onSelect,
}: {
  tasks: readonly T[];
  activeTaskId?: string | null;
  onSelect: (task: T) => void;
}) {
  const [org, update] = useSparkChatOrganise(FAVOURITES_KEY);
  // Pinned = tasks pinned with "Pin task" (any project) plus tiles pinned earlier. Right click on a tile unpins the tile entry.
  const base = groupTasks(tasks, org).favourites;
  const seen = new Set(base.map((t) => t.taskId));
  const favourites = [...base, ...tasks.filter((t) => t.pinned && !seen.has(t.taskId))].slice(0, 16);
  return (
    <FavouritesRow
      tasks={favourites}
      activeTaskId={activeTaskId}
      onSelect={(id) => {
        const task = favourites.find((t) => t.taskId === id);
        if (task) onSelect(task);
      }}
      onRemove={(id) => update((o) => toggleFavourite(o, id))}
    />
  );
}
