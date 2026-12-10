import { z } from "zod";
import { compatibilityManifestSchema } from "./source-server/compatibility.js";

export const SERVER_REMOTE_PROTOCOL_VERSION = 1;

const serverRemoteWorkspaceInfoShape = {
  path: z.string().trim().min(1),
  label: z.string().trim().min(1).optional(),
  workspaceIdentity: z.string().trim().min(1).optional(),
};

/** The client wire parse ignores optional fields added under the same protocolVersion. */
export const serverRemoteWorkspaceInfoSchema = z.object(serverRemoteWorkspaceInfoShape);

/** The Server uses a strict schema when building its own output, to avoid accidentally leaking fields. */
export const serverRemoteWorkspaceInfoOutputSchema = z
  .object(serverRemoteWorkspaceInfoShape)
  .strict();

const serverRemoteInfoBaseShape = {
  serverId: z.string().trim().min(1),
  name: z.string().trim().min(1).optional(),
  version: z.string(),
  protocolVersion: z.literal(SERVER_REMOTE_PROTOCOL_VERSION),
  authRequired: z.boolean(),
};

export const serverRemoteInfoSchema = z.object({
  ...serverRemoteInfoBaseShape,
  workspaces: z.array(serverRemoteWorkspaceInfoSchema),
  compatibility: compatibilityManifestSchema.strip().optional(),
  migration: z.object({ failedPathCount: z.number().int().nonnegative() }).optional(),
  identity: z
    .object({
      osUser: z.string().trim().min(1),
      hostname: z.string().trim().min(1),
    })
    .optional(),
  capabilities: z.object({
    desktopContinuous: z.literal(true),
    websocketRpc: z.literal(true),
    virtualProjects: z.literal(true).optional(),
    // An old Server lacks the newly added dynamic event, so the capability must be declared before subscribing, to avoid an exception hitting the peer's read loop.
    processResourceTelemetry: z.boolean().optional(),
    remoteConversationTelemetry: z.boolean().optional(),
  }),
});

export const serverRemoteInfoOutputSchema = z
  .object({
    ...serverRemoteInfoBaseShape,
    workspaces: z.array(serverRemoteWorkspaceInfoOutputSchema),
    compatibility: compatibilityManifestSchema.optional(),
    migration: z.object({ failedPathCount: z.number().int().nonnegative() }).strict().optional(),
    identity: z
      .object({
        osUser: z.string().trim().min(1),
        hostname: z.string().trim().min(1),
      })
      .strict()
      .optional(),
    capabilities: z
      .object({
        desktopContinuous: z.literal(true),
        websocketRpc: z.literal(true),
        virtualProjects: z.literal(true).optional(),
        // The input and the strict output keep the same capability contract, otherwise a new Server would reject itself on its own schema before listening.
        processResourceTelemetry: z.boolean().optional(),
        remoteConversationTelemetry: z.boolean().optional(),
      })
      .strict(),
  })
  .strict();

export const serverRemoteAnonymousInfoSchema = z.object({
  version: z.string(),
  protocolVersion: z.literal(SERVER_REMOTE_PROTOCOL_VERSION),
  authRequired: z.literal(true),
  compatibility: compatibilityManifestSchema.strip().optional(),
});

export type ServerRemoteWorkspaceInfo = z.infer<typeof serverRemoteWorkspaceInfoSchema>;

export type ServerRemoteInfo = z.infer<typeof serverRemoteInfoSchema>;

export type ServerRemoteAnonymousInfo = z.infer<typeof serverRemoteAnonymousInfoSchema>;

export const serverRemoteHostCapabilitySchema = z
  .object({
    capability: z.string().trim().min(1),
    expiresAt: z.number().int().positive(),
  })
  .strict();

export type ServerRemoteHostCapability = z.infer<typeof serverRemoteHostCapabilitySchema>;
