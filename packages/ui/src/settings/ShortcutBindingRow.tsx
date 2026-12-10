import { Keyboard, Pencil, Trash2 } from "lucide-react";
import type { ShortcutCommandEntry, ShortcutCommandId } from "@spark/shared";
import { Button } from "@/components/ui/button.js";
import { Kbd, KbdGroup } from "@/components/ui/kbd.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { formatShortcutBindingLabelParts } from "@/shortcuts/label.js";

export interface RecordingState {
  commandId: ShortcutCommandId;
  /** Recording mode: replace = replace one binding (bindingIndex points to an existing entry, null = unassigned, record the first); add = append one to the command. */
  mode: "replace" | "add";
  /** Target index in replace mode; null in add mode. */
  bindingIndex: number | null;
  /** Live preview label while recording; null means there is no complete combination yet. */
  preview: string | null;
  /** Conflict / invalid hint (post-i18n text), shown in red. */
  error: string | null;
  /** Pending binding to confirm when occupied by another app command; after the "Bind anyway" second confirmation it takes over the binding (system reserved keys offer no confirm entry). */
  conflictBinding: string | null;
}

interface ShortcutBindingRowProps {
  entry: ShortcutCommandEntry;
  /** The post-i18n command name (formatted uniformly by the main component and passed in). */
  commandLabel: string;
  bindings: readonly string[];
  /** Whether the command has a user override entry (when true the keycaps mark the customization in the brand color). */
  isOverridden: boolean;
  saving?: boolean;
  isRecording: boolean;
  recording: RecordingState | null;
  /** Web menu-channel command: the record entry is grayed out (the default key is consumed fixedly by the root-level fallback listener). */
  menuChannelUnavailable: boolean;
  /** Replace one binding (index = index in the effective list; null = unassigned, record the first). */
  onRecord: (bindingIndex: number | null) => void;
  onSteal: (binding: string) => void;
  /** Clear all bindings = unassigned (an explicit empty array, with no fallback to the default). */
  onClearAll: () => void;
}

/**
 * Command row of the shortcut settings page: the left column command name is vertically centered across all bindings, the right column is that command's
 * binding list - one row each: per-key keycaps + pencil (click to record a replacement of that entry); the recording state is embedded at the
 * corresponding entry position. Adding/deleting bindings is not supported yet (replace only), and the action column is a "Clear all" trash can.
 */
