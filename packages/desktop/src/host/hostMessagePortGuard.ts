import { hostIncomingMessageSchema } from "@spark/shared";

export interface CloseableTransferredPort {
  close(): void;
}

export interface HostIncomingMessageEventLike {
  data: unknown;
  ports: readonly CloseableTransferredPort[];
}

function closeTransferredPort(port: CloseableTransferredPort | undefined): void {
  try {
    port?.close();
  } catch {
    // rejection cleanup is best effort; a close exception must not mask the original schema/initialization error.
  }
}

/** When the schema is invalid, no ChannelServer will take over the transferred port, so it must be closed in place. */
export function parseHostIncomingMessageEvent(
  event: HostIncomingMessageEventLike,
): ReturnType<typeof hostIncomingMessageSchema.safeParse> {
  // Under a clean pnpm install, zod lives in @spark/shared's private node_modules; if the exported function
  // relies on inferred return types, the .d.ts would reference the non-portable private ZodSafeParseResult path.
  const result = hostIncomingMessageSchema.safeParse(event.data);
  if (!result.success) {
    for (const port of event.ports) closeTransferredPort(port);
  }
  return result;
}

/** Reject and close AttachServicePort when it arrives before activeServices is ready, avoiding a permanently pending remote RPC. */
export function rejectUnavailableAttachedServicePort(
  port: CloseableTransferredPort,
  servicesReady: boolean,
): boolean {
  if (servicesReady) return false;
  closeTransferredPort(port);
  return true;
}
