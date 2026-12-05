import type { ExtensionAuditEntry } from "@spark/shared/extension-host";

// Audit rows of write actions (docs/plugins/extension-host.md section 17.8, implemented in P3c-1): take only identity, target and length from the input and result,
// and do not write prompts, titles, body text, paths, raw error text, or the reason in the result that may be free text.

interface SessionRefLike {
  sourceServerId?: unknown;
  sessionId?: unknown;
  project?: { projectId?: unknown } | undefined;
}

const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};

/** When the result is rejected / unknown the audit records error (`result.<status>`); exactly one of status, creation, admission. */
function resultCode(result: unknown): string | undefined {
  const value = record(result);
  const state = text(value.status) ?? text(value.creation) ?? text(value.admission);
  return state === "rejected" || state === "unknown" ? `result.${state}` : undefined;
}

/**
 * For the normal results stale / unchanged of answering and switching (section 17.12): outcome is still ok, and errorCode is also recorded to distinguish 'no command was sent'.
 * Only for these two capabilities: the unchanged and similar statuses of other write actions keep the original convention.
 */
const NOOP_RESULT_CAPABILITIES = new Set([
  "sessions.resolveInteraction",
  "sessions.setPermissionMode",
]);
function noopCode(capability: string, result: unknown): string | undefined {
  if (!NOOP_RESULT_CAPABILITIES.has(capability)) return undefined;
  const state = text(record(result).status);
  return state === "stale" || state === "unchanged" ? `result.${state}` : undefined;
}

export function buildSessionWriteAudit(options: {
  pluginId: string;
  gen: number;
  capability: string;
  sourceServerId: string;
  input: unknown;
  result?: unknown;
  errorCode?: string;
  /** Supplementary fields for answering and switching (section 17.12): the interaction kind, the selected kind, the mode. No content. */
  details?: { interactionKind?: "permission" | "userInput"; choice?: string; mode?: string };
  durationMs: number;
}): Omit<ExtensionAuditEntry, "v" | "ts"> {
  const input = record(options.input);
  const result = record(options.result);
  const session = (record(input.session) as SessionRefLike) ?? {};
  const resultSession = record(result.session) as SessionRefLike;
  const operation = record(result.operation);
  const sessionId =
    text(input.sessionId) ?? text(session.sessionId) ?? text(resultSession.sessionId);
  const projectId =
    text(record(input.project).projectId) ??
    text(record(session.project).projectId) ??
    text(record(resultSession.project).projectId);
  const prompt = typeof input.prompt === "string" ? input.prompt : undefined;
  const errorCode = options.errorCode ?? resultCode(options.result);
  const noop = errorCode ? undefined : noopCode(options.capability, options.result);
  // The permission mode of createSession is also recorded (section 17.12); the mode for answering and switching comes from details.
  const mode = options.details?.mode ?? text(input.mode);
  return {
    gen: options.gen,
    pluginId: options.pluginId,
    capability: options.capability,
    grant: "sessions.write",
    ...(text(input.requestId) ? { requestId: text(input.requestId) } : {}),
    ...(text(operation.commandId) ? { commandId: text(operation.commandId) } : {}),
    target: {
      sourceServerId: text(session.sourceServerId) ?? options.sourceServerId,
      ...(sessionId ? { sessionId } : {}),
      ...(projectId ? { projectId } : {}),
    },
    outcome: errorCode ? "error" : "ok",
    ...(errorCode ? { errorCode } : noop ? { errorCode: noop } : {}),
    ...(prompt !== undefined ? { promptChars: prompt.length } : {}),
    ...(options.details?.interactionKind
      ? { interactionKind: options.details.interactionKind }
      : {}),
    ...(options.details?.choice ? { choice: options.details.choice } : {}),
    ...(mode ? { mode } : {}),
    durationMs: Math.max(0, Math.round(options.durationMs)),
  };
}