export function ShortcutBindingRow({
  entry,
  commandLabel,
  bindings,
  isOverridden,
  saving = false,
  isRecording,
  recording,
  menuChannelUnavailable,
  onRecord,
  onSteal,
  onClearAll,
}: ShortcutBindingRowProps) {
  const { intl } = useSparkIntl();
  const conflictBinding = isRecording ? recording?.conflictBinding : null;

  // Embedded recording block: appears at the position of the replaced entry / appended entry (the preview kbd grabs focus)
  function renderRecorder() {
    return (
      <span className="flex min-w-0 max-w-full flex-col gap-1 break-words">
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <Keyboard className="size-4 text-foreground-subtle" />
          <kbd
            ref={(el) => {
              // Recording grabs focus as soon as it starts: pull focus out of editable elements (such as the search box above),
              // otherwise a Chinese IME would swallow Shift+letter as composition input, and the recorder could only receive
              // isComposing/229 noise events, which looks like "Shift combinations are not recognized".
              el?.focus();
            }}
            tabIndex={-1}
            className="max-w-full rounded-md bg-surface px-2 py-1 font-mono text-ui-sm outline-none"
          >
            {recording?.preview ?? intl.formatMessage({ id: "settings.shortcuts.recording" })}
          </kbd>
        </span>
        {recording?.error ? (
          <span
            className="text-ui-sm text-destructive"
            data-testid={`settings-shortcut-error-${entry.id}`}
          >
            {recording.error}
          </span>
        ) : (
          <span className="text-ui-xs text-foreground-subtlest">
            {intl.formatMessage({ id: "settings.shortcuts.recordingHint" })}
          </span>
        )}
        {conflictBinding ? (
          <Button
            disabled={saving}
            variant="outline"
            size="xs"
            className="w-fit"
            data-testid={`settings-shortcut-steal-${entry.id}`}
            onClick={() => onSteal(conflictBinding)}
          >
            {intl.formatMessage({ id: "settings.shortcuts.stealConfirm" })}
          </Button>
        ) : null}
      </span>
    );
  }

  /**
   * Single binding row: per-key keycaps (reusing the shared shortcut badge, h-4/min-w-4 centered, symbols and letters the same size) +
   * pencil (click a keycap or the pencil to replace that entry). Keycaps override only the text color (custom = brand color) and pass no bg:
   * bg-inherit would override the shared badge base color, and with a fully transparent ancestor chain,
   * the chip base color would disappear.
   */
  function renderBinding(binding: string, index: number) {
    return (
      <span key={binding} className="flex min-w-0 max-w-full items-center gap-1.5">
        <button
          type="button"
          disabled={saving || menuChannelUnavailable}
          className="min-w-0 rounded-lg px-0 py-1 text-left focus-visible:outline-2 focus-visible:outline-offset-4 disabled:cursor-not-allowed disabled:opacity-60"
          aria-label={intl.formatMessage(
            { id: "settings.shortcuts.rebindAria" },
            { command: commandLabel },
          )}
          data-testid={`settings-shortcut-bind-${entry.id}-${index}`}
          onClick={() => onRecord(index)}
        >
          <KbdGroup className="flex-wrap">
            {formatShortcutBindingLabelParts(binding).map((part, partIndex) => (
              <Kbd key={`${part}-${partIndex}`} className={isOverridden ? "text-brand" : undefined}>
                {part}
              </Kbd>
            ))}
          </KbdGroup>
        </button>
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={saving || menuChannelUnavailable}
          aria-label={intl.formatMessage(
            { id: "settings.shortcuts.rebindAria" },
            { command: commandLabel },
          )}
          data-testid={`settings-shortcut-edit-${entry.id}-${index}`}
          onClick={() => onRecord(index)}
        >
          <Pencil className="size-3.5" />
        </Button>
      </span>
    );
  }

  return (
    <div
      // Reason: a fixed four columns squeeze the keys and clip the actions on narrow screens; on narrow screens split into two rows, and keycaps and hints may wrap.
      className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 border-t border-border px-4 py-3 text-ui-base first:border-t-0 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_80px_40px] sm:gap-x-0"
      data-testid={`settings-shortcut-row-${entry.id}`}
    >
      <span className="order-1 flex min-w-0 items-center">
        <span className="break-words">{commandLabel}</span>
      </span>
      <span className="order-3 flex min-w-0 flex-col items-start gap-1.5 sm:order-2">
        {bindings.map((binding, index) =>
          isRecording && recording?.mode === "replace" && recording.bindingIndex === index
            ? renderRecorder()
            : renderBinding(binding, index),
        )}
        {/* An unassigned command records the first one: when bindings is empty the recording state fills the key cell */}
        {isRecording && recording?.mode === "replace" && recording?.bindingIndex === null
          ? renderRecorder()
          : null}
        {bindings.length === 0 && !isRecording ? (
          <button
            type="button"
            disabled={saving || menuChannelUnavailable}
            className="min-w-0 rounded-lg px-0 py-1 text-left focus-visible:outline-2 focus-visible:outline-offset-4 disabled:cursor-not-allowed disabled:opacity-60"
            aria-label={intl.formatMessage(
              { id: "settings.shortcuts.rebindAria" },
              { command: commandLabel },
            )}
            data-testid={`settings-shortcut-bind-${entry.id}-unassigned`}
            onClick={() => onRecord(null)}
          >
            <Kbd>{intl.formatMessage({ id: "settings.shortcuts.notSet" })}</Kbd>
          </button>
        ) : null}
      </span>
      {/* Scope is its own column: global = takes effect everywhere; composer = takes effect only inside the chat input */}
      <span
        className="order-2 text-ui-sm text-foreground-subtle sm:order-3"
        data-testid={`settings-shortcut-scope-${entry.id}`}
      >
        {entry.scope === "composer"
          ? intl.formatMessage({ id: "settings.shortcuts.scopeComposer" })
          : intl.formatMessage({ id: "settings.shortcuts.scopeGlobal" })}
      </span>
      <Button
        className="order-4 justify-self-end sm:justify-self-start"
        variant="ghost"
        size="icon-sm"
        aria-label={intl.formatMessage(
          { id: "settings.shortcuts.clearAria" },
          { command: commandLabel },
        )}
        // Web menu-channel commands are grayed out together with the record entry: their default key is consumed fixedly by the root-level fallback listener,
        // and clearing to unassigned would not really disable it either, so allowing it would produce a split state of "shown unassigned but still triggers"
        disabled={saving || menuChannelUnavailable || bindings.length === 0}
        onClick={onClearAll}
        data-testid={`settings-shortcut-clear-${entry.id}`}
      >
        <Trash2 className="size-3.5" />
      </Button>
    </div>
  );
}
