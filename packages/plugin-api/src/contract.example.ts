// How plugin authors write it (docs/plugins/extension-host.md §17.9): import the four entries by package name and get the host's exact types at compile time.
// This file type-checks with the type package; if any of the four entries re-exports wrongly, compilation fails.
import type {
  ExtensionContext,
  ExtensionModule,
  ExtensionCapabilityOutput,
} from "@spark-dev/plugin-api";
import type { ManifestSlots } from "@spark-dev/plugin-api/manifest";
import type { ConversationRow } from "@spark-dev/plugin-api/protocol-v4";
import type { SessionActionInput, SessionRowsEvent } from "@spark-dev/plugin-api/sessions";

// Manifest top-level slots: one entry of the input-box state slot; clicking runs the command.
export const exampleSlots = {
  "composer.status": [{ id: "rate", target: { command: "showRate" } }],
} satisfies ManifestSlots;

// Write-action inputs match ctx: requestId is optional; the extension process fills one in.
export const exampleSend: SessionActionInput<"sendToSession"> = {
  sessionId: "sess_example",
  prompt: "Summarize the open sessions.",
};

/** The full row in row events is exactly v4's ConversationRow. */
export function rowsOf(event: SessionRowsEvent): readonly ConversationRow[] {
  if (event.kind === "reset") return event.rows;
  if (event.kind === "rows") return event.upserted;
  return [];
}

export const exampleExtension: ExtensionModule = {
  activate(ctx: ExtensionContext) {
    ctx.commands.register("showRate", () => undefined);
    ctx.models.onDidGenerate((metrics: ExtensionCapabilityOutput<"models.onDidGenerate">) => {
      ctx.slots.update("rate", { text: `${Math.round(metrics.outputTokensPerSecond)} tok/s` });
    });
  },
};
