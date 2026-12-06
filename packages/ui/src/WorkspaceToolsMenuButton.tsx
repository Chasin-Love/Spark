// v131 request C (Chasin 1:17 PM): one clean "Spark tools" entry in the top bar that lists the six new
// features. Recipes and AI comments jump straight to their Settings sections; the other four are
// contextual (they live inside the chat flow and have no page of their own), so their rows carry a
// one-line where-it-lives hint instead of a dead button. English-only by Spark rule.
import type { ReactNode } from "react";
import {
  BookOpenIcon,
  HistoryIcon,
  ListChecksIcon,
  MapIcon,
  MessageSquareIcon,
  Undo2Icon,
  WrenchIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { cn } from "@/components/lib/utils.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { setPendingSettingsSection, type SettingsSectionId } from "@/lib/settingsNavigation.js";
import { useTabStore } from "@/store/TabStoreProvider.js";

const ITEM_CLASS = "gap-2.5 py-1.5";
const ICON_CLASS = "mt-0.5 size-4 shrink-0 self-start text-foreground-subtle";
const HINT_CLASS = "whitespace-normal text-xs leading-snug text-foreground-subtle";

function ToolRow({ icon, label, hint }: { icon: ReactNode; label: string; hint?: string }) {
  return (
    <span className="flex min-w-0 flex-col">
      <span className="flex items-center gap-2.5">
        {icon}
        <span>{label}</span>
      </span>
      {hint ? <span className={cn(HINT_CLASS, "pl-6.5")}>{hint}</span> : null}
    </span>
  );
}

export function WorkspaceToolsMenuButton({ className }: { className?: string }) {
  const openSettingsTab = useTabStore((state) => state.openSettingsTab);
  const openSettingsSection = (section: SettingsSectionId) => {
    setPendingSettingsSection(section);
    openSettingsTab();
  };
  return (
    <DropdownMenu>
      <ControlHintTooltip title="Spark tools" side="bottom">
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-md"
            className={cn(
              "text-foreground hover:bg-hover hover:text-foreground [app-region:no-drag]",
              className,
            )}
            aria-label="Spark tools"
            data-testid="workspace-tools-menu-trigger"
          >
            <WrenchIcon className="size-4" />
          </Button>
        </DropdownMenuTrigger>
      </ControlHintTooltip>
      <DropdownMenuContent align="end" className="w-64 min-w-0">
        <DropdownMenuItem
          className={ITEM_CLASS}
          data-testid="workspace-tools-menu-recipes"
          onSelect={() => openSettingsSection("recipes")}
        >
          <ToolRow
            icon={<BookOpenIcon className={ICON_CLASS} />}
            label="Recipes"
            hint="Opens Settings > Recipes: create, edit and start saved prompts"
          />
        </DropdownMenuItem>
        <DropdownMenuItem
          className={ITEM_CLASS}
          data-testid="workspace-tools-menu-ai-comments"
          onSelect={() => openSettingsSection("general")}
        >
          <ToolRow
            icon={<MessageSquareIcon className={ICON_CLASS} />}
            label="AI comments"
            hint='Opens Settings > General: the "Watch files for AI comments" switch'
          />
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {/* Contextual features: they appear inside the chat flow, so these rows are signposts, not buttons. */}
        <DropdownMenuItem className={ITEM_CLASS}>
          <ToolRow
            icon={<MapIcon className={ICON_CLASS} />}
            label="Repo map"
            hint="Runs by itself at session start; nothing to click"
          />
        </DropdownMenuItem>
        <DropdownMenuItem className={ITEM_CLASS}>
          <ToolRow
            icon={<ListChecksIcon className={ICON_CLASS} />}
            label="Planner checklist"
            hint="Appears when you approve a plan in Plan mode"
          />
        </DropdownMenuItem>
        <DropdownMenuItem className={ITEM_CLASS}>
          <ToolRow
            icon={<HistoryIcon className={ICON_CLASS} />}
            label="Checkpoints"
            hint='On the summary card after Spark edits files: "Undo file changes"'
          />
        </DropdownMenuItem>
        <DropdownMenuItem className={ITEM_CLASS}>
          <ToolRow
            icon={<Undo2Icon className={ICON_CLASS} />}
            label="Restore with choice"
            hint='Inside the checkpoint dialog: "Restore files only" or "Restore files and chat"'
          />
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
