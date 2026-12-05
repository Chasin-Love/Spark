// App -> CLI plugin read-only queries for extension process P2. Spec:
// apps/spark-cli/docs/design/v2/plugin-compat.md "App reads extension settings" and "Composer Mention Items".
// The App (services) and the CLI (bootstrap) share the strict schemas here; index.ts exports them uniformly.
import { z } from "zod";

const nonEmptyString = z.string().trim().min(1);
const pluginOptionValueSchema = z.union([z.string(), z.number(), z.boolean()]);

/**
 * The shape of `ProtocolRequestError.data` when a query fails. The App branches only on `code` and does not read the error text;
 * the error carries no option values.
 */
export const sparkPluginQueryErrorDataSchema = z.object({ code: nonEmptyString }).strict();
export type SparkPluginQueryErrorData = z.infer<typeof sparkPluginQueryErrorDataSchema>;

// ── plugins/readUserOptions ──
// The effective values of this plugin's user layer (manifest default + user layer options, including sensitive values). Used only by the App's extension settings capability.
export const SPARK_PLUGIN_READ_USER_OPTIONS_ERROR_CODES = {
  /** The plugin is not in the discovery result of the user view (JSON-RPC -32602). */
  pluginNotFound: "plugin_not_found",
} as const;

export const sparkPluginsReadUserOptionsParamsSchema = z
  .object({ pluginId: nonEmptyString })
  .strict();
export type SparkPluginsReadUserOptionsParams = z.infer<
  typeof sparkPluginsReadUserOptionsParamsSchema
>;
export const sparkPluginsReadUserOptionsResultSchema = z
  .object({ values: z.record(z.string(), pluginOptionValueSchema) })
  .strict();
export type SparkPluginsReadUserOptionsResult = z.infer<
  typeof sparkPluginsReadUserOptionsResultSchema
>;

// ── plugins/mentionItems ──
// Candidates of the `tool` target in the composer `@` panel: the CLI calls the plugin tool over the session's existing MCP connection,
// and validates `structuredContent.items` by the strict schema below. No cancellation is designed, and the App uses only the result with the latest seq.
export const SPARK_PLUGIN_MENTION_LIMITS = {
  maxItems: 50,
  idMaxChars: 200,
  labelMaxChars: 120,
  descriptionMaxChars: 500,
  iconMaxChars: 100,
  insertTextMaxChars: 4000,
  queryMaxChars: 1000,
  toolNameMaxChars: 200,
} as const;

/**
 * Stable error codes. Reference kinds (plugin or tool not found or not callable) use JSON-RPC -32602;
 * execution kinds (authorization denied, tool error, result not matching the schema) use -32000. A session not in memory uses -32004 (sessionUnavailable).
 */
export const SPARK_PLUGIN_MENTION_ERROR_CODES = {
  pluginUnavailable: "plugin_mention_plugin_unavailable",
  toolNotFound: "plugin_mention_tool_not_found",
  toolNotAppVisible: "plugin_mention_tool_not_app_visible",
  /** The session's MCP App authorization chain rejected this call (a deny rule, user refusal, hook refusal). */
  toolDenied: "plugin_mention_tool_denied",
  toolFailed: "plugin_mention_tool_failed",
  resultInvalid: "plugin_mention_result_invalid",
} as const;
export type SparkPluginMentionErrorCode =
  (typeof SPARK_PLUGIN_MENTION_ERROR_CODES)[keyof typeof SPARK_PLUGIN_MENTION_ERROR_CODES];

export const sparkPluginMentionItemSchema = z
  .object({
    id: z.string().min(1).max(SPARK_PLUGIN_MENTION_LIMITS.idMaxChars),
    label: z.string().min(1).max(SPARK_PLUGIN_MENTION_LIMITS.labelMaxChars),
    description: z.string().max(SPARK_PLUGIN_MENTION_LIMITS.descriptionMaxChars).optional(),
    icon: z.string().min(1).max(SPARK_PLUGIN_MENTION_LIMITS.iconMaxChars).optional(),
    // After selection the mention block is inserted as is and sent to the model with the message (extension-host.md section 16.6).
    insertText: z.string().min(1).max(SPARK_PLUGIN_MENTION_LIMITS.insertTextMaxChars),
  })
  .strict();
export type SparkPluginMentionItem = z.infer<typeof sparkPluginMentionItemSchema>;
export const sparkPluginMentionItemsSchema = z
  .array(sparkPluginMentionItemSchema)
  .max(SPARK_PLUGIN_MENTION_LIMITS.maxItems);

export const sparkPluginsMentionItemsParamsSchema = z
  .object({
    sessionId: nonEmptyString,
    pluginId: nonEmptyString,
    /** The raw tool name on the plugin MCP server, not the `mcp__...` name visible to the model. */
    tool: nonEmptyString.max(SPARK_PLUGIN_MENTION_LIMITS.toolNameMaxChars),
    /** The input after `@`, which may be an empty string. */
    query: z.string().max(SPARK_PLUGIN_MENTION_LIMITS.queryMaxChars),
  })
  .strict();
export type SparkPluginsMentionItemsParams = z.infer<typeof sparkPluginsMentionItemsParamsSchema>;
export const sparkPluginsMentionItemsResultSchema = z
  .object({ items: sparkPluginMentionItemsSchema })
  .strict();
export type SparkPluginsMentionItemsResult = z.infer<typeof sparkPluginsMentionItemsResultSchema>;
