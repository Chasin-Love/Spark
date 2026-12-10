// Shared helpers on the host (services layer) side for v4 command envelope construction and ACK close-out (send / interaction receipt convergence).
//
// Parallel to the renderer's packages/ui/src/v4/commandFactory.ts: the renderer persists the clientId in browser
// localStorage; the host process uses an in-process stable clientId (host restart = new submitter,
// and the idempotency table is keyed by commandId so it is unaffected). They are not merged into one implementation because the ui package cannot be depended on in reverse by services.
import { randomBytes, randomUUID } from "node:crypto";
import {
  COMMANDS_REQUIRING_BASE_REVISION,
  ROW_TARGETING_COMMANDS,
  type CommandAck,
  type CommandEnvelope,
  type CommandPayloadMap,
  type CommandType,
} from "@spark/shared/forge-protocol-v4";

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));

/** uuid v7 (RFC 9562): 48-bit Unix ms timestamp + 74-bit random; isomorphic to the renderer factory. */
export function uuidv7(now: number = Date.now()): string {
  const bytes = randomBytes(16);
  const ts = BigInt(now);
  bytes[0] = Number((ts >> 40n) & 0xffn);
  bytes[1] = Number((ts >> 32n) & 0xffn);
  bytes[2] = Number((ts >> 24n) & 0xffn);
  bytes[3] = Number((ts >> 16n) & 0xffn);
  bytes[4] = Number((ts >> 8n) & 0xffn);
  bytes[5] = Number(ts & 0xffn);
  bytes[6] = 0x70 | (bytes[6]! & 0x0f);
  bytes[8] = 0x80 | (bytes[8]! & 0x3f);
  let hex = "";
  for (const byte of bytes) hex += HEX[byte];
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The host services process's stable clientId; pendingCommands display and the idempotency table use it to tell submitters apart. */
const hostV4ClientId = `host-services-${uuidv7()}`;

export function getHostV4ClientId(): string {
  return hostV4ClientId;
}

export interface CreateHostCommandEnvelopeInput<T extends CommandType> {
  type: T;
  payload: CommandPayloadMap[T];
  /** null when createSession. */
  sessionId: string | null;
  /**
   * Idempotency key. The phone's replayable send_prompt uses inputId (= traceId) as commandId:
   * the CLI-side sendText starts the turn with commandId as inputId, so the terminal event's inputId can be
   * reconciled with the host command queue's traceId to close out (inputId -> commandId alignment).
   * Defaults to generating a uuid v7 (one-shot commands such as stop/resolveInteraction).
   */
  commandId?: string;
  /** The phone's replayable keeps the original submitter's clientId; defaults to the host process's stable id. */
  clientId?: string;
  baseRevision?: number;
  baseLogEpoch?: string;
}

/** Build the host-side command envelope; a CAS command missing baseRevision throws on the spot. */
export function createHostCommandEnvelope<T extends CommandType>(
  input: CreateHostCommandEnvelopeInput<T>,
): CommandEnvelope {
  if (COMMANDS_REQUIRING_BASE_REVISION.has(input.type) && input.baseRevision === undefined) {
    throw new Error(
      `command ${input.type} is a CAS command and must carry baseRevision (10-protocol-spec §6.4)`,
    );
  }
  if (ROW_TARGETING_COMMANDS.has(input.type) && !input.baseLogEpoch) {
    throw new Error(`command ${input.type} is a row target command and must carry baseLogEpoch`);
  }
  // The session ID is restored as a UUID v4; it is allocated when the envelope is first built, so a retry does not regenerate it and reserve another task.
  const payload =
    input.type === "createSession"
      ? {
          ...input.payload,
          sessionId:
            (input.payload as CommandPayloadMap["createSession"]).sessionId ??
            `sess_${randomUUID()}`,
        }
      : input.payload;
  return {
    commandId: input.commandId ?? uuidv7(),
    clientId: input.clientId ?? hostV4ClientId,
    sessionId: input.sessionId,
    ...(input.baseRevision !== undefined ? { baseRevision: input.baseRevision } : {}),
    ...(input.baseLogEpoch ? { baseLogEpoch: input.baseLogEpoch } : {}),
    type: input.type,
    payload,
    issuedAt: Date.now(),
  };
}

/** A v4 command was vetoed by the server (rejected/stale/failed). code lets callers branch structurally, without matching error text. */
export class SparkV4CommandRejectedError extends Error {
  readonly code = "SPARK_V4_COMMAND_REJECTED";

  constructor(
    readonly commandType: CommandType,
    readonly ack: CommandAck,
    contextMessage: string,
  ) {
    super(
      `v4 command ${commandType} ${ack.status}` +
        `${ack.reasonCode ? ` (${ack.reasonCode})` : ""}` +
        `${ack.message ? `: ${ack.message}` : ""} — ${contextMessage}`,
    );
    this.name = "SparkV4CommandRejectedError";
  }
}

/**
 * ACK error mapping (old op throw semantics -> v4 six states):
 * - accepted: normal close-out; duplicate: a same-commandId retry replay, idempotent success;
 * - noop: late reply/already closed out, idempotent success (resolveInteraction's first-come-first-served semantics);
 * - rejected/stale/failed: throw a structured error, with reasonCode carried to the caller as is.
 */
export function assertV4CommandAckOk(
  commandType: CommandType,
  ack: CommandAck,
  contextMessage: string,
): CommandAck {
  if (ack.status === "accepted" || ack.status === "duplicate" || ack.status === "noop") {
    return ack;
  }
  throw new SparkV4CommandRejectedError(commandType, ack, contextMessage);
}

/**
 * Host-side submission of CAS commands (config writes pushed down): host services have no local v4 projection,
 * and cannot get the current conversation revision -- 'a stale ACK always carries revisionAtDecision'
 * lets us converge the retry with the latest revision reported by the server, isomorphic to the renderer's dispatchConfigCas
 * (packages/ui/src/v4/SessionPane.tsx). The first send uses baseRevision=0 as a probe, and the typical path hits
 * one stale; each attempt gets a new commandId (a stale ruling does not enter the idempotency table, which is semantically equivalent and avoids ambiguity).
 * The old facade never carried expectedRevision (no CAS), so here stale only means concurrent progress rather than a conflict,
 * and retrying is faithful to the 'no-CAS submit' semantics; running out of attempts occurs only under pathological concurrency and is thrown as a rejection.
 */
export async function sendHostCasCommandV4<T extends CommandType>(input: {
  send: (envelope: CommandEnvelope) => Promise<CommandAck>;
  type: T;
  payload: CommandPayloadMap[T];
  sessionId: string;
  contextMessage: string;
  maxAttempts?: number;
  /** Submitter identity; defaults to the host process's stable id. When an extension switches the permission mode it is `extension:<pluginId>` (section 17.12). */
  clientId?: string;
}): Promise<CommandAck> {
  const maxAttempts = input.maxAttempts ?? 4;
  let baseRevision = 0;
  let lastAck: CommandAck | null = null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const ack = await input.send(
      createHostCommandEnvelope({
        type: input.type,
        payload: input.payload,
        sessionId: input.sessionId,
        baseRevision,
        ...(input.clientId ? { clientId: input.clientId } : {}),
      }),
    );
    if (ack.status === "stale") {
      lastAck = ack;
      baseRevision = ack.revisionAtDecision;
      continue;
    }
    return assertV4CommandAckOk(input.type, ack, input.contextMessage);
  }
  throw new SparkV4CommandRejectedError(
    input.type,
    lastAck ?? {
      commandId: "",
      status: "stale",
      revisionAtDecision: baseRevision,
    },
    `${input.contextMessage} (stale repeatedly, giving up on retry)`,
  );
}
