import { z } from "zod";
import {
  extensionLogEntrySchema,
  extensionLogsSnapshotSchema,
  getExtensionLogsInputSchema,
} from "#src/extension-host/logs.js";

// L0 control plane (docs/plugins/extension-host.md sections 3.2 and 12.1): Main <-> extension process, Main <-> Window Host
// use ordinary parentPort messages and handle only the lifecycle. Business data goes over L1 (channels.ts) and does not pass through Main.

const genSchema = z.number().int().positive();

/** The only owner of the extension process state is Main's supervisor. */
export const EXTENSION_HOST_STATES = ["starting", "running", "restarting", "stopped"] as const;
export const extensionHostStatusSchema = z.strictObject({
  state: z.enum(EXTENSION_HOST_STATES),
  /** The current (or about to be started) generation. */
  gen: z.number().int().nonnegative(),
  /** The reason for stopped / restarting (crash, hang, etc.), used only for display and logs. */
  reason: z.string().optional(),
});
export type ExtensionHostStatus = z.infer<typeof extensionHostStatusSchema>;

// Main -> extension process
export const mainToExtensionHostMessageSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("extension-host/init"), gen: genSchema }),
  // Carries a MessagePortMain: the L1 port directly connected to the Window Host.
  z.strictObject({ type: z.literal("extension-host/attach-window"), gen: genSchema }),
  z.strictObject({ type: z.literal("extension-host/probe"), seq: z.number().int() }),
  z.strictObject({ type: z.literal("extension-host/dispose") }),
]);
export type MainToExtensionHostMessage = z.infer<typeof mainToExtensionHostMessageSchema>;

// Extension process -> Main
export const extensionHostToMainMessageSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("extension-host/ready"), gen: genSchema }),
  z.strictObject({ type: z.literal("extension-host/probe-ack"), seq: z.number().int() }),
  z.strictObject({
    type: z.literal("extension-host/log"),
    level: z.enum(["info", "warn", "error"]),
    message: z.string(),
    pluginId: z.string().optional(),
  }),
  // Planned restart: the manifest of an activated extension changed, and Node cannot unload loaded modules. Not counted against the crash budget.
  z.strictObject({ type: z.literal("extension-host/request-restart"), reason: z.string() }),
]);
export type ExtensionHostToMainMessage = z.infer<typeof extensionHostToMainMessageSchema>;

// —— Main → Window Host ——
export const mainToExtensionWindowMessageSchema = z.discriminatedUnion("type", [
  // Carries a MessagePortMain: the L1 port directly connected to the extension process.
  z.strictObject({ type: z.literal("extension-host/pair"), gen: genSchema }),
  z.strictObject({ type: z.literal("extension-host/status"), status: extensionHostStatusSchema }),
  // Log console (section 16.8): entries appended in the same event loop turn form one batch; the getLogs reply is paired by requestId.
  z.strictObject({
    type: z.literal("extension-host/logs"),
    entries: z.array(extensionLogEntrySchema).min(1),
  }),
  z.strictObject({
    type: z.literal("extension-host/logs-snapshot"),
    requestId: z.string().min(1),
    ...extensionLogsSnapshotSchema.shape,
  }),
]);
export type MainToExtensionWindowMessage = z.infer<typeof mainToExtensionWindowMessageSchema>;

// —— Window Host → Main ——
export const extensionWindowToMainMessageSchema = z.discriminatedUnion("type", [
  // The Window Host's service is ready and the connection can be brokered.
  z.strictObject({ type: z.literal("extension-host/window-ready") }),
  // Reload: Main resets the crash budget and restarts. It does not go through the extension process, so it works even when that is hung or stopped.
  z.strictObject({ type: z.literal("extension-host/reload") }),
  // Log snapshot request (section 16.8): Main replies with logs-snapshot as soon as it receives it, and the Window Host keeps no copy.
  z.strictObject({
    type: z.literal("extension-host/logs-request"),
    requestId: z.string().min(1),
    ...getExtensionLogsInputSchema.shape,
  }),
]);
export type ExtensionWindowToMainMessage = z.infer<typeof extensionWindowToMainMessageSchema>;
