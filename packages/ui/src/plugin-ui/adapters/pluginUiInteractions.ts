import { getPluginUiSessionActions } from "@/plugin-ui/adapters/pluginUiSessionActions.js";
import type { PluginUiHostControllerDeps } from "@/plugin-ui/app/pluginUiHostController.js";
import type { PluginUiScopeRef } from "@spark/shared/mcp-apps";
import { buildPluginSandboxScopeId, concatMcpAppsTextContent } from "@spark/shared/mcp-apps";
import { requestPluginUiFollowUpConfirmation } from "../app/pluginUiFollowUpDialogStore.js";
import {
  PLUGIN_UI_FOLLOW_UP_STRUCTURED_MAX_BYTES,
  buildPluginUiFollowUpPrompt,
} from "../domain/pluginUiFollowUp.js";
import { readPluginUiImageBlocks } from "../domain/pluginUiImageBlocks.js";
import { dispatchPluginUiModelContextAdd } from "./pluginUiModelContextEvents.js";

import { type PluginUiSessionScope } from "@/plugin-ui/contract.js";

export interface PluginUiInteractionScope extends PluginUiSessionScope {
  sessionId: string;
  pluginId: string;
  /** A tool card or panel; decides the surfaceKey of widgetState and the source marker / context id. */
  scope: PluginUiScopeRef;
}

const JSON_RPC_UNAVAILABLE = -32601;
const JSON_RPC_CANCELLED = -32000;

function rpcError(code: number, message: string): Error & { code: number } {
  return Object.assign(new Error(message), { code });
}

/** H11-b / S3: an image block failing validation → -32602 unsupported_content, with the reason included so the page can debug. */
function readImagesOrThrow(content: readonly Record<string, unknown>[] | undefined) {
  const images = readPluginUiImageBlocks(content);
  if (images.ok) return images.images;
  const detail =
    images.reason === "too_large"
      ? `image exceeds 4 MiB (${images.bytes} bytes)`
      : images.reason === "unsupported_mime"
        ? `unsupported image mimeType ${images.mimeType ?? "(missing)"}; use png / jpeg / webp`
        : "image block must carry base64 data and mimeType";
  throw rpcError(-32602, `unsupported_content: ${detail}`);
}

/** The scope id in the source / context marker: a tool card keeps the bare toolCallId (compatibility), and a panel uses `surface:<id>`. */
function scopeMarker(scope: PluginUiScopeRef): string {
  return scope.kind === "toolCall" ? scope.toolCallId : buildPluginSandboxScopeId(scope);
}

/**
 * Host callbacks of the second and third batches:
 * - sendFollowUpMessage: with a user gesture it is sent directly as the user; without one an editable confirmation box pops up, and cancel replies -32000.
 *   : structuredContent is appended after the text as a ```json block; the source goes only into metadata `source`.
 * - updateModelContext: delivered to the plugin context block of the current session's composer; if no composer takes it, it replies -32601.
 * widgetState is written solely by the window page manager.
 */
export function createPluginUiInteractions(
  input: PluginUiInteractionScope,
): Pick<PluginUiHostControllerDeps, "onSendFollowUpMessage" | "onUpdateModelContext"> {
  const marker = scopeMarker(input.scope);
  const source = { kind: "pluginUi" as const, pluginId: input.pluginId, toolCallId: marker };
  return {
    async onSendFollowUpMessage(payload, context) {
      const actions = getPluginUiSessionActions(input);
      if (!actions)
        throw rpcError(JSON_RPC_UNAVAILABLE, "Follow-up messages are not available here");
      // H11-a: structuredContent is appended into the prompt (a ```json block), and what the user sees and can edit in the confirmation box is the final content sent.
      const built = buildPluginUiFollowUpPrompt(payload.prompt, payload.structuredContent);
      if (!built.ok) {
        throw rpcError(
          -32602,
          built.reason === "empty_prompt"
            ? "prompt must not be empty"
            : `structuredContent exceeds ${PLUGIN_UI_FOLLOW_UP_STRUCTURED_MAX_BYTES} bytes (${built.bytes})`,
        );
      }
      let prompt = built.prompt;
      const images = readImagesOrThrow(payload.content);
      const gesture = await context.consumeUserGesture();
      if (!gesture) {
        const confirmed = await requestPluginUiFollowUpConfirmation({
          pluginId: input.pluginId,
          prompt,
        });
        if (confirmed === null || !confirmed.trim()) {
          throw rpcError(JSON_RPC_CANCELLED, "User cancelled the follow-up message");
        }
        prompt = confirmed.trim();
      }
      // Fix: while the confirmation dialog is waiting, the session may have been switched or closed, so the captured old command entry must not be used.
      if (getPluginUiSessionActions(input) !== actions)
        throw rpcError(JSON_RPC_UNAVAILABLE, "Session binding is no longer available");
      context.assertCurrent();
      await actions.sendFollowUp({ prompt, source, ...(images.length > 0 ? { images } : {}) });
    },
    async onUpdateModelContext(payload) {
      const text = concatMcpAppsTextContent(payload.content);
      const images = readImagesOrThrow(payload.content);
      const delivered = dispatchPluginUiModelContextAdd(input, {
        id: `plugin-ui-context:${input.pluginId}:${marker}`,
        sessionId: input.sessionId,
        pluginId: input.pluginId,
        toolCallId: marker,
        text,
        ...(payload.structuredContent !== undefined
          ? { structuredContent: payload.structuredContent }
          : {}),
        ...(images.length > 0 ? { images } : {}),
      });
      if (!delivered)
        throw rpcError(JSON_RPC_UNAVAILABLE, "No composer is listening for model context");
    },
  };
}
