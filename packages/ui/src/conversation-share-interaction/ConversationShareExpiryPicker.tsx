import { conversationShareTtlChoices, type ConversationShareTtlOptions } from "@spark/shared";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { useSparkIntl, type IntlInstance } from "@/i18n/IntlProvider.js";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Expiry is shown in whole days first, otherwise in hours; the server default may not be among the presets, and it must still be readable. */
export function formatConversationShareTtl(
  intl: Pick<IntlInstance, "formatMessage">,
  ttlMs: number,
) {
  if (ttlMs % DAY_MS === 0) {
    const count = ttlMs / DAY_MS;
    return intl.formatMessage(
      { id: count === 1 ? "conversationShare.ttl.day" : "conversationShare.ttl.days" },
      { count },
    );
  }
  const count = Math.max(1, Math.round(ttlMs / HOUR_MS));
  return intl.formatMessage(
    { id: count === 1 ? "conversationShare.ttl.hour" : "conversationShare.ttl.hours" },
    { count },
  );
}

/**
 * The expiry actually submitted on publish: the draft value is sent only if it is still within the current server options, otherwise the server default is used.
 * A draft may carry a value from before an account switch or a server config change; the picker display and the publish both go by this, so display and submission do not disagree.
 */
export function resolveConversationSharePublishTtlMs(
  ttlMs: number | null,
  options: ConversationShareTtlOptions | undefined,
): number | undefined {
  if (ttlMs === null || !options) return undefined;
  return conversationShareTtlChoices(options).includes(ttlMs) ? ttlMs : undefined;
}

export function ConversationShareExpiryPicker({
  options,
  ttlMs,
  onChange,
  disabled = false,
}: {
  options: ConversationShareTtlOptions;
  /** null means carry the server default. */
  ttlMs: number | null;
  onChange: (ttlMs: number) => void;
  disabled?: boolean;
}) {
  const { intl } = useSparkIntl();
  const choices = conversationShareTtlChoices(options);
  const selected = resolveConversationSharePublishTtlMs(ttlMs, options) ?? options.defaultMs;
  const label = intl.formatMessage({ id: "conversationShare.ttlLabel" });
  return (
    <div className="grid gap-1" data-testid="conversation-share-expiry-picker">
      <span className="text-ui-base text-foreground-subtle">{label}</span>
      <Select
        value={String(selected)}
        onValueChange={(value) => onChange(Number(value))}
        disabled={disabled}
      >
        <SelectTrigger size="lg" className="w-full" aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent data-conversation-share-keep-open="expiry">
          {choices.map((value) => (
            <SelectItem key={value} value={String(value)} data-conversation-share-ttl={value}>
              {formatConversationShareTtl(intl, value)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
