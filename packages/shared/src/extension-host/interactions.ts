import { z } from "zod";
import { appClientSessionModeSchema } from "@spark/session-control/contracts";
import { commandPayloadSchemas } from "#src/zcode-protocol-v4/command.js";
import { pendingInteractionSchema } from "#src/zcode-protocol-v4/snapshot.js";

// Plugins answer approvals, questions and switch permission modes (docs/plugins/extension-host.md section 17.12, P3e).
// Open only to sessions in plugin projects; only two kinds of interaction are projected, tool approval (permission) and AskUserQuestion (userInput),
// while the workspace Hook trust review and plugin install confirmation are not shown to plugins and cannot be answered by them.
// The only source of truth for interactions and permission mode is the CLI's session snapshot (pendingInteractions, config.mode).

const sessionIdSchema = z.string().min(1).max(200);
const requestIdSchema = z.string().min(1).max(200);

/** The interaction kinds a plugin can see and answer. */
export const EXTENSION_ANSWERABLE_INTERACTION_KINDS = ["permission", "userInput"] as const;
export type ExtensionAnswerableInteractionKind =
  (typeof EXTENSION_ANSWERABLE_INTERACTION_KINDS)[number];

export function isExtensionAnswerableInteraction(kind: string): boolean {
  return (EXTENSION_ANSWERABLE_INTERACTION_KINDS as readonly string[]).includes(kind);
}

/** The permission modes a plugin can switch to: the three levels of the host permission menu (edit is an old draft echo value, plan is a separate switch, and neither is opened). */
export const extensionPermissionModeSchema = appClientSessionModeSchema;
export type ExtensionPermissionMode = z.infer<typeof extensionPermissionModeSchema>;

/** Full access (yolo): the manifest must declare it and sessions.fullAccess must be granted. */
export const EXTENSION_FULL_ACCESS_MODE = "yolo" as const;

/**
 * The session's pending interactions and current permission mode. interactions is the v4 pendingInteraction as is (keeping only two kinds), and follows protocols.rows;
 * mode is the original value of the snapshot config.mode (it may be an old value such as edit that a plugin cannot switch to).
 */
export const sessionInteractionsEventSchema = z.strictObject({
  sessionId: sessionIdSchema,
  logEpoch: z.string(),
  revision: z.number(),
  mode: z.string(),
  interactions: z.array(pendingInteractionSchema),
});
export type SessionInteractionsEvent = z.infer<typeof sessionInteractionsEventSchema>;

/** answer is the same definition as the answer of v4 resolveInteraction, and is passed to the CLI as is. */
export const sessionResolveInteractionInputSchema = z.strictObject({
  sessionId: sessionIdSchema,
  interactionId: z.string().min(1).max(200),
  answer: commandPayloadSchemas.resolveInteraction.shape.answer,
  requestId: requestIdSchema,
});
export type SessionResolveInteractionInput = z.infer<typeof sessionResolveInteractionInputSchema>;

/**
 * accepted: the command has been handed to the CLI. The host or another client may have answered the same interaction first (the CLI idempotently accepts a late answer),
 * so accepted does not mean "this answer took effect"; the session state when the interaction disappears from the subscription is authoritative.
 * stale: before the command was sent the interaction was no longer in the current snapshot (already answered, revoked or the session ended), and no command was sent.
 */
export const sessionResolveInteractionResultSchema = z.strictObject({
  status: z.enum(["accepted", "stale"]),
});
export type SessionResolveInteractionResult = z.infer<typeof sessionResolveInteractionResultSchema>;

export const sessionSetPermissionModeInputSchema = z.strictObject({
  sessionId: sessionIdSchema,
  mode: extensionPermissionModeSchema,
  requestId: requestIdSchema,
});
export type SessionSetPermissionModeInput = z.infer<typeof sessionSetPermissionModeInputSchema>;

/** unchanged: the current mode is already the target value, and no command was sent. The new mode arrives via onDidChangeInteractions. */
export const sessionSetPermissionModeResultSchema = z.strictObject({
  status: z.enum(["accepted", "unchanged"]),
});
export type SessionSetPermissionModeResult = z.infer<typeof sessionSetPermissionModeResultSchema>;
