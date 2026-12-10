// Command envelope factory.
// commandId = uuid v7 (time-ordered, unchanged across retries); clientId is stable per client instance and persisted,
// and both the server idempotency table and the pendingCommands display use it to tell submitters apart.
import {
  COMMANDS_REQUIRING_BASE_REVISION,
  ROW_TARGETING_COMMANDS,
  type CommandEnvelope,
  type CommandPayloadMap,
  type CommandType,
} from "@spark/shared/forge-protocol-v4";
import { uuidv7 } from "@spark/shared";
export { uuidv7 } from "@spark/shared";

const CLIENT_ID_STORAGE_KEY = "spark-v4-client-id:v1";
let cachedClientId: string | null = null;

/**
 * The stable clientId of this client instance. Prefer localStorage persistence (unchanged after refresh,
 * so the idempotency table still recognizes retries across refreshes); in environments without storage it degrades to stable within the process.
 */
export function getV4ClientId(): string {
  if (cachedClientId) return cachedClientId;
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(CLIENT_ID_STORAGE_KEY);
  } catch {
    // Incognito / node test environments have no localStorage, and degrade to an in-memory cache
  }
  const clientId = stored ?? `client-${uuidv7()}`;
  if (!stored) {
    try {
      localStorage.setItem(CLIENT_ID_STORAGE_KEY, clientId);
    } catch {
      // Same as above, ignore
    }
  }
  cachedClientId = clientId;
  return clientId;
}

const EDITOR_ID_STORAGE_KEY = "spark-v4-editor-id:v1";
let cachedEditorId: string | null = null;

/**
 * The editor instance id of this window (each Web tab), used as the owner of the queue edit lock
 * (docs/ui/composer-edit-mode.md). sessionStorage keeps it unchanged after refresh and different across windows;
 * clientId lives in localStorage and is shared by multiple windows on the same device, so it alone cannot tell lock holders apart.
 */
export function getV4EditorId(): string {
  if (cachedEditorId) return cachedEditorId;
  let stored: string | null = null;
  try {
    stored = sessionStorage.getItem(EDITOR_ID_STORAGE_KEY);
  } catch {
    // With no sessionStorage the environment degrades to being stable within the process
  }
  const editorId = stored ?? `editor-${uuidv7()}`;
  if (!stored) {
    try {
      sessionStorage.setItem(EDITOR_ID_STORAGE_KEY, editorId);
    } catch {
      // Same as above, ignore
    }
  }
  cachedEditorId = editorId;
  return editorId;
}

/** When the current id is already taken by another online page (a duplicated tab), switch to a new id and write it back to sessionStorage so refreshes keep using it. */
export function regenerateV4EditorId(): string {
  const editorId = `editor-${uuidv7()}`;
  try {
    sessionStorage.setItem(EDITOR_ID_STORAGE_KEY, editorId);
  } catch {
    // With no sessionStorage the environment takes effect only within the process
  }
  cachedEditorId = editorId;
  return editorId;
}

export interface CreateCommandEnvelopeInput<T extends CommandType> {
  type: T;
  payload: CommandPayloadMap[T];
  /** null when createSession. */
  sessionId: string | null;
  baseRevision?: number;
  baseLogEpoch?: string;
}

/** Build the command envelope; a CAS command missing baseRevision throws directly (client programming errors surface on the spot). */
export function createCommandEnvelope<T extends CommandType>(
  input: CreateCommandEnvelopeInput<T>,
): CommandEnvelope {
  if (COMMANDS_REQUIRING_BASE_REVISION.has(input.type) && input.baseRevision === undefined) {
    throw new Error(
      `command ${input.type} is a CAS command and must carry baseRevision (10-protocol-spec §6.4)`,
    );
  }
  if (ROW_TARGETING_COMMANDS.has(input.type) && !input.baseLogEpoch) {
    throw new Error(`command ${input.type} is a row target command and must carry baseLogEpoch`);
  }
  // The session ID is restored as UUID v4; it is assigned when the envelope is first built, so a retry does not regenerate it and reserve another task.
  const payload =
    input.type === "createSession"
      ? {
          ...input.payload,
          sessionId:
            (input.payload as CommandPayloadMap["createSession"]).sessionId ??
            `sess_${crypto.randomUUID()}`,
        }
      : input.payload;
  return {
    commandId: uuidv7(),
    clientId: getV4ClientId(),
    sessionId: input.sessionId,
    ...(input.baseRevision !== undefined ? { baseRevision: input.baseRevision } : {}),
    ...(input.baseLogEpoch ? { baseLogEpoch: input.baseLogEpoch } : {}),
    type: input.type,
    payload,
    issuedAt: Date.now(),
  };
}
