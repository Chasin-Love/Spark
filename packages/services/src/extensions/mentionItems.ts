import {
  EXTENSION_SLOTS,
  MENTION_ITEMS_ERROR_CODES,
  type ExtensionStaticTable,
  type IExtensionHostChannel,
  type MentionCommandArgs,
  type MentionItemsResult,
  type ProvideMentionItemsInput,
  type StaticSlotItem,
} from "@spark/shared/extension-host";
import { forgeProtocolErrorCodes } from "@spark/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import {
  SPARK_AGENT_RUNTIME_UNAVAILABLE_CODE,
  type ISparkAgentService,
} from "#src/spark-agent/sparkAgent.js";

// The candidate routing of composer.mention (docs/plugins/extension-host.md section 16.6):
// - command entry -> the extension process's command (argument { query }), and the return value is validated against the slot's commandResult;
// - tool entry -> CLI plugins/mentionItems (the session's MCP App authorization chain; the first call may pop up an approval in the session).
// No cancellation is designed, seq is returned as is, and the Renderer adopts only the latest one. Errors are folded into a stable code in the result, not thrown to the Renderer.
// The log does not record the query or the candidate content: the query is user input, and the candidate content comes from the plugin.

export interface MentionItemsRouterDeps {
  /** The latest copy of the static table (the owner is this service). */
  staticTable(): ExtensionStaticTable;
  /** The extension process connection of the current generation; null when there is none. */
  connection(): { gen: number; host: IExtensionHostChannel } | null;
  agent: Pick<ISparkAgentService, "getPluginMentionItems">;
  logger: Pick<ServiceLogger, "debug" | "warn">;
}

const MENTION_SLOT = "composer.mention";
const commandResultSchema = EXTENSION_SLOTS[MENTION_SLOT].commandResult;
/** The invalid-result log lists at most this many schema paths (paths only, no values). */
const MAX_REPORTED_ISSUE_PATHS = 5;

function findMentionItem(table: ExtensionStaticTable, entry: string): StaticSlotItem | undefined {
  for (const plugin of table.plugins) {
    const item = plugin.slotItems.find((candidate) => candidate.id === entry);
    if (item) return item.slot === MENTION_SLOT ? item : undefined;
  }
  return undefined;
}

/** The stable code of a CLI error: `data.code` (plugin_mention_*) takes priority; when the session or CLI is absent it is folded into session-unavailable. */
function toolErrorCode(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const data = (error as { data?: unknown }).data;
    if (typeof data === "object" && data !== null) {
      const code = (data as { code?: unknown }).code;
      if (typeof code === "string" && code.length > 0) return code;
    }
    const code = (error as { code?: unknown }).code;
    if (
      code === forgeProtocolErrorCodes.sessionUnavailable ||
      code === SPARK_AGENT_RUNTIME_UNAVAILABLE_CODE
    ) {
      return MENTION_ITEMS_ERROR_CODES.sessionUnavailable;
    }
  }
  return MENTION_ITEMS_ERROR_CODES.internal;
}

export function createMentionItemsRouter(
  deps: MentionItemsRouterDeps,
): (input: ProvideMentionItemsInput) => Promise<MentionItemsResult> {
  const fail = (seq: number, code: string): MentionItemsResult => ({ seq, status: "error", code });

  const runCommand = async (
    input: ProvideMentionItemsInput,
    item: StaticSlotItem,
  ): Promise<MentionItemsResult> => {
    const target = deps.connection();
    if (!target) return fail(input.seq, MENTION_ITEMS_ERROR_CODES.hostUnavailable);
    let value: unknown;
    try {
      value = await target.host.executeCommand({
        commandId: item.target.id,
        scope: input.scope,
        args: { query: input.query } satisfies MentionCommandArgs,
      });
    } catch {
      // The reason has already been written into the extension log by the extension process per plugin (command ... failed).
      return fail(input.seq, MENTION_ITEMS_ERROR_CODES.commandFailed);
    }
    const parsed = commandResultSchema.safeParse(value);
    if (!parsed.success) {
      deps.logger.warn(
        undefined,
        `mention command result invalid entry=${item.id} paths=${parsed.error.issues
          .slice(0, MAX_REPORTED_ISSUE_PATHS)
          .map((issue) => issue.path.join(".") || "<root>")
          .join(",")}`,
      );
      return fail(input.seq, MENTION_ITEMS_ERROR_CODES.invalidResult);
    }
    return { seq: input.seq, status: "ok", items: parsed.data };
  };

  const callTool = async (
    input: ProvideMentionItemsInput,
    item: StaticSlotItem,
  ): Promise<MentionItemsResult> => {
    // The tool is called on the session's MCP connection: a draft uses a warmed-up session, and with no session no lookup is done.
    if (input.scope.kind !== "session") {
      return fail(input.seq, MENTION_ITEMS_ERROR_CODES.noSession);
    }
    const query = deps.agent.getPluginMentionItems;
    if (!query) return { seq: input.seq, status: "unsupported" };
    try {
      const result = await query({
        workspacePath: input.scope.workspace.workspacePath,
        ...(input.scope.workspace.workspaceIdentity
          ? { workspaceIdentity: input.scope.workspace.workspaceIdentity }
          : {}),
        sessionId: input.scope.sessionId,
        pluginId: item.pluginId,
        tool: item.target.id,
        query: input.query,
      });
      return result.supported
        ? { seq: input.seq, status: "ok", items: result.items }
        : { seq: input.seq, status: "unsupported" };
    } catch (error) {
      return fail(input.seq, toolErrorCode(error));
    }
  };

  return async (input) => {
    const startedAt = Date.now();
    const item = findMentionItem(deps.staticTable(), input.entry);
    const result = !item
      ? fail(input.seq, MENTION_ITEMS_ERROR_CODES.notDeclared)
      : item.target.kind === "command"
        ? await runCommand(input, item)
        : item.target.kind === "tool"
          ? await callTool(input, item)
          : fail(input.seq, MENTION_ITEMS_ERROR_CODES.notDeclared);
    const summary = `entry=${input.entry} target=${item?.target.kind ?? "none"} seq=${input.seq} ${
      result.status === "ok"
        ? `items=${result.items.length}`
        : result.status === "error"
          ? `code=${result.code}`
          : "unsupported"
    } ms=${Date.now() - startedAt}`;
    // Per-keystroke frequency logs only at debug; errors are additionally logged at warn (only the entry and error code), so production can see a plugin is broken.
    if (result.status === "error") deps.logger.warn(undefined, `mention items error ${summary}`);
    else deps.logger.debug(undefined, `mention items ${summary}`);
    return result;
  };
}
