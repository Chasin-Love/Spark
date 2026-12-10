import { z } from "zod";
import {
  SPARK_PLUGIN_MENTION_LIMITS,
  sparkPluginMentionItemsSchema,
} from "#src/zcode-protocol/plugin-host-queries/contract.js";
import { resolvedScopeSchema } from "#src/extension-host/slots.js";

// The candidate query for composer.mention (docs/plugins/extension-host.md section 16.6): Renderer -> Window Host.
// A command entry gets its candidates from an extension command, and a tool entry has the CLI call the plugin tool in the session (plugins/mentionItems).
// No cancellation is designed: the Renderer attaches an increasing seq to each query, the result brings it back unchanged, and only the latest one is used.

/** The arguments received by the composer.mention command (CommandCall.args). */
export interface MentionCommandArgs {
  query: string;
}

export const provideMentionItemsInputSchema = z.strictObject({
  /** The global entry id `<pluginId>/<itemId>`: it must be an available composer.mention entry in the static table. */
  entry: z.string().min(1),
  /** The input after `@`, which may be an empty string. */
  query: z.string().max(SPARK_PLUGIN_MENTION_LIMITS.queryMaxChars),
  /** The current session (a draft uses the warm-up session); the workspace when there is no session. A tool entry requires a session. */
  scope: resolvedScopeSchema,
  seq: z.number().int().nonnegative(),
});
export type ProvideMentionItemsInput = z.infer<typeof provideMentionItemsInputSchema>;

/**
 * Error codes produced by the Window Host. A tool entry also has stable CLI codes (`plugin_mention_*`, see
 * SPARK_PLUGIN_MENTION_ERROR_CODES), brought back unchanged. The Renderer branches only on the code and does not read the error text.
 */
export const MENTION_ITEMS_ERROR_CODES = {
  /** The entry is not in the static table, or is not a composer.mention entry (the manifest just changed). */
  notDeclared: "not-declared",
  /** The extension process is not connected (restarting or stopped). */
  hostUnavailable: "host-unavailable",
  /** The extension command threw an error. The cause is in the extension log. */
  commandFailed: "command-failed",
  /** The command return value does not fit the slot's schema. */
  invalidResult: "invalid-result",
  /** A tool entry requires a session scope. */
  noSession: "no-session",
  /** The session is not in CLI memory, or there is no running CLI. */
  sessionUnavailable: "session-unavailable",
  /** Other internal errors; the cause goes to the log. */
  internal: "internal",
} as const;

const seqSchema = z.number().int().nonnegative();

/**
 * The query result. Errors are not thrown to the Renderer: @spark/rpc carries only the error text across processes, and the Renderer must branch on the code.
 * - ok: the candidates (at most 50 items, validated against the schema).
 * - unsupported: the old CLI has no plugins/mentionItems, and this group is not shown.
 * - error: one line of small text is shown inside the group, without affecting other groups.
 */
export const mentionItemsResultSchema = z.discriminatedUnion("status", [
  z.strictObject({ seq: seqSchema, status: z.literal("ok"), items: sparkPluginMentionItemsSchema }),
  z.strictObject({ seq: seqSchema, status: z.literal("unsupported") }),
  z.strictObject({ seq: seqSchema, status: z.literal("error"), code: z.string().min(1) }),
]);
export type MentionItemsResult = z.infer<typeof mentionItemsResultSchema>;
