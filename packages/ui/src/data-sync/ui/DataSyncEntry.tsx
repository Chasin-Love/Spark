import { useCallback, useEffect, useRef, type MouseEvent, type ReactNode } from "react";
import { BlocksIcon, CableIcon, ChevronDown, UploadCloud, WandIcon } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useRemoteDevicePresentationInput } from "@/hooks/useSourceServerStatuses.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import type { DataSyncCategoryId, DataSyncDialogRequest } from "@/data-sync/contract.js";
import { isDataSyncDeviceOnline } from "@/data-sync/ui/DataSyncDialogContainer.js";
import {
  useDataSyncResultVersion,
  useOpenDataSyncDialog,
} from "@/data-sync/ui/DataSyncDialogProvider.js";

/** The categories the old entries can land on: skills, MCP, plugins. */
export type DataSyncEntryCategory = Extract<DataSyncCategoryId, "skills" | "mcp" | "plugins">;

export type DataSyncEntryRequest = DataSyncDialogRequest;

/** The device online judgment is consistent with the data sync page: taken from the same display input of the management snapshot; no connection is built for it. */
export function useDataSyncDeviceOnline(sourceServerId: string | null | undefined): boolean {
  const input = useRemoteDevicePresentationInput(sourceServerId ?? undefined);
  return input ? isDataSyncDeviceOnline(input) : false;
}

/**
 * The old sync entries uniformly open the data sync dialog.
 * available: the platform can request the device's source-settings attachment (desktop only); Web and mobile remote control do not show the entry.
 * onPushFinished: after any push's device result is written, the mounted page refreshes once, regardless of which entry opened the dialog.
 */
export function useDataSyncEntry(options: { onPushFinished?(): void | Promise<void> } = {}): {
  available: boolean;
  open(request: DataSyncEntryRequest): void;
  dialog: ReactNode;
} {
  const request = useOptionalPlatform()?.requestSourceSettingsAttachment;
  const openDialog = useOpenDataSyncDialog();
  const resultVersion = useDataSyncResultVersion();
  const available = Boolean(request && openDialog);
  const onPushFinishedRef = useRef(options.onPushFinished);
  const seenResultVersionRef = useRef(resultVersion);
  useEffect(() => {
    onPushFinishedRef.current = options.onPushFinished;
  }, [options.onPushFinished]);
  // Reason for the fix: the refresh callback used to be bound to the entry instance that opened the dialog. After minimizing, when that page unmounted and remounted, or when the dialog was restored from the data sync page or
  // the status bar, push completion called only the stale old callback, and the settings page list stayed at the pre-push state. Changed to subscribe to a window-level result version:
  // after a device result is written, each entry page mounted at that time refreshes once; a newly mounted page loads by itself, without a repeated refresh.
  useEffect(() => {
    if (seenResultVersionRef.current === resultVersion) return;
    seenResultVersionRef.current = resultVersion;
    void onPushFinishedRef.current?.();
  }, [resultVersion]);
  const open = useCallback(
    (next: DataSyncEntryRequest) => {
      if (available && openDialog) openDialog(next);
    },
    [available, openDialog],
  );
  return { available, open, dialog: null };
}

const ENTRY_ITEMS: ReadonlyArray<{
  category: DataSyncEntryCategory;
  messageId: string;
  icon: typeof WandIcon;
}> = [
  { category: "skills", messageId: "remote.syncSkills", icon: WandIcon },
  { category: "mcp", messageId: "remote.syncMcp", icon: CableIcon },
  { category: "plugins", messageId: "remote.syncPlugins", icon: BlocksIcon },
];

/** The three sync items shared by the Header more menu and the connection wizard dropdown; disabled when the device is offline. */
export function DataSyncEntryMenuItems(props: {
  disabled?: boolean;
  stopMouseDownPropagation?: boolean;
  onSelect(category: DataSyncEntryCategory): void;
}) {
  const { intl } = useSparkIntl();
  const handleMouseDown = props.stopMouseDownPropagation
    ? (event: MouseEvent) => event.stopPropagation()
    : undefined;
  return (
    <>
      {ENTRY_ITEMS.map(({ category, messageId, icon: Icon }) => (
        <DropdownMenuItem
          key={category}
          data-testid={`data-sync-entry-${category}`}
          disabled={props.disabled}
          onMouseDown={handleMouseDown}
          onSelect={() => props.onSelect(category)}
        >
          <Icon className="size-3.5" />
          {intl.formatMessage({ id: messageId })}
        </DropdownMenuItem>
      ))}
    </>
  );
}

/** The connection wizard's "one-click sync" dropdown. */
export function DataSyncEntryDropdownButton(props: {
  disabled?: boolean;
  onSelect(category: DataSyncEntryCategory): void;
}) {
  const { intl } = useSparkIntl();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="gap-1"
          data-testid="data-sync-entry-trigger"
        >
          <UploadCloud className="size-3.5" aria-hidden="true" />
          {intl.formatMessage({ id: "remote.syncAll" })}
          <ChevronDown className="size-3.5 text-foreground-subtle" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-40">
        <DataSyncEntryMenuItems disabled={props.disabled} onSelect={props.onSelect} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
