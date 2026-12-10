// Generic status dot: tone maps to color, spinning uses a rotating loader. Reused for status indicators in many places of the settings page
// (the connection state of McpServerList, the permission / Helper running state of Computer Use), unifying the dot style and colors, to avoid rewriting it everywhere.
import { CircleIcon, LoaderCircle } from "lucide-react";

export type StatusDotTone = "green" | "amber" | "red" | "muted" | "subtle";

const TONE_CLASS: Record<StatusDotTone, string> = {
  green: "text-green-500",
  amber: "text-yellow-500",
  red: "text-red-500",
  muted: "text-muted-foreground",
  subtle: "text-foreground-subtle",
};

export function StatusDot({ tone, spinning }: { tone: StatusDotTone; spinning?: boolean }) {
  const color = TONE_CLASS[tone];
  if (spinning) {
    return <LoaderCircle className={`size-3 animate-spin ${color}`} />;
  }
  return <CircleIcon className={`size-2 fill-current ${color}`} />;
}
