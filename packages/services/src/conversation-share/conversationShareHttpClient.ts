/* oxlint-disable eslint(max-lines) -- one method per endpoint + a unified requestData for authentication/redaction/error normalization; splitting would leave the HTTP contract without a single entry. */
import {
  conversationShareArtifactDescriptorSchema,
  conversationShareArtifactUploadDataSchema,
  conversationShareCapabilitiesWireSchema,
  conversationShareManagedItemSchema,
  conversationShareManagedListSchema,
  CONVERSATION_SHARE_MANAGE_PAGE_SIZE,
  narrowConversationShareCapabilities,
  conversationShareConfirmDataSchema,
  conversationShareConfirmRequestSchema,
  conversationShareContinuationDataSchema,
  conversationShareContinuationRequestSchema,
  conversationShareErrorEnvelopeSchema,
  classifyConversationShareError,
  conversationSharePreparationDataSchema,
  conversationSharePreparationRequestSchema,
  conversationSharePreviewDataSchema,
  createConversationShareSuccessEnvelopeSchema,
  decodeConversationShareRows,
  isConversationShareSchemaVersionSupported,
  type ApiClient,
  type ApiRequestInit,
  type ConversationShareErrorKind,
  type ConversationShareRejection,
  type ConversationShareArtifactDescriptor,
  type ConversationShareArtifactUpload,
  type ConversationShareCapabilities,
  type ConversationShareConfirmRequest,
  type ConversationShareContinuation,
  type ConversationShareContinuationRequest,
  type ConversationShareManagedItem,
  type ConversationShareManagedList,
  type ConversationSharePreparation,
  type ConversationSharePreparationRequest,
  type ConversationSharePreview,
  type ConversationShareRecord,
} from "@spark/shared";
import { z } from "zod";
import { createServiceLogger } from "../logger/serviceLogger.js";
import { REQUEST_ID_HEADER_NAME, withRequestIdHeader } from "../providers/api/requestIdHeaders.js";
import { verifyConversationShareIntegrity } from "./conversationShareIntegrity.js";

const log = createServiceLogger("conversation-share-http");

export type ConversationShareClientErrorKind = ConversationShareErrorKind;

export class ConversationShareClientError extends Error {
  readonly kind: ConversationShareClientErrorKind;
  readonly status?: number;
  readonly code?: number;
  /** The request ID in the server response, used to reconcile with backend logs. */
  readonly requestId?: string;
  /** Reuses the existing RPC details field to carry safe diagnostic information to the Renderer. */
  readonly details?: {
    requestId?: string;
    clientRequestId?: string;
    status?: number;
    code?: number;
    rejection?: ConversationShareRejection;
  };
  declare readonly retryAfterMs?: number;

  constructor(options: {
    kind: ConversationShareClientErrorKind;
    message: string;
    status?: number;
    code?: number;
    rejection?: ConversationShareRejection;
    retryAfterMs?: number;
    requestId?: string;
    clientRequestId?: string;
    cause?: unknown;
  }) {
    super(options.message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "ConversationShareClientError";
    this.kind = options.kind;
    this.status = options.status;
    this.code = options.code;
    const requestId = options.requestId?.trim();
    if (requestId && /^[A-Za-z0-9._:-]{1,128}$/u.test(requestId)) {
      this.requestId = requestId;
    }
    const clientRequestId = normalizeRequestId(options.clientRequestId);
    if (
      this.requestId ||
      clientRequestId ||
      options.status !== undefined ||
      options.code !== undefined
    ) {
      this.details = {
        ...(this.requestId ? { requestId: this.requestId } : {}),
        ...(clientRequestId ? { clientRequestId } : {}),
        ...(options.status === undefined ? {} : { status: options.status }),
        ...(options.code === undefined ? {} : { code: options.code }),
        ...(options.rejection ? { rejection: options.rejection } : {}),
      };
    }
    if (options.retryAfterMs !== undefined) this.retryAfterMs = options.retryAfterMs;
  }
}

const IMF_FIXDATE_PATTERN =
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), (?:0[1-9]|[12]\d|3[01]) (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d GMT$/u;
const RFC_850_DATE_PATTERN =
  /^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (?:0[1-9]|[12]\d|3[01])-(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-\d{2} (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d GMT$/u;
const ASCTIME_DATE_PATTERN =
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (?: [1-9]|0[1-9]|[12]\d|3[01]) (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d \d{4}$/u;
const HTTP_WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;
const HTTP_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

function formatHttpTime(date: Date): string {
  return [date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds()]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
}

function parseHttpDate(value: string): number | undefined {
  if (IMF_FIXDATE_PATTERN.test(value)) {
    const timestamp = Date.parse(value);
    return Number.isFinite(timestamp) && new Date(timestamp).toUTCString() === value
      ? timestamp
      : undefined;
  }
  if (RFC_850_DATE_PATTERN.test(value)) {
    const timestamp = Date.parse(value);
    if (!Number.isFinite(timestamp)) return undefined;
    const date = new Date(timestamp);
    const canonical = `${HTTP_WEEKDAYS[date.getUTCDay()]}, ${String(date.getUTCDate()).padStart(2, "0")}-${HTTP_MONTHS[date.getUTCMonth()]}-${String(date.getUTCFullYear()).slice(-2)} ${formatHttpTime(date)} GMT`;
    return canonical === value ? timestamp : undefined;
  }
  if (ASCTIME_DATE_PATTERN.test(value)) {
    const timestamp = Date.parse(`${value} GMT`);
    if (!Number.isFinite(timestamp)) return undefined;
    const date = new Date(timestamp);
    const canonical = `${date.toUTCString().slice(0, 3)} ${HTTP_MONTHS[date.getUTCMonth()]} ${String(date.getUTCDate()).padStart(2, " ")} ${formatHttpTime(date)} ${date.getUTCFullYear()}`;
    return canonical === value ? timestamp : undefined;
  }
  return undefined;
}

function parseRetryAfterMs(value: string | null, now = Date.now()): number | undefined {
  const normalized = value?.trim();
  if (!normalized) return undefined;
  if (/^\d+$/u.test(normalized)) {
    const delayMs = Number(normalized) * 1_000;
    return Number.isSafeInteger(delayMs) && delayMs > 0 ? delayMs : undefined;
  }
  // Date.parse accepts ISO/localized dates and normalizes nonexistent dates; first validate strictly by HTTP-date syntax.
  const retryAt = parseHttpDate(normalized);
  if (retryAt === undefined) return undefined;
  const delayMs = retryAt - now;
  return delayMs > 0 ? delayMs : undefined;
}

/** Prefer a valid Retry-After-Ms, otherwise parse Retry-After (seconds or HTTP-date). */
function readRetryAfterMs(headers: Headers): number | undefined {
  const millisecondHeader = headers.get("retry-after-ms")?.trim();
  const milliseconds =
    millisecondHeader && /^\d+$/u.test(millisecondHeader) ? Number(millisecondHeader) : NaN;
  return Number.isSafeInteger(milliseconds) && milliseconds > 0
    ? milliseconds
    : parseRetryAfterMs(headers.get("retry-after"));
}

/** The longest wait shown in a rate-limit hint; a longer value does not show specific seconds and keeps "Please try again later". */
const MAX_DISPLAYED_RATE_LIMIT_RETRY_AFTER_MS = 10 * 60_000;

/**
 * Fix reason: Retry-After used to be parsed only for 3215, so errors of 429 / 3002 never had retryAfterMs,
 * and the UI's "Retry in N seconds" branch was unreachable. The rate-limit wait is used only for hints; values over the cap are dropped, not truncated into wrong seconds.
 */
function readRateLimitRetryAfterMs(headers: Headers): number | undefined {
  const retryAfterMs = readRetryAfterMs(headers);
  return retryAfterMs !== undefined && retryAfterMs <= MAX_DISPLAYED_RATE_LIMIT_RETRY_AFTER_MS
    ? retryAfterMs
    : undefined;
}

const DEFAULT_TIMEOUT_MS = 30_000;
// During confirm the server runs safety checks synchronously, and a single request gets hung far beyond 30s (measured 50s+ aborted). Relax only this one
// endpoint: raising the global to 2min would also stall capability discovery for 2min when offline. It is unrelated to the polling timeout of confirmUntilReady --
// the latter governs the retry window after the server has returned pending, and cannot save the request itself.
const CONFIRM_TIMEOUT_MS = 120_000;
// uploadArtifact cannot keep the 30s default timeout -- a single confirm request gets hung 50s+, and a larger
// artifact would necessarily time out on a slow uplink, and uploads have no automatic retry, so a timeout fails the whole publish. Relax dynamically by size:
// 30s of connect/server-processing margin + a floor of 128KB/s uplink bandwidth, with the lower bound still the global default timeout (small files are not shortened).
const UPLOAD_TIMEOUT_BASE_MS = 30_000;
const UPLOAD_MIN_THROUGHPUT_BYTES_PER_SEC = 128 * 1024;

function computeUploadTimeoutMs(fileSizeBytes: number, floorMs: number): number {
  return Math.max(
    floorMs,
    UPLOAD_TIMEOUT_BASE_MS + Math.ceil(fileSizeBytes / UPLOAD_MIN_THROUGHPUT_BYTES_PER_SEC) * 1_000,
  );
}

function normalizeRequestId(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && /^[A-Za-z0-9._:-]{1,128}$/u.test(trimmed) ? trimmed : undefined;
}

export interface ConversationShareHttpClientOptions {
  apiClient: ApiClient;
  baseUrl: string;
  tokenProvider: () => Promise<string | null>;
  timeoutMs?: number;
  /** Timeout of a single confirm request; defaults to 2min. */
  confirmTimeoutMs?: number;
}

function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/u, "")}/${path.replace(/^\/+/, "")}`;
}

function parseJson(text: string): unknown {
  return JSON.parse(text) as unknown;
}

export class ConversationShareHttpClient {
  private readonly apiClient: ApiClient;
  private readonly baseUrl: string;
  private readonly tokenProvider: () => Promise<string | null>;
  private readonly timeoutMs: number;
  private readonly confirmTimeoutMs: number;

  constructor(options: ConversationShareHttpClientOptions) {
    this.apiClient = options.apiClient;
    this.baseUrl = options.baseUrl;
    this.tokenProvider = options.tokenProvider;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.confirmTimeoutMs = options.confirmTimeoutMs ?? CONFIRM_TIMEOUT_MS;
  }

  async getCapabilities(): Promise<ConversationShareCapabilities> {
    const wire = await this.requestData(
      "/shares/capabilities",
      { method: "GET" },
      conversationShareCapabilitiesWireSchema,
      "required",
    );
    const { capabilities, unsupportedArtifactTypes, unsupportedAccessModes } =
      narrowConversationShareCapabilities(wire);
    if (unsupportedArtifactTypes.length > 0 || unsupportedAccessModes.length > 0) {
      // When the backend adds a new artifact type/access mode, leave a searchable record: capability discovery is no longer killed,
      // but we need to know which one to add.
      log.info(undefined, "conversation share capabilities dropped unsupported values", {
        types: unsupportedArtifactTypes,
        accessModes: unsupportedAccessModes,
        supportedCount: capabilities.allowed_artifacts.length,
      });
    }
    return capabilities;
  }

  createPreparation(
    input: ConversationSharePreparationRequest,
  ): Promise<ConversationSharePreparation> {
    const body = conversationSharePreparationRequestSchema.parse(input);
    return this.requestData(
      "/shares/preparations",
      this.jsonRequest("POST", body),
      conversationSharePreparationDataSchema,
      "required",
    );
  }

  uploadArtifact(
    preparationId: string,
    descriptor: ConversationShareArtifactDescriptor,
    file: Blob,
  ): Promise<ConversationShareArtifactUpload> {
    const parsedDescriptor = conversationShareArtifactDescriptorSchema.parse(descriptor);
    // Security boundary: record only the public ID, type and byte count, and never the descriptor, file name, path, body or authentication headers.
    log.debug(undefined, "conversation share artifact upload prepared", {
      preparationId,
      artifactId: parsedDescriptor.artifact_id,
      artifactType: parsedDescriptor.artifact_type,
      fileSizeBytes: file.size,
    });
    const form = new FormData();
    form.append("descriptor", JSON.stringify(parsedDescriptor));
    form.append("file", file, parsedDescriptor.display_name);
    return this.requestData(
      `/shares/preparations/${encodeURIComponent(preparationId)}/artifacts`,
      { method: "POST", body: form },
      conversationShareArtifactUploadDataSchema,
      "required",
      computeUploadTimeoutMs(file.size, this.timeoutMs),
    );
  }

  confirm(
    preparationId: string,
    input: ConversationShareConfirmRequest,
  ): Promise<ConversationShareRecord> {
    const body = conversationShareConfirmRequestSchema.parse(input);
    return this.requestData(
      `/shares/preparations/${encodeURIComponent(preparationId)}/confirm`,
      this.jsonRequest("POST", body),
      conversationShareConfirmDataSchema,
      "required",
      this.confirmTimeoutMs,
    );
  }

  async getPreview(shareCode: string): Promise<ConversationSharePreview> {
    const wire = await this.requestData(
      `/shares/${encodeURIComponent(shareCode)}/preview`,
      { method: "GET" },
      conversationSharePreviewDataSchema,
      "optional",
    );
    this.assertSupportedSchemaVersion(wire.schema_version, "preview");
    const decoded = this.decodeRows(wire.rows, "preview");
    return { ...wire, rows: decoded.rows, unsupportedRowCount: decoded.unsupportedCount };
  }

  async getContinuation(
    shareCode: string,
    input: ConversationShareContinuationRequest,
  ): Promise<ConversationShareContinuation> {
    const body = conversationShareContinuationRequestSchema.parse(input);
    const wire = await this.requestData(
      `/shares/${encodeURIComponent(shareCode)}/continuation`,
      this.jsonRequest("POST", body),
      conversationShareContinuationDataSchema,
      // The continuation of a public_importable share is authorized by the share code + client request id,
      // and must not be blocked by the client before the request goes out just because Spark has no local login state.
      "optional",
    );
    this.assertSupportedSchemaVersion(wire.schema_version, "continuation");
    // Integrity is verified against the values the server sent as is, not the parse output -- otherwise a publisher adding one optional field would
    // make all old clients compute different hashes (see the comment of verifyConversationShareIntegrity for details).
    if (
      !verifyConversationShareIntegrity({
        rawRows: wire.rows,
        rawContentBlocks: wire.content_blocks,
        rawArtifacts: wire.artifacts,
        integrity: wire.integrity,
      })
    ) {
      throw new ConversationShareClientError({
        kind: "invalid_contract",
        message: "Conversation share integrity check failed",
      });
    }
    const decoded = this.decodeRows(wire.rows, "continuation");
    return {
      ...wire,
      rows: decoded.rows,
      rawRows: wire.rows,
      unsupportedRowCount: decoded.unsupportedCount,
    };
  }

  /**
   * When the version is higher than this side knows, do not guess semantics and do not mix it into invalid_contract: the user should see "Please upgrade Spark",
   * not "the share format is invalid". A version lower than or equal to this side's always continues -- a new kind/enum is absorbed by per-row degradation.
   */
  private assertSupportedSchemaVersion(version: number, endpoint: string): void {
    if (isConversationShareSchemaVersionSupported(version)) return;
    log.warn(undefined, "conversation share payload schema version is newer than this client", {
      endpoint,
      version,
    });
    throw new ConversationShareClientError({
      kind: "unsupported_schema_version",
      message: "Conversation share payload requires a newer Spark version",
    });
  }

  private decodeRows(
    rows: readonly unknown[],
    endpoint: string,
  ): ReturnType<typeof decodeConversationShareRows> {
    const decoded = decodeConversationShareRows(rows);
    if (decoded.unsupportedCount > 0) {
      // Do not go silent: an unrecognized row would vanish from the display, so a searchable record must be left saying which kind of row needs adding.
      log.info(undefined, "conversation share dropped rows this client cannot render", {
        endpoint,
        kinds: decoded.unsupportedKinds,
        droppedCount: decoded.unsupportedCount,
        keptCount: decoded.rows.length,
      });
    }
    return decoded;
  }

  /** Unexpired active/revoked shares of the currently logged-in account; cursor passes the server's next_cursor back as is. */
  listManagedShares(cursor?: string): Promise<ConversationShareManagedList> {
    const query = new URLSearchParams({ limit: String(CONVERSATION_SHARE_MANAGE_PAGE_SIZE) });
    if (cursor) query.set("cursor", cursor);
    return this.requestData(
      `/shares/mine?${query.toString()}`,
      { method: "GET" },
      conversationShareManagedListSchema,
      "required",
    );
  }

  revokeManagedShare(shareId: string): Promise<ConversationShareManagedItem> {
    return this.requestData(
      `/shares/mine/${encodeURIComponent(shareId)}/revoke`,
      { method: "POST" },
      conversationShareManagedItemSchema,
      "required",
    );
  }

  restoreManagedShare(shareId: string): Promise<ConversationShareManagedItem> {
    return this.requestData(
      `/shares/mine/${encodeURIComponent(shareId)}/restore`,
      { method: "POST" },
      conversationShareManagedItemSchema,
      "required",
    );
  }

  async deleteManagedShare(shareId: string): Promise<void> {
    // On a successful DELETE data is null; only the envelope itself is validated.
    await this.requestData(
      `/shares/mine/${encodeURIComponent(shareId)}`,
      { method: "DELETE" },
      z.unknown(),
      "required",
    );
  }

  private jsonRequest(method: "POST", body: unknown): ApiRequestInit {
    return {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    };
  }

  private async requestData<T>(
    path: string,
    init: ApiRequestInit,
    dataSchema: z.ZodType<T>,
    auth: "required" | "optional",
    timeoutMsOverride?: number,
  ): Promise<T> {
    const token = (await this.tokenProvider())?.trim() || null;
    if (auth === "required" && !token) {
      throw new ConversationShareClientError({
        kind: "authentication_required",
        message: "Conversation share authentication required",
        status: 401,
      });
    }

    // ApiClient injects a request id as a fallback; generate it first here and keep the same value, ensuring that a non-standard ApiClient
    // (such as a remote Host facade or a test double) can also correlate the request ID with the server response.
    const headers = withRequestIdHeader(init.headers);
    if (token) headers.set("Authorization", `Bearer ${token}`);
    const url = joinUrl(this.baseUrl, path);
    const clientRequestId = normalizeRequestId(headers.get(REQUEST_ID_HEADER_NAME));
    let response: Response;
    try {
      response = await this.apiClient.request(url, {
        ...init,
        headers: Object.fromEntries(headers.entries()),
        timeoutMs: timeoutMsOverride ?? this.timeoutMs,
      });
    } catch (error) {
      if (error instanceof ConversationShareClientError) throw error;
      throw new ConversationShareClientError({
        clientRequestId,
        kind: "network",
        message: error instanceof Error ? error.message : "Conversation share network error",
        cause: error,
      });
    }

    const responseRequestId = normalizeRequestId(response.headers.get(REQUEST_ID_HEADER_NAME));
    let text: string;
    try {
      text = await response.text();
    } catch (cause) {
      // Response headers have already been received, and an interrupted read is still a network error; status and request ID must not be lost and fall into unknown.
      log.warn(undefined, "conversation share response body interrupted", {
        path,
        method: init.method ?? "GET",
        status: response.status,
        requestId: responseRequestId,
        clientRequestId,
      });
      throw new ConversationShareClientError({
        clientRequestId,
        kind: "network",
        message: "Conversation share response body interrupted",
        status: response.status,
        requestId: responseRequestId,
        cause,
      });
    }
    if (!response.ok) {
      const mediaType = response.headers.get("content-type")?.split(";", 1)[0]?.trim();
      log.warn(undefined, "conversation share HTTP response diagnostics", {
        path,
        method: init.method ?? "GET",
        status: response.status,
        requestId: responseRequestId,
        clientRequestId,
        responseBytes: new TextEncoder().encode(text).byteLength,
        mediaType:
          mediaType && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/iu.test(mediaType) ? mediaType : "unknown",
        responseFormat: /^\s*</u.test(text) ? "html" : "other",
        redirected: response.redirected,
      });
      let parsedError: ReturnType<typeof conversationShareErrorEnvelopeSchema.safeParse> | null =
        null;
      if (text.trim()) {
        try {
          parsedError = conversationShareErrorEnvelopeSchema.safeParse(parseJson(text));
        } catch {
          // Gateway HTML/plain-text errors are still classified by HTTP, and rate limiting, authentication or service faults are not misreported as content problems.
          parsedError = null;
        }
      }
      if (parsedError?.success) {
        // An unknown business code no longer makes the whole envelope parse fail (that would lose the server msg, degrading into one with no context
        // "HTTP 4xx"). Keep the original numeric code; unknown codes are classified by HTTP to tell them apart from service faults.
        const { code, data: rejection, logid } = parsedError.data;
        const kind = classifyConversationShareError(response.status, code);
        const retryAfterMs =
          code === 3215
            ? readRetryAfterMs(response.headers)
            : kind === "rate_limited"
              ? readRateLimitRetryAfterMs(response.headers)
              : undefined;
        const requestId = responseRequestId ?? logid;
        log.warn(undefined, "conversation share API request rejected", {
          path,
          method: init.method ?? "GET",
          status: response.status,
          kind,
          code,
          requestId,
          rejection,
        });
        throw new ConversationShareClientError({
          clientRequestId,
          kind,
          message: parsedError.data.msg,
          status: response.status,
          code,
          requestId,
          rejection,
          ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
        });
      }
      log.warn(undefined, "conversation share API request rejected", {
        path,
        method: init.method ?? "GET",
        status: response.status,
        requestId: responseRequestId,
      });
      const kind = classifyConversationShareError(response.status);
      // A non-JSON 429 returned by the gateway may likewise carry Retry-After, so it cannot be parsed only in the business envelope branch.
      const retryAfterMs =
        kind === "rate_limited" ? readRateLimitRetryAfterMs(response.headers) : undefined;
      throw new ConversationShareClientError({
        clientRequestId,
        kind,
        message: `Conversation share API failed with HTTP ${response.status}`,
        status: response.status,
        ...(responseRequestId === undefined ? {} : { requestId: responseRequestId }),
        ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
      });
    }

    try {
      const envelope = createConversationShareSuccessEnvelopeSchema(dataSchema).parse(
        parseJson(text),
      );
      return envelope.data;
    } catch (error) {
      if (error instanceof ConversationShareClientError) throw error;
      // A validator message may contain response values; record only fixed field names and types, and dynamic key names must not enter the log either.
      const diagnosticFields = new Set([
        "code",
        "msg",
        "data",
        "preparation_id",
        "status",
        "access_mode",
        "expires_at",
        "share",
        "share_code",
        "share_url",
        "schema_version",
        "artifact_id",
        "size_bytes",
        "sha256",
        "safety_status",
        "projection",
        "rows",
        "artifacts",
        "integrity",
      ]);
      log.warn(undefined, "conversation share success response parsing failed", {
        path,
        method: init.method ?? "GET",
        status: response.status,
        requestId: responseRequestId,
        clientRequestId,
        responseBytes: new TextEncoder().encode(text).byteLength,
        responseFormat: error instanceof z.ZodError ? "schema_mismatch" : "invalid_json",
        ...(error instanceof z.ZodError
          ? {
              issueCount: error.issues.length,
              issues: error.issues.slice(0, 10).map((issue) => ({
                path: issue.path.map((part) =>
                  typeof part === "number" || diagnosticFields.has(String(part)) ? part : "<field>",
                ),
                code: issue.code,
              })),
            }
          : {}),
      });
      throw new ConversationShareClientError({
        clientRequestId,
        kind: "invalid_contract",
        message: "Conversation share API response does not match the client contract",
        status: response.status,
        ...(responseRequestId === undefined ? {} : { requestId: responseRequestId }),
      });
    }
  }
}
