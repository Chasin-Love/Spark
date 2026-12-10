/* oxlint-disable eslint(max-lines) -- publishing, remote staging, safe polling and atomic import share the same attempt lifecycle, and splitting would leave cleanup and progress state without a single owner. */
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import type { Dirent } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

import { z } from "zod";

import type {
  ConversationShareArtifactDescriptor,
  ConversationShareCapabilities,
  ConversationShareConfirmRequest,
  ConversationShareContinuation,
  ConversationShareRecord,
  Locale,
} from "@spark/shared";
import {
  projectShareToolDisplay,
  decodeConversationShareRows,
  supportsConversationShareContent,
  buildConversationPreviewArtifactCandidates,
  CONVERSATION_PREVIEW_CARD_VISIBLE_LIMIT,
  extractConversationPreviewFileReferences,
  type ConversationPreviewArtifactCandidate,
  localizeConversationShareUrl,
  resolveConversationShareTtlOptions,
  resolveRuntimeSparkEndpointOrigin,
  toZhOrEnLocale,
} from "@spark/shared";
import {
  isWireConversationRow,
  type ConversationArtifactType,
  type ConversationRow,
  type WireConversationRow,
} from "@spark/shared/zcode-protocol-v4";
import {
  PROTOCOL_V4_LIMITS,
  SPARK_ATTACHMENT_FAULT_CODES,
  readSparkAttachmentFaultCode,
} from "@spark/shared/zcode-protocol-v4";
import { Emitter } from "@spark/rpc";

import type { ISparkAgentService } from "../spark-agent/sparkAgent.js";
import type { ISparkSessionService } from "#src/spark-session/sparkSession.js";
import { getConversationWorkspaceDir } from "#src/paths.js";
import { createServiceLogger, type ServiceLogger } from "#src/logger/serviceLogger.js";
import {
  ConversationShareServiceError,
  sanitizeConversationShareIssues,
  type IConversationShareService,
  type PublishTextConversationInput,
  type ConversationSharePublishProgress,
  type ConversationShareImportProgress,
  type ConversationShareFailureIssue,
  type ConversationShareFailureIssueCode,
  type ConversationSharePreflightInput,
  type ConversationSharePreflightResult,
  type ConversationShareAllowedArtifact,
  type ConversationShareTurnPreflightResult,
  type ImportConversationShareInput,
  type ImportConversationShareResult,
  type ImportedConversationShare,
} from "./conversationShare.js";
import {
  ConversationShareClientError,
  type ConversationShareHttpClient,
} from "./conversationShareHttpClient.js";
import {
  buildConversationShareArtifactSnapshot,
  getConversationSharePreviewCandidateFingerprint,
  matchAllowedArtifact,
  matchShareFileArtifact,
  normalizeShareMimeType,
  shareFileExtension,
  type ConversationSharePreviewPreflightSnapshot,
} from "./conversationShareArtifactDiscovery.js";
import {
  buildConversationShareConfirmRequest,
  sha256ConversationShareJson,
} from "./conversationShareIntegrity.js";
import { findShareSecretsInRows } from "./shareSecretScan.js";
import { materializeConversationShareInlineImages } from "./conversationShareInlineImages.js";
import { buildConversationSharePublicProjection } from "./conversationSharePublicProjection.js";
import type { ConversationShareArtifactSource } from "./conversationShareArtifactSource.js";
import { formatSharedContextV1 } from "./sharedContextFormatter.js";

import {
  collectConversationShareWorkflowSnapshot,
  isWorkflowShareFallbackRow,
  type ShareWorkflowReader,
} from "./conversationShareWorkflowSnapshot.js";

const DEFAULT_CONFIRM_POLL_INTERVAL_MS = 5_000;
const DEFAULT_CONFIRM_POLL_TIMEOUT_MS = 120_000;
// The download fallback must not be a bare fetch (no AbortSignal/timeout): when the object storage connection hangs, the import would sit in the
// downloading stage until undici's default ~300s fallback, which feels like a freeze. 120s covers large artifacts on a slow downlink.
const DOWNLOAD_TIMEOUT_MS = 120_000;
const MISSING_ARTIFACT_ERRNOS = new Set(["ENOENT", "ENOTDIR", "EISDIR"]);
// Fallback cap of the precheck snapshot: a single share writes at most as many entries as selected turns, and 200 is enough to cover normal sessions,
// while ensuring a long-lived host does not grow without bound from "prechecking forever, never publishing".
const PREVIEW_PREFLIGHT_SNAPSHOT_MAX_ENTRIES = 200;
// Concurrency cap of the precheck stat: locally there is almost no difference, but under SSH/remote workspaces every stat is a
// network round trip, and serial execution would leave "Next" stuck in checking for a long time. The cap ensures the remote host is not overwhelmed.
const SHARE_PREFLIGHT_STAT_CONCURRENCY = 6;

function wait(delayMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

/**
 * Bounded-concurrency map, keeping output in the same order as input.
 *
 * Every precheck stat under SSH/remote workspaces is a network round trip, and serial execution would leave "Next"
 * stuck in checking for a long time. The point of the concurrency cap is not to overwhelm the remote host; results are filled back by index,
 * so the order in which issues are produced is still deterministic (exactly the same as the serial implementation).
 */
const SOURCE_SESSION_ID_MAX_LENGTH = 128;

function sourceSessionIdOf(sessionId: string): { source_session_id: string } | undefined {
  const trimmed = sessionId.trim();
  return trimmed && trimmed.length <= SOURCE_SESSION_ID_MAX_LENGTH
    ? { source_session_id: trimmed }
    : undefined;
}

async function mapWithConcurrency<Input, Output>(
  items: readonly Input[],
  limit: number,
  run: (item: Input, index: number) => Promise<Output>,
): Promise<Output[]> {
  if (items.length === 0) return [];
  const results = new Array<Output>(items.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = nextIndex++;
      if (index >= items.length) return;
      results[index] = await run(items[index]!, index);
    }
  });
  await Promise.all(workers);
  return results;
}

/** The result or failure reason of stat; the concurrent phase only collects, and classification is still done in the in-order second pass. */
type SettledResult<Value> = { ok: true; value: Value } | { ok: false; error: unknown };

async function settle<Value>(run: () => Promise<Value>): Promise<SettledResult<Value>> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    return { ok: false, error };
  }
}

function isMissingArtifactReadError(error: unknown): boolean {
  return (
    error instanceof ConversationShareServiceError &&
    error.reasonCode === "artifact_read_failed" &&
    typeof error.diagnostics?.errno === "string" &&
    MISSING_ARTIFACT_ERRNOS.has(error.diagnostics.errno)
  );
}

function sanitizeFileSegment(value: string): string {
  const forbidden = new Set(["<", ">", ":", '"', "/", "\\", "|", "?", "*"]);
  return [...value.normalize("NFKC")]
    .map((character) =>
      character.codePointAt(0)! < 32 || forbidden.has(character) ? "-" : character,
    )
    .join("");
}

/**
 * The type boundary for persisting imported share artifacts (spec: docs/conversation-share-v1.md "the type boundary of artifact persistence").
 *
 * Bug root cause: at import the persisted file name was taken directly from the publisher-controlled display_name, while the UI label took artifact_type/mime_type.
 * An artifact declared as TXT with display_name=proof.terminal would be written as a .terminal file, with the UI still showing "Text · TXT",
 * and the user clicking "Open in Terminal" would execute the commands in it. The server allowlist looks only at the declared extension, and size/SHA-256 only prove
 * that the bytes match the manifest, so none of them could stop it.
 * Fix: the extension is taken only from the declared extension re-verified by the local allowlist, and display_name contributes only the readable base name; before persisting, the content signature is re-verified by the declared type
 * and a download-origin mark is written.
 */

/** Consistent with the server's V1 default allowed_artifacts; types newly added on the server must be updated with the client version. */
const IMPORTABLE_ARTIFACT_FORMATS: Record<
  ConversationArtifactType,
  { extensions: readonly string[]; mimeTypes: readonly string[] }
> = {
  pdf: { extensions: ["pdf"], mimeTypes: ["application/pdf"] },
  pptx: {
    extensions: ["pptx"],
    mimeTypes: ["application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  },
  docx: {
    extensions: ["docx"],
    mimeTypes: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  },
  xlsx: {
    extensions: ["xlsx"],
    mimeTypes: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  },
  image: {
    extensions: ["png", "jpg", "jpeg", "webp"],
    mimeTypes: ["image/png", "image/jpeg", "image/webp"],
  },
  html: { extensions: ["html", "htm"], mimeTypes: ["text/html"] },
  md: { extensions: ["md", "markdown"], mimeTypes: ["text/markdown", "text/x-markdown"] },
  text: { extensions: ["txt"], mimeTypes: ["text/plain"] },
};

/** When the declared type/extension/MIME all belong to the same entry of the local allowlist, returns the lowercase extension used for persisting. */
function importableArtifactExtension(artifact: {
  artifact_type: ConversationArtifactType;
  extension: string;
  mime_type: string;
}): string | undefined {
  const format = IMPORTABLE_ARTIFACT_FORMATS[artifact.artifact_type];
  const extension = artifact.extension.trim().replace(/^\./u, "").toLowerCase();
  const mimeType = artifact.mime_type.split(";", 1)[0]!.trim().toLowerCase();
  return format.extensions.includes(extension) && format.mimeTypes.includes(mimeType)
    ? extension
    : undefined;
}

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  return signature.every((value, index) => bytes[offset + index] === value);
}

const ASCII = (value: string) => [...value].map((character) => character.charCodeAt(0));
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

/** Re-verifies the content signature by the declared type, in the same way as the server upload validation (Office is ZIP, text types are UTF-8). */
function importedArtifactContentMatches(
  artifactType: ConversationArtifactType,
  extension: string,
  bytes: Uint8Array,
): boolean {
  switch (artifactType) {
    case "pdf":
      return startsWith(bytes, ASCII("%PDF-"));
    case "pptx":
    case "docx":
    case "xlsx":
      return startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]);
    case "image":
      if (extension === "png")
        return startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      if (extension === "jpg" || extension === "jpeg") return startsWith(bytes, [0xff, 0xd8, 0xff]);
      return startsWith(bytes, ASCII("RIFF")) && startsWith(bytes, ASCII("WEBP"), 8);
    case "html":
    case "md":
    case "text":
      try {
        utf8Decoder.decode(bytes);
        return true;
      } catch {
        return false;
      }
  }
}

/** The base name must first be sanitized by the caller (stripping path, illegal characters and leading/trailing dots/spaces); the extension is decided by this side. */
function importedArtifactFileName(sanitizedStem: string, extension: string): string {
  const suffix = `.${extension}`;
  // When it already ends with the same extension, strip it, to avoid a.txt.txt; other suffixes (such as .terminal) stay in the base name, losing type meaning.
  const stem = sanitizedStem.toLowerCase().endsWith(suffix)
    ? sanitizedStem.slice(0, -suffix.length).replace(/[. ]+$/u, "")
    : sanitizedStem;
  return `${stem || "artifact"}${suffix}`;
}

const execFileAsync = (file: string, args: string[]) =>
  new Promise<void>((resolve, reject) => {
    execFile(file, args, (error) => (error ? reject(error) : resolve()));
  });

/**
 * Writes a download-origin mark on imported artifacts, so the system treats them as "files from the internet": macOS quarantine, Windows MOTW.
 * Linux has no general mechanism. The caller decides whether failure blocks.
 */
async function markImportedArtifactFromInternet(
  path: string,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  if (platform === "darwin") {
    // Format: flags;hex timestamp;agent name;event UUID. 0081 = downloaded, not yet allowed by the user.
    const timestamp = Math.floor(Date.now() / 1000).toString(16);
    const value = `0081;${timestamp};Spark;${randomUUID().toUpperCase()}`;
    await execFileAsync("/usr/bin/xattr", ["-w", "com.apple.quarantine", value, path]);
    return;
  }
  if (platform === "win32") {
    await writeFile(`${path}:Zone.Identifier`, "[ZoneTransfer]\r\nZoneId=3\r\n", "utf8");
  }
}

function uniqueImportedFileName(
  displayName: string,
  extension: string,
  artifactId: string,
  usedNames: Set<string>,
): string {
  // display_name contributes only the readable base name, and the extension is decided by the caller per the local allowlist (see importedArtifactFileName).
  const stem = sanitizeFileSegment(basename(displayName.replace(/\\/gu, "/")))
    .replace(/^[. ]+|[. ]+$/gu, "")
    .slice(0, 180);
  const base = importedArtifactFileName(stem, extension);
  let candidate = base;
  if (usedNames.has(candidate.toLowerCase())) {
    const dot = base.lastIndexOf(".");
    const suffix = artifactId.replace(/[^A-Za-z0-9]/gu, "").slice(-8) || "artifact";
    candidate = `${base.slice(0, dot)}-${suffix}${base.slice(dot)}`;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

export interface ConversationShareServiceOptions {
  sparkAgentService: ConversationShareAgentService;
  client: ConversationShareHttpClient;
  artifactSource: ConversationShareArtifactSource;
  confirmPollIntervalMs?: number;
  confirmPollTimeoutMs?: number;
  now?: () => number;
  sleep?: (delayMs: number) => Promise<void>;
  sparkSessionService?: Pick<ISparkSessionService, "createSession" | "listSessions">;
  download?: (url: string, init?: { signal?: AbortSignal }) => Promise<Response>;
  /** Timeout of a single artifact download (including reading the body); defaults to 120s. */
  downloadTimeoutMs?: number;
  conversationWorkspaceRoot?: string;
  /** The canonical share page root address, injected only by the Desktop Host. */
  shareWebUrl?: string;
  logger?: ServiceLogger;
}

type ConversationShareAgentService = ShareWorkflowReader &
  Pick<
    ISparkAgentService,
    | "conversationRowsRangeV4"
    | "conversationFileChangesV4"
    | "conversationAttachmentReadV4"
    | "conversationAttachmentStatV4"
  >;

/** A Symbol method cannot be called by the string-command ProxyChannel, and is only for Desktop Host attachment assembly. */
export const conversationShareConnectionScopeFactory = Symbol(
  "conversationShareConnectionScopeFactory",
);

const CONNECTION_UNAVAILABLE_ERRORS = new Set([
  "fault.conversation.rowsRangeConnectionUntrusted",
  "fault.connection.handshakeRequired",
  "fault.connection.closed",
]);

function normalizeConversationShareConnectionError(error: unknown): unknown {
  if (error instanceof Error && CONNECTION_UNAVAILABLE_ERRORS.has(error.message)) {
    return new ConversationShareServiceError(
      "connection_unavailable",
      "Conversation share connection is not ready",
    );
  }
  return error;
}

function workspaceKeyOf(path: string | undefined, identity: string | undefined): string {
  return identity?.trim() || path?.trim() || "__default_conversation_workspace__";
}

function importDedupeKey(shareCode: string, workspaceKey: string): string {
  return `${shareCode}\u0000${workspaceKey}`;
}

function previewPreflightKey(
  input: Pick<
    PublishTextConversationInput | ConversationSharePreflightInput,
    "workspacePath" | "workspaceIdentity" | "remoteSessionId" | "sessionId"
  >,
  productTurnId: string,
): string {
  return [
    workspaceKeyOf(input.workspacePath, input.workspaceIdentity),
    input.remoteSessionId ?? "",
    input.sessionId,
    productTurnId,
  ].join("\u0000");
}

/**
 * Title prefix of the imported session. The services layer has no intl, so only a minimal mapping is maintained here;
 * the prefix is fixed at import time and persisted as session.title (titleSource: "custom"), and switching the UI language later does not rewrite it.
 */
const IMPORTED_SHARE_TITLE_PREFIX: Readonly<Record<"zh-CN" | "en-US", string>> = {
  "zh-CN": "From Share: ",
  "en-US": "From Share: ",
};

function formatImportedShareSessionTitle(shareTitle: string, locale: Locale | undefined): string {
  // Only Chinese and English prefixes are built in: unknown languages keep the original Chinese default, and other languages such as ja-JP use English.
  const prefixLocale = locale === undefined ? "zh-CN" : toZhOrEnLocale(locale);
  return `${IMPORTED_SHARE_TITLE_PREFIX[prefixLocale]}${shareTitle.trim()}`;
}

function localizePublishedShare(
  share: ConversationShareRecord,
  locale: Locale | undefined,
): ConversationShareRecord {
  if (!locale) return share;
  const shareUrl = localizeConversationShareUrl(share.share_url, locale);
  return shareUrl === share.share_url ? share : { ...share, share_url: shareUrl };
}

/** The format version of the read-only copy produced by this side; it evolves independently of the wire's schema_version. */
const IMPORTED_CONVERSATION_SHARE_FORMAT_VERSION = 1;

/**
 * Shape of the persisted read-only copy; it comes from disk and must be validated before rendering.
 *
 * formatVersion and rows are both deliberately lenient: when a user rolls back to an old version after importing a session in a newer one, the read-only block should
 * show as much as possible (unrecognized rows skipped + a soft hint at the top), rather than the whole block silently vanishing and making people think content was lost.
 */
const importedConversationShareFileSchema = z
  .object({
    formatVersion: z.number().int().positive(),
    shareId: z.string().trim().min(1),
    contextId: z.string().trim().min(1),
    title: z.string(),
    rows: z.array(z.unknown()),
    content_blocks: z.array(z.unknown()).optional(),
    artifacts: z.array(
      z.object({
        artifactId: z.string().trim().min(1),
        displayName: z.string(),
        mimeType: z.string().optional(),
        workspaceRelativePath: z.string().optional(),
      }),
    ),
  })
  .strip();

interface ConversationRowsRead {
  rows: WireConversationRow[];
  revision: number;
  logEpoch: string;
}

function turnOrdinalByProductTurn(rows: readonly WireConversationRow[]): Map<string, number> {
  const result = new Map<string, number>();
  for (const row of rows) {
    if (row.kind !== "turnHeader" || !row.productTurnId || result.has(row.productTurnId)) continue;
    result.set(row.productTurnId, result.size + 1);
  }
  return result;
}

function rowTurnOrdinal(
  row: WireConversationRow,
  ordinals: Map<string, number>,
): number | undefined {
  return row.productTurnId ? ordinals.get(row.productTurnId) : undefined;
}

function hasUnsupportedArtifactReference(value: unknown): boolean {
  if (typeof value === "string") return /^(?:spark|zcode)-artifact:\/\//iu.test(value); // LEGACY COMPAT: refs written before the scheme rename use the old scheme.
  if (Array.isArray(value)) return value.some(hasUnsupportedArtifactReference);
  if (!value || typeof value !== "object") return false;
  return Object.entries(value as Record<string, unknown>).some(([key, entry]) =>
    key === "ref" ? false : hasUnsupportedArtifactReference(entry),
  );
}

/**
 * Silently removes finalized internal structures that the V1 public projection cannot carry: drop the fields or whole rows that cannot be made public, and keep the rest
 * of that turn, so publishing is no longer killed wholesale and internal rendering structures are not exposed as user errors.
 *
 * Degrades only content that is "finalized but cannot be carried"; running turns/rows/tools/subagents are still
 * blocked by collectShareStructureIssues -- that content is not yet finalized, and skipping it would mean sharing a half-finished product.
 */
function sanitizeUnsupportedShareStructures(
  rows: readonly WireConversationRow[],
): WireConversationRow[] {
  const sanitized: WireConversationRow[] = [];
  for (const row of rows) {
    if (row.kind === "timelineMarker") {
      // Keep running markers so collectShareStructureIssues blocks as before -- the content is not yet finalized.
      // A blocked publish never enters the projection, so keeping that marker has no side effect.
      const markerRunning =
        (row.marker.type === "compact" && row.marker.status === "running") ||
        (row.marker.type === "goalVerify" && row.marker.outcome === "running");
      if (markerRunning) {
        sanitized.push(row);
        continue;
      }
      if (
        row.marker.type === "forkNotice" ||
        row.marker.type === "forkCreated" ||
        row.marker.type === "checkpointRestored"
      ) {
        // Branch/rollback markers carry only local session relationships, which the public page never renders anyway; remove them directly, and they must not
        // count internal timeline structure as "file skipped" or bother the user.
        continue;
      }
      // Other markers are silently stripped without bothering the sharer:
      // - compact (context compressed) is pure runtime bookkeeping with no value to a read-only reader; moreover its lane is
      //   assistantWork, and left at the tail of the flow it would displace the "final body" collapse anchor, making the whole turn's process expand by default
      //   (assistantHistoryDefaultOpen in conversationTurnWorkSegments.ts) -- this is the main reason it must go.
      // - goalVerify / goalSet / retryNotice are never rendered on the share page anyway, and pure placeholders eat the max_rows quota.
      // - modelChange can show only a generic "model switched" line, with low information and exposing internal model-switching behavior.
      continue;
    }
    if (row.kind === "toolCall" && row.toolName === "EnterPlanMode") {
      // EnterPlanMode is only an internal mode-switch boundary, which the rendering layer (isVisibleAssistantWorkRow) already filters out,
      // but it would still enter the payload and waste max_rows / max_payload_bytes quota, never being displayed.
      continue;
    }
    sanitized.push(row);
  }
  return sanitized;
}

function sanitizeUnsupportedShareArtifacts(
  rows: readonly WireConversationRow[],
  capabilities: ConversationShareCapabilities,
  ordinalRows: readonly WireConversationRow[],
): { rows: WireConversationRow[]; warnings: ConversationShareFailureIssue[] } {
  const ordinals = turnOrdinalByProductTurn(ordinalRows);
  const warnings: ConversationShareFailureIssue[] = [];
  const retained = rows.filter((row) => {
    if (row.kind !== "artifact") return true;
    const extension = shareFileExtension(row.displayName);
    const mimeType = normalizeShareMimeType(row.mimeType);
    const allowed = capabilities.allowed_artifacts.find(
      (candidate) =>
        candidate.type === row.artifactType &&
        candidate.extensions.some(
          (value) => value.replace(/^\./u, "").toLowerCase() === extension,
        ) &&
        candidate.mime_types.some((value) => value.toLowerCase() === mimeType),
    );
    if (allowed) return true;
    warnings.push({
      code: "artifact_type_not_allowed",
      scope: "artifact",
      rowId: row.rowId,
      ...(row.productTurnId && ordinals.has(row.productTurnId)
        ? { turnOrdinal: ordinals.get(row.productTurnId) }
        : {}),
      ...(row.productTurnId ? { productTurnId: row.productTurnId } : {}),
      artifactDisplayName: row.displayName,
      artifactType: row.artifactType,
      ...(extension ? { extension } : {}),
      mimeType,
      allowedFormats: allowedFormatLabels(capabilities),
      allowedArtifacts: allowedArtifactSummaries(capabilities),
    });
    return false;
  });
  return { rows: retained, warnings };
}

function collectShareStructureIssues(
  rows: readonly WireConversationRow[],
  ordinalRows: readonly WireConversationRow[] = rows,
): ConversationShareFailureIssue[] {
  const issues: ConversationShareFailureIssue[] = [];
  const ordinals = turnOrdinalByProductTurn(ordinalRows);
  const add = (row: WireConversationRow, code: ConversationShareFailureIssue["code"]) => {
    issues.push({
      code,
      scope: code === "missing_product_turn" ? "conversation" : "turn",
      ...(row.rowId === undefined ? {} : { rowId: row.rowId }),
      ...(rowTurnOrdinal(row, ordinals) === undefined
        ? {}
        : { turnOrdinal: rowTurnOrdinal(row, ordinals) }),
      ...(row.productTurnId ? { productTurnId: row.productTurnId } : {}),
    });
  };
  for (const row of rows) {
    if (!row.productTurnId) add(row, "missing_product_turn");
    if (row.kind === "turnHeader" && row.state === "running") add(row, "running_turn");
    if ((row.kind === "assistantText" || row.kind === "reasoning") && row.state === "streaming") {
      add(row, "streaming_row");
    }
    if (
      row.kind === "toolCall" &&
      (row.status === "inputStreaming" ||
        row.status === "pendingApproval" ||
        row.status === "running")
    ) {
      add(row, "active_tool_call");
    }
    if (row.kind === "subagent" && row.status === "running") add(row, "active_subagent");
    if (row.kind === "timelineMarker") {
      // Only timeline operations that are "running" still block; fork/checkpoint/compact summaryRef have already been
      // degraded to skipped by sanitizeUnsupportedShareStructures.
      if (
        (row.marker.type === "compact" && row.marker.status === "running") ||
        (row.marker.type === "goalVerify" && row.marker.outcome === "running")
      ) {
        add(row, "unsupported_timeline");
      }
    }
    if (hasUnsupportedArtifactReference(row)) add(row, "artifact_protocol_not_ready");
  }
  return issues;
}

function allowedFormatLabels(capabilities: ConversationShareCapabilities): string[] {
  return capabilities.allowed_artifacts.flatMap((allowed) =>
    allowed.extensions.map(
      (extension) => `${allowed.type.toUpperCase()} (.${extension.replace(/^\./u, "")})`,
    ),
  );
}

function allowedArtifactSummaries(
  capabilities: ConversationShareCapabilities,
): ConversationShareAllowedArtifact[] {
  return capabilities.allowed_artifacts.map((allowed) => ({
    type: allowed.type,
    extensions: [...allowed.extensions],
    mimeTypes: [...allowed.mime_types],
  }));
}

function capabilitiesFingerprint(capabilities: ConversationShareCapabilities): string {
  return createHash("sha256").update(JSON.stringify(capabilities)).digest("hex");
}

function attachmentDisplayName(fileName: string): string {
  return basename(fileName.replace(/\\/gu, "/")) || "Attachment";
}

/**
 * Attachment error classification uniformly goes through the protocol side's stable fault codes (see attachment-faults.ts).
 *
 * It must not classify by regex on `error.message`: it breaks whenever RPC wrapping/schema validation changes --
 * the ZodError of an oversized attachment was once misjudged as "unknown" and degraded to deferred, silently dropping content.
 * Only when the fault code is absent is an errno-text fallback kept, for old zcode-cli that does not yet carry structured codes.
 */
function isDefiniteMissingAttachment(error: unknown): boolean {
  const faultCode = readSparkAttachmentFaultCode(error);
  if (faultCode) {
    return (
      faultCode === SPARK_ATTACHMENT_FAULT_CODES.shareStatNotFound ||
      faultCode === SPARK_ATTACHMENT_FAULT_CODES.statNotFile
    );
  }
  const message = error instanceof Error ? error.message : String(error);
  return /ENOENT|not found|not_found|statNotFile|is_directory/iu.test(message);
}

function isAttachmentAuthorizationError(error: unknown): boolean {
  const faultCode = readSparkAttachmentFaultCode(error);
  if (faultCode) {
    return (
      faultCode === SPARK_ATTACHMENT_FAULT_CODES.shareStatNotAuthorized ||
      faultCode === SPARK_ATTACHMENT_FAULT_CODES.shareReadNotAuthorized ||
      faultCode === SPARK_ATTACHMENT_FAULT_CODES.shareStatConnectionUntrusted ||
      faultCode === SPARK_ATTACHMENT_FAULT_CODES.shareReadConnectionUntrusted
    );
  }
  const message = error instanceof Error ? error.message : String(error);
  return /shareStatNotAuthorized|shareReadNotAuthorized|connectionUntrusted/iu.test(message);
}

/** The attachment size exceeds what the protocol/channel can carry: it should be presented as a definite block already at the selection stage. */
function isAttachmentTooLargeError(error: unknown): boolean {
  const faultCode = readSparkAttachmentFaultCode(error);
  return (
    faultCode === SPARK_ATTACHMENT_FAULT_CODES.shareStatTooLarge ||
    faultCode === SPARK_ATTACHMENT_FAULT_CODES.previewTooLarge
  );
}

function buildTurnPreflightResults(
  productTurnIds: readonly string[],
  turnOrdinalByProductTurnId: ReadonlyMap<string, number>,
  blockingIssues: readonly ConversationShareFailureIssue[],
  skippableWarnings: readonly ConversationShareFailureIssue[],
  deferredIssues: readonly ConversationShareFailureIssue[],
): ConversationShareTurnPreflightResult[] {
  return productTurnIds.map((productTurnId) => {
    const turnOrdinal = turnOrdinalByProductTurnId.get(productTurnId);
    const forTurn = (issues: readonly ConversationShareFailureIssue[]) =>
      issues.filter(
        (issue) =>
          issue.turnOrdinal === turnOrdinal ||
          (issue.turnOrdinal === undefined &&
            issue.rowId === undefined &&
            issue.artifactDisplayName === undefined &&
            (issue.scope === "conversation" || issue.scope === "transport")),
      );
    return {
      productTurnId,
      blockingIssues: forTurn(blockingIssues),
      skippableWarnings: forTurn(skippableWarnings),
      deferredIssues: forTurn(deferredIssues),
    };
  });
}

function removeIndependentArtifactRows(
  rows: readonly WireConversationRow[],
): WireConversationRow[] {
  // File candidates come from user input attachments and the finally visible Assistant preview cards; inline images are converted independently afterwards. A historical artifact row
  // without a corresponding preview card no longer enters the public projection as a third independent discovery source.
  return rows.filter((row) => row.kind !== "artifact");
}

/**
 * Server rule -> client issue code. The rule vocabulary follows the server's `rejection.go`;
 * the same class of "operation the user can take" is merged into the same issue, and no separate copy is written for each rule.
 */
const ISSUE_CODE_BY_RULE: Readonly<Record<string, ConversationShareFailureIssueCode>> = {
  // Content cannot be made public: canceling that turn is enough.
  base64_key: "unsafe_url",
  nonshare_artifact_uri: "unsafe_url",
  nonshare_artifact_reference: "unsafe_url",
  node_repl_images_display: "inline_tool_image",
  // Client and server protocol versions disagree.
  unknown_row_key: "unsupported_content",
  unknown_object_key: "unsupported_content",
  unknown_row_kind: "unsupported_content",
  unknown_marker_type: "unsupported_content",
  unknown_display_kind: "unsupported_content",
  field_type: "unsupported_content",
  // The session or selection changed while preparing to share.
  row_turn_not_selected: "stale_conversation",
  turn_header_count_mismatch: "stale_conversation",
  row_id_not_increasing: "stale_conversation",
  integrity_mismatch: "stale_conversation",
  artifact_row_descriptor_mismatch: "stale_conversation",
  // The client-generated share data is abnormal.
  field_invalid: "invalid_conversation",
  explicit_null: "invalid_conversation",
  duplicate: "invalid_conversation",
  row_decode_failed: "invalid_conversation",
  integrity_compute_failed: "invalid_conversation",
  non_visible_row: "invalid_conversation",
  invalid_entity_id: "invalid_conversation",
  artifact_ref_mismatch: "invalid_conversation",
  // 3208 file content.
  artifact_type_not_allowed: "artifact_type_rejected",
  image_format_mismatch: "artifact_format_mismatch",
  image_dimensions_exceeded: "artifact_dimensions_exceeded",
  image_corrupted: "artifact_corrupted",
  office_structure_invalid: "artifact_corrupted",
  pdf_structure_invalid: "artifact_corrupted",
  text_encoding_invalid: "artifact_encoding_invalid",
  // 3209 over the limit.
  artifact_size_limit: "artifact_size_limit",
  artifact_count_limit: "artifact_count_limit",
  artifact_total_size_limit: "artifact_total_size_limit",
  payload_size_limit: "payload_size_limit",
  rows_limit: "rows_limit",
  content_blocks_limit: "content_blocks_limit",
  // 3210 upload state.
  artifact_size_mismatch: "artifact_changed",
  artifact_sha256_mismatch: "artifact_changed",
  artifact_descriptor_conflict: "artifact_changed",
  preparation_state_invalid: "preparation_stale",
  artifact_upload_missing: "artifact_upload_missing",
  // 3216 safety review.
  safety_rejected_conversation: "conversation_safety_rejected",
  safety_rejected_artifact: "artifact_safety_rejected",
};

/** When the rule is missing or unknown to this side, fall back by error type; fall back only when a file can be located, otherwise keep the original kind copy. */
const ARTIFACT_FALLBACK_BY_KIND: Readonly<Record<string, ConversationShareFailureIssueCode>> = {
  invalid_conversation: "artifact_upload_rejected",
  unsafe_structure: "artifact_upload_rejected",
  artifact_not_allowed: "artifact_type_rejected",
  limit_exceeded: "artifact_size_limit",
  upload_incomplete: "artifact_upload_missing",
  safety_check_rejected: "artifact_safety_rejected",
};

const ROW_FALLBACK_BY_KIND: Readonly<Record<string, ConversationShareFailureIssueCode>> = {
  invalid_conversation: "invalid_conversation",
  unsafe_structure: "invalid_conversation",
};

/**
 * The location that issue copy needs. Fix reason: previously the rule generated the issue in the vocabulary without checking whether a file or turn could be located;
 * when an old server did not return artifact_id at the confirm stage, the UI showed "Turn (blank) of (blank) failed the safety check",
 * with no "deselect this turn" entry either, which is worse than the single-line hint by error code. When the location is not satisfied, no issue is generated.
 */
const ISSUE_CODES_REQUIRING_ARTIFACT: ReadonlySet<ConversationShareFailureIssueCode> = new Set([
  "artifact_type_rejected",
  "artifact_format_mismatch",
  "artifact_dimensions_exceeded",
  "artifact_corrupted",
  "artifact_encoding_invalid",
  "artifact_upload_rejected",
  "artifact_safety_rejected",
  "artifact_size_limit",
  "artifact_changed",
]);
const ISSUE_CODES_REQUIRING_TURN: ReadonlySet<ConversationShareFailureIssueCode> = new Set([
  "unsafe_url",
  "inline_tool_image",
  "unsupported_content",
]);

interface ConversationShareRejectionContext {
  /** Artifacts in the publish payload; the file name and owning turn are looked up in reverse by artifact_id. */
  artifacts: readonly ConversationShareArtifactDescriptor[];
  /** The rows sent to confirm; row_index points here. */
  rows?: readonly { productTurnId?: string }[];
  /**
   * The public projection rewrites productTurnId into `share-product-turn-N`, so the descriptor and rows both hold public IDs;
   * the UI's "deselect this turn" and turn ordinals recognize only local IDs, so it must be swapped back to the local ID first.
   */
  localProductTurnIdByPublicId: ReadonlyMap<string, string>;
  turnOrdinalByProductTurnId: ReadonlyMap<string, number>;
  phase: "uploading" | "checking";
  /** Upload stage: when an old server version does not return artifact_id, locate by the artifact currently being uploaded. */
  uploadingArtifactId?: string;
}

/**
 * Supplements a server business rejection with the location info already known on this side (file name, turn), converting it into a service error carrying issues.
 *
 * Fix reason: when an upload or confirm was rejected by the server, the error bubbled up to the UI as is, and the UI could only show one line,
 * "Please review the specific issues and retry after adjusting", yet with no specific issue and no "deselect this turn".
 * The client actually knows which file and which turn, and fills it in here. Transport-type errors (network, 5xx, rate limiting, login) are returned as is.
 */
function attachServerRejectionContext(
  error: unknown,
  context: ConversationShareRejectionContext,
): unknown {
  if (!(error instanceof ConversationShareClientError) || error.code === undefined) return error;
  const rejection = error.details?.rejection;
  // rule is constrained only by ^[a-z][a-z0-9_]*$, so `constructor` and the like are also legal; the table must be looked up by own property, never hitting the prototype chain.
  const ruleCode =
    rejection && Object.hasOwn(ISSUE_CODE_BY_RULE, rejection.rule)
      ? ISSUE_CODE_BY_RULE[rejection.rule]
      : undefined;
  // The current-upload-artifact fallback is used only for file-type rules or a missing/unknown rule. Fix reason: previously it fell back unconditionally,
  // and rejections unrelated to a single file such as preparation_state_invalid and artifact_count_limit were also pinned to the current file,
  // and showed "deselect this turn".
  const uploadingFallback =
    ruleCode === undefined || ISSUE_CODES_REQUIRING_ARTIFACT.has(ruleCode)
      ? context.uploadingArtifactId
      : undefined;
  const artifactId = rejection?.artifact_id ?? uploadingFallback;
  const artifact =
    artifactId === undefined
      ? undefined
      : context.artifacts.find((descriptor) => descriptor.artifact_id === artifactId);
  const row = rejection?.row_index === undefined ? undefined : context.rows?.[rejection.row_index];
  const code =
    ruleCode ??
    (artifact
      ? ARTIFACT_FALLBACK_BY_KIND[error.kind]
      : row
        ? ROW_FALLBACK_BY_KIND[error.kind]
        : undefined);
  if (code === undefined) return error;
  const publicProductTurnId = artifact?.producer_product_turn_id ?? row?.productTurnId;
  const productTurnId =
    publicProductTurnId === undefined
      ? undefined
      : context.localProductTurnIdByPublicId.get(publicProductTurnId);
  const turnOrdinal =
    productTurnId === undefined ? undefined : context.turnOrdinalByProductTurnId.get(productTurnId);
  // When the location required by the copy is missing, keep the single-line hint by error code, and do not generate an issue with a blank placeholder.
  if (ISSUE_CODES_REQUIRING_ARTIFACT.has(code) && (!artifact || turnOrdinal === undefined)) {
    return error;
  }
  if (ISSUE_CODES_REQUIRING_TURN.has(code) && turnOrdinal === undefined) return error;
  const issue: ConversationShareFailureIssue = {
    code,
    scope: artifact ? "artifact" : productTurnId ? "turn" : "conversation",
    phase: context.phase,
    ...(productTurnId === undefined ? {} : { productTurnId }),
    ...(turnOrdinal === undefined ? {} : { turnOrdinal }),
    ...(artifact
      ? {
          artifactDisplayName: artifact.display_name,
          artifactType: artifact.artifact_type,
          extension: artifact.extension,
          mimeType: artifact.mime_type,
        }
      : {}),
    // When the server gives no number, a single-file overrun can still state the "actual value" using the file size known on this side.
    ...(rejection?.actual !== undefined
      ? { actual: rejection.actual }
      : code === "artifact_size_limit" && artifact
        ? { actual: artifact.size_bytes }
        : {}),
    ...(rejection?.limit === undefined ? {} : { limit: rejection.limit }),
  };
  return new ConversationShareServiceError(error.kind, error.message, {
    ...(error.requestId === undefined ? {} : { requestId: error.requestId }),
    ...(error.details?.clientRequestId === undefined
      ? {}
      : { clientRequestId: error.details.clientRequestId }),
    ...(error.status === undefined ? {} : { status: error.status }),
    code: error.code,
    ...(rejection === undefined ? {} : { rejection }),
    issues: [issue],
    cause: error,
  });
}

function throwServiceError(
  kind: ConstructorParameters<typeof ConversationShareServiceError>[0],
  message: string,
): never {
  throw new ConversationShareServiceError(kind, message);
}

function selectRows(
  rows: WireConversationRow[],
  selection: PublishTextConversationInput["selection"],
): { rows: WireConversationRow[]; productTurnIds: string[] } {
  let selectedProductTurnIds: Set<string>;
  if (selection.kind === "all") {
    selectedProductTurnIds = new Set(
      rows
        .filter((row) => row.kind === "turnHeader")
        .map((row) => row.productTurnId)
        .filter((value): value is string => value !== undefined),
    );
  } else if (selection.kind === "productTurns") {
    if (selection.productTurnIds.length === 0) {
      throwServiceError("invalid_selection", "At least one product turn must be selected");
    }
    selectedProductTurnIds = new Set(selection.productTurnIds);
  } else {
    if (selection.rowIds.length === 0) {
      throwServiceError("invalid_selection", "At least one conversation row must be selected");
    }
    const rowsById = new Map(rows.map((row) => [row.rowId, row]));
    selectedProductTurnIds = new Set<string>();
    for (const rowId of new Set(selection.rowIds)) {
      const row = rowsById.get(rowId);
      if (!row?.productTurnId) {
        throwServiceError("invalid_selection", "A selected row no longer exists");
      }
      selectedProductTurnIds.add(row.productTurnId);
    }
  }

  const orderedProductTurnIds: string[] = [];
  const headerCounts = new Map<string, number>();
  for (const row of rows) {
    if (row.kind !== "turnHeader" || !row.productTurnId) continue;
    headerCounts.set(row.productTurnId, (headerCounts.get(row.productTurnId) ?? 0) + 1);
    if (selectedProductTurnIds.has(row.productTurnId)) {
      orderedProductTurnIds.push(row.productTurnId);
    }
  }
  if (
    orderedProductTurnIds.length === 0 ||
    orderedProductTurnIds.length !== selectedProductTurnIds.size ||
    orderedProductTurnIds.some((productTurnId) => headerCounts.get(productTurnId) !== 1)
  ) {
    throwServiceError("invalid_selection", "Selected product turns are incomplete or ambiguous");
  }

  const selectedTurnIds = new Set(
    rows
      .filter(
        (row) =>
          row.kind === "turnHeader" &&
          row.productTurnId !== undefined &&
          selectedProductTurnIds.has(row.productTurnId),
      )
      .map((row) => row.turnId),
  );

  return {
    productTurnIds: orderedProductTurnIds,
    // An old projection may lack productTurnId; as long as turnId falls within a selected turn it must also be kept, so validation rejects explicitly,
    // and a row must not be silently dropped during filtering and an incomplete session published.
    rows: rows.filter(
      (row) =>
        (row.productTurnId !== undefined && selectedProductTurnIds.has(row.productTurnId)) ||
        (row.productTurnId === undefined && selectedTurnIds.has(row.turnId)),
    ),
  };
}

export class ConversationShareService implements IConversationShareService {
  private readonly sparkAgentService: ConversationShareAgentService;
  private readonly client: ConversationShareHttpClient;
  private readonly artifactSource: ConversationShareArtifactSource;
  private readonly confirmPollIntervalMs: number;
  private readonly confirmPollTimeoutMs: number;
  private readonly now: () => number;
  private readonly sleep: (delayMs: number) => Promise<void>;
  private readonly progressEmitters = new Map<string, Emitter<ConversationSharePublishProgress>>();
  private readonly importProgressEmitters = new Map<
    string,
    Emitter<ConversationShareImportProgress>
  >();
  private readonly sparkSessionService?: Pick<
    ISparkSessionService,
    "createSession" | "listSessions"
  >;
  private readonly download: (url: string, init?: { signal?: AbortSignal }) => Promise<Response>;
  private readonly downloadTimeoutMs: number;
  private readonly conversationWorkspaceRoot: string;
  private readonly shareWebUrl: string;
  private readonly importIndexPath: string;
  private readonly logger: ServiceLogger;
  private readonly publishPhases = new Map<string, ConversationSharePublishProgress["phase"]>();
  // The selection stage and the publish stage share the "finally visible card" boundary; publishing still re-stats/reads, but does not re-include
  // candidates that the UI already hid at the selection stage because they were missing.
  //
  // Lifecycle: the desktop host is a long-lived process, and this table used to delete a single entry only when a stat had not settled,
  // growing monotonically with usage time. Now there are two reclamations: publish terminal state cleans by session prefix,
  // and a FIFO cap at set time as a backstop (covering the path where the user abandons sharing midway and never publishes).
  private readonly previewPreflightSnapshots = new Map<
    string,
    ConversationSharePreviewPreflightSnapshot
  >();
  private readonly completedImports = new Map<string, ImportConversationShareResult>();
  private readonly completedImportsByWorkspace = new Map<string, ImportConversationShareResult>();
  private readonly inFlightImports = new Map<string, Promise<ImportConversationShareResult>>();
  private readonly inFlightImportsByWorkspace = new Map<
    string,
    Promise<ImportConversationShareResult>
  >();
  private completedImportsLoaded!: Promise<void>;
  private importIndexWriteChain: Promise<void> = Promise.resolve();

  constructor(options: ConversationShareServiceOptions) {
    this.sparkAgentService = options.sparkAgentService;
    this.client = options.client;
    this.artifactSource = options.artifactSource;
    this.confirmPollIntervalMs = options.confirmPollIntervalMs ?? DEFAULT_CONFIRM_POLL_INTERVAL_MS;
    this.confirmPollTimeoutMs = options.confirmPollTimeoutMs ?? DEFAULT_CONFIRM_POLL_TIMEOUT_MS;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? wait;
    this.sparkSessionService = options.sparkSessionService;
    this.download = options.download ?? ((url, init) => fetch(url, { signal: init?.signal }));
    this.downloadTimeoutMs = options.downloadTimeoutMs ?? DOWNLOAD_TIMEOUT_MS;
    this.conversationWorkspaceRoot =
      options.conversationWorkspaceRoot ?? getConversationWorkspaceDir();
    // The fallback hardcoded the production site https://zcode.z.ai/cn/share, so in the test environment (API base goes through the
    // configured Spark origin) the back link after import still pointed to the production site, and clicking the divider opened a share in another environment.
    // Switched to the same environment resolver as the API base (buildRuntimeSparkApiUrl uses it too), guaranteeing the same environment.
    // Priority unchanged: explicit option > SPARK_CONVERSATION_SHARE_WEB_URL > derived by environment.
    this.shareWebUrl = (
      options.shareWebUrl ??
      process.env.SPARK_CONVERSATION_SHARE_WEB_URL ??
      `${resolveRuntimeSparkEndpointOrigin(process.env)}/cn/share`
    ).replace(/\/+$/u, "");
    this.importIndexPath = join(this.conversationWorkspaceRoot, ".zcode-share-imports.json");
    this.logger = options.logger ?? createServiceLogger("conversation-share");
    this.completedImportsLoaded = this.loadCompletedImportIndex();
    if (this.sparkSessionService) {
      void this.cleanupAbandonedImports().catch(() => undefined);
    }
  }

  getCapabilities() {
    return this.client.getCapabilities();
  }

  /** Writes the precheck snapshot, and when over the cap evicts the oldest entries by insertion order (Map keeps insertion order). */
  private setPreviewPreflightSnapshot(
    key: string,
    snapshot: ConversationSharePreviewPreflightSnapshot,
  ): void {
    // When rewriting the same key, delete first and then insert, so it returns to the end of the insertion order, making eviction truly "least recently updated".
    this.previewPreflightSnapshots.delete(key);
    this.previewPreflightSnapshots.set(key, snapshot);
    while (this.previewPreflightSnapshots.size > PREVIEW_PREFLIGHT_SNAPSHOT_MAX_ENTRIES) {
      const oldestKey = this.previewPreflightSnapshots.keys().next().value;
      if (oldestKey === undefined) break;
      this.previewPreflightSnapshots.delete(oldestKey);
    }
  }

  /** After sharing ends, reclaims all precheck snapshots of that workspace+session. */
  private clearPreviewPreflightSnapshots(
    input: Pick<
      PublishTextConversationInput | ConversationSharePreflightInput,
      "workspacePath" | "workspaceIdentity" | "remoteSessionId" | "sessionId"
    >,
  ): void {
    const prefix = previewPreflightKey(input, "");
    for (const key of this.previewPreflightSnapshots.keys()) {
      if (key.startsWith(prefix)) this.previewPreflightSnapshots.delete(key);
    }
  }

  async preflight(
    input: ConversationSharePreflightInput,
  ): Promise<ConversationSharePreflightResult> {
    try {
      return await this.preflightWithAgent(input, this.sparkAgentService);
    } catch (error) {
      throw normalizeConversationShareConnectionError(error);
    }
  }

  private async preflightWithAgent(
    input: ConversationSharePreflightInput,
    agentService: ConversationShareAgentService,
  ): Promise<ConversationSharePreflightResult> {
    const capabilities = await this.client.getCapabilities();
    const supportedArtifactTypes = allowedArtifactSummaries(capabilities);
    const ttlOptions = resolveConversationShareTtlOptions(capabilities);
    const conversation = await this.loadAllRows(input, agentService);
    const blockingIssues: ConversationShareFailureIssue[] = [];
    const skippableWarnings: ConversationShareFailureIssue[] = [];
    const deferredIssues: ConversationShareFailureIssue[] = [];

    let selected: { rows: WireConversationRow[]; productTurnIds: string[] };
    try {
      selected = selectRows(conversation.rows, input.selection);
    } catch (error) {
      if (error instanceof ConversationShareServiceError) {
        blockingIssues.push({
          code: "invalid_selection",
          scope: "conversation",
        });
      } else {
        throw error;
      }
      return {
        revision: conversation.revision,
        logEpoch: conversation.logEpoch,
        capabilitiesFingerprint: capabilitiesFingerprint(capabilities),
        blockingIssues,
        skippableWarnings,
        deferredIssues,
        supportedArtifactTypes,
        ...(ttlOptions ? { ttlOptions } : {}),
        turnResults: [],
      };
    }

    const inlineImages = materializeConversationShareInlineImages(
      removeIndependentArtifactRows(sanitizeUnsupportedShareStructures(selected.rows)),
      capabilities,
      turnOrdinalByProductTurn(conversation.rows),
    );
    const artifactSanitized = sanitizeUnsupportedShareArtifacts(
      inlineImages.rows,
      capabilities,
      conversation.rows,
    );
    const workflowSnapshot = await collectConversationShareWorkflowSnapshot({
      agent: agentService,
      input,
      rows: artifactSanitized.rows,
      allRows: conversation.rows,
      capabilities,
      capturedAt: this.now(),
      preflight: true,
    });
    if (!supportsConversationShareContent(capabilities, "tool-presentation")) {
      for (const row of selected.rows) {
        if (
          row.kind === "toolCall" &&
          (projectShareToolDisplay(row.output?.display) || row.display?.kind === "node_repl_images")
        )
          inlineImages.warnings.push({
            code: "content_unavailable",
            scope: "turn",
            productTurnId: row.productTurnId,
            rowId: row.rowId,
          });
      }
    }
    const selectedRows = workflowSnapshot.rows;
    const contentWarnings: ConversationShareFailureIssue[] = workflowSnapshot.drafts.flatMap(
      (draft) =>
        draft.payload.unavailable ||
        draft.payload.artifacts.some((artifact) => artifact.unavailable) ||
        !supportsConversationShareContent(capabilities)
          ? [
              {
                code: "content_unavailable",
                scope: "turn",
                productTurnId: draft.productTurnId,
                turnOrdinal: turnOrdinalByProductTurn(conversation.rows).get(draft.productTurnId),
              },
            ]
          : [],
    );
    skippableWarnings.push(
      ...inlineImages.warnings,
      ...artifactSanitized.warnings,
      ...contentWarnings,
    );
    blockingIssues.push(...collectShareStructureIssues(selectedRows, conversation.rows));
    let hasShareableContent = selectedRows.some((row) => {
      if (row.kind === "turnHeader" || row.kind === "timelineMarker") return false;
      if (row.kind === "assistantText" || row.kind === "reasoning")
        return row.text.trim().length > 0;
      if (row.kind === "userInput") return row.text.trim().length > 0;
      if (row.kind === "toolCall") {
        return Boolean(
          row.inputText?.trim() || row.output?.text?.trim() || row.error?.message?.trim(),
        );
      }
      return true;
    });

    const turnOrdinalByProductTurnId = turnOrdinalByProductTurn(conversation.rows);
    // The count and total size of files the precheck determines will be uploaded (user attachments, inline images, visible preview files).
    // Fix reason: previously the count/total-size limits were checked only for inline images, and attachments and preview files were counted together only at publish time,
    // so the user failed only after clicking generate. Workflow resources have a separate budget at publish and are not counted here, so this can only undercount, never wrongly block.
    //
    // The count and total size are a function of the "currently selected turns", not a property of any single turn. Fix reason: previously the over-limit item of this batch's total
    // was attached to every turn without a location, and after the UI cached by turn, canceling a turn did not re-precheck, so the old over-limit item kept blocking generation;
    // when ticking turn by turn, each batch counted only the newly added turn and never exceeded the limit. Now "dedup key -> byte count" is recorded per turn, and the UI aggregates by the current
    // selection (same as rowBudget). The dedup key matches the publish definition, and the same preview file referenced across turns is counted only once.
    const artifactBudgetByTurn = new Map<string, Map<string, number>>();
    const addArtifactBudgetItem = (
      productTurnId: string | undefined,
      rawKey: string,
      bytes: number,
    ) => {
      if (!productTurnId) return;
      const items = artifactBudgetByTurn.get(productTurnId) ?? new Map<string, number>();
      // key is used only for dedup; take a digest, and do not bring local paths into the UI cache.
      items.set(createHash("sha256").update(rawKey).digest("hex").slice(0, 24), bytes);
      artifactBudgetByTurn.set(productTurnId, items);
    };
    // First collect all attachments that need stat, then run with bounded concurrency, and finally classify in the original order.
    // Split into two passes to get the remote concurrency benefit while keeping the order in which issues are produced consistent with the serial implementation.
    const attachmentChecks: {
      row: Extract<WireConversationRow, { kind: "userInput" }> & {
        entityId: string;
      };
      attachmentIndex: number;
      attachment: NonNullable<
        Extract<WireConversationRow, { kind: "userInput" }>["attachments"]
      >[number];
      allowed: ReturnType<typeof matchShareFileArtifact>;
      baseIssue: Omit<ConversationShareFailureIssue, "code">;
    }[] = [];
    for (const row of selectedRows) {
      if (row.kind !== "userInput" || !row.attachments) continue;
      for (const [attachmentIndex, attachment] of row.attachments.entries()) {
        const extension = shareFileExtension(attachment.fileName);
        const mimeType = normalizeShareMimeType(attachment.mime);
        const allowed = matchShareFileArtifact(capabilities, attachment.fileName, attachment.mime);
        const baseIssue = {
          scope: "artifact" as const,
          rowId: row.rowId,
          ...(row.productTurnId && turnOrdinalByProductTurnId.has(row.productTurnId)
            ? { turnOrdinal: turnOrdinalByProductTurnId.get(row.productTurnId) }
            : {}),
          ...(row.productTurnId ? { productTurnId: row.productTurnId } : {}),
          artifactDisplayName: attachmentDisplayName(attachment.fileName),
          ...(extension ? { extension } : {}),
          mimeType,
          ...(allowed
            ? { artifactType: allowed.artifactType }
            : { artifactType: extension ?? "unknown" }),
          allowedArtifacts: supportedArtifactTypes,
        } satisfies Partial<ConversationShareFailureIssue>;
        if (!row.entityId) {
          blockingIssues.push({
            code: "input_attachment",
            scope: "artifact",
            rowId: row.rowId,
            ...(baseIssue.turnOrdinal === undefined ? {} : { turnOrdinal: baseIssue.turnOrdinal }),
            ...(baseIssue.productTurnId === undefined
              ? {}
              : { productTurnId: baseIssue.productTurnId }),
            artifactDisplayName: attachmentDisplayName(attachment.fileName),
          });
          continue;
        }
        attachmentChecks.push({
          row: { ...row, entityId: row.entityId },
          attachmentIndex,
          attachment,
          allowed,
          baseIssue,
        });
      }
    }
    const attachmentStats = await mapWithConcurrency(
      attachmentChecks,
      SHARE_PREFLIGHT_STAT_CONCURRENCY,
      (check) =>
        settle(() =>
          agentService.conversationAttachmentStatV4({
            workspacePath: input.workspacePath,
            ...(input.workspaceIdentity ? { workspaceIdentity: input.workspaceIdentity } : {}),
            ...(input.remoteSessionId ? { remoteSessionId: input.remoteSessionId } : {}),
            sessionId: input.sessionId,
            target: { rowId: check.row.rowId, entityId: check.row.entityId },
            attachmentIndex: check.attachmentIndex,
            ref: check.attachment.ref,
          }),
        ),
    );
    for (const [checkIndex, check] of attachmentChecks.entries()) {
      const { row, attachment, allowed, baseIssue } = check;
      const settled = attachmentStats[checkIndex]!;
      if (settled.ok) {
        const stat = settled.value;
        if (!allowed) {
          // Even if the type is unsupported, the selection-stage existence check must be completed first; only an existing attachment shows
          // artifact_type_not_allowed, avoiding misreporting an already cleaned-up attachment as a capability problem.
          //
          // The type decision must come before the size decision: an unsupported type is never uploaded at all, and its size
          // has nothing to do with sharing. The reverse would escalate "format not supported (skippable)" into "size over limit (blocking)",
          // and the user would be blocked by an error that even compression cannot solve.
          skippableWarnings.push({
            code: "artifact_type_not_allowed",
            ...baseIssue,
          });
        } else if (stat.totalBytes > capabilities.max_artifact_bytes) {
          blockingIssues.push({
            code: "artifact_size_limit",
            ...baseIssue,
            actual: stat.totalBytes,
            limit: capabilities.max_artifact_bytes,
          });
        } else if (attachment.bytes > 0 && stat.totalBytes !== attachment.bytes) {
          skippableWarnings.push({
            code: "artifact_changed",
            ...baseIssue,
            availability: "changed",
          });
        } else {
          hasShareableContent = true;
          // The same definition as the publish stage's sourceRef (input:<rowId>:<index>): each attachment is uploaded separately.
          addArtifactBudgetItem(
            row.productTurnId,
            `input:${row.rowId}:${check.attachmentIndex}`,
            stat.totalBytes,
          );
        }
      } else {
        const error = settled.error;
        if (isAttachmentAuthorizationError(error)) {
          blockingIssues.push({
            code: "artifact_protocol_not_ready",
            scope: "artifact",
            rowId: row.rowId,
            ...(baseIssue.turnOrdinal === undefined ? {} : { turnOrdinal: baseIssue.turnOrdinal }),
            ...(baseIssue.productTurnId === undefined
              ? {}
              : { productTurnId: baseIssue.productTurnId }),
            artifactDisplayName: attachmentDisplayName(attachment.fileName),
          });
        } else if (isAttachmentTooLargeError(error)) {
          // When an attachment is so large that even stat cannot express it, it is still the definite block of "known capacity overrun",
          // and must never be degraded to deferred -- that would let the publish quietly drop this attachment.
          blockingIssues.push({
            code: "artifact_size_limit",
            ...baseIssue,
            limit: capabilities.max_artifact_bytes,
          });
        } else if (isDefiniteMissingAttachment(error)) {
          skippableWarnings.push({
            code: "input_attachment_unavailable",
            ...baseIssue,
            availability: "not_found",
          });
        } else {
          hasShareableContent = true;
          deferredIssues.push({
            code: "artifact_read_failed",
            ...baseIssue,
            availability: "unknown",
          });
        }
      }
    }

    if (!hasShareableContent) {
      blockingIssues.push({
        code: "no_shareable_content",
        scope: "conversation",
      });
    }

    if (blockingIssues.length > 0) {
      const sanitizedBlockingIssues = sanitizeConversationShareIssues(blockingIssues);
      const sanitizedWarnings = sanitizeConversationShareIssues(skippableWarnings);
      const sanitizedDeferred = sanitizeConversationShareIssues(deferredIssues);
      return {
        revision: conversation.revision,
        logEpoch: conversation.logEpoch,
        capabilitiesFingerprint: capabilitiesFingerprint(capabilities),
        blockingIssues: sanitizedBlockingIssues.issues,
        skippableWarnings: sanitizedWarnings.issues,
        deferredIssues: sanitizedDeferred.issues,
        supportedArtifactTypes,
        ...(ttlOptions ? { ttlOptions } : {}),
        turnResults: buildTurnPreflightResults(
          selected.productTurnIds,
          turnOrdinalByProductTurnId,
          sanitizedBlockingIssues.issues,
          sanitizedWarnings.issues,
          sanitizedDeferred.issues,
        ),
      };
    }

    const registeredProjection = buildConversationSharePublicProjection({
      rows: selectedRows,
      selectedProductTurnIds: selected.productTurnIds,
      toolPresentation: supportsConversationShareContent(capabilities, "tool-presentation"),
      toolImages: inlineImages.toolImages,
      sourceRows: conversation.rows,
    });
    if (registeredProjection.rows.length > capabilities.max_rows) {
      blockingIssues.push({
        code: "rows_limit",
        scope: "conversation",
        actual: registeredProjection.rows.length,
        limit: capabilities.max_rows,
      });
    }
    const manifestIssues = this.collectArtifactManifestIssues(
      capabilities,
      registeredProjection.artifacts,
    ).map((issue) => {
      // A capacity problem of an inline image must carry the turn location, otherwise splitting the turn cache would miss the file-level block.
      const row = selectedRows.find(
        (candidate) =>
          candidate.kind === "artifact" && candidate.displayName === issue.artifactDisplayName,
      );
      return row
        ? {
            ...issue,
            rowId: row.rowId,
            productTurnId: row.productTurnId,
            turnOrdinal: rowTurnOrdinal(row, turnOrdinalByProductTurnId),
          }
        : issue;
    });
    blockingIssues.push(
      ...manifestIssues.filter(
        (issue) =>
          issue.code !== "artifact_type_not_allowed" &&
          issue.code !== "artifact_count_limit" &&
          issue.code !== "artifact_total_size_limit",
      ),
    );
    // The public projection assigns public turn IDs in the order of selected.productTurnIds, and the two sets of indexes correspond one to one.
    const localProductTurnIdByPublicId = new Map(
      registeredProjection.selectedProductTurnIds.map((publicId, index) => [
        publicId,
        selected.productTurnIds[index]!,
      ]),
    );
    for (const artifact of registeredProjection.artifacts) {
      addArtifactBudgetItem(
        localProductTurnIdByPublicId.get(artifact.descriptor.producer_product_turn_id),
        `registered:${artifact.sourceRef}`,
        artifact.descriptor.size_bytes,
      );
    }
    skippableWarnings.push(
      ...manifestIssues.filter((issue) => issue.code === "artifact_type_not_allowed"),
    );

    const headersByProductTurnId = new Map<
      string,
      Extract<WireConversationRow, { kind: "turnHeader" }>
    >();
    const assistantTextByProductTurnId = new Map<string, string[]>();
    for (const row of selectedRows) {
      if (row.kind === "turnHeader" && row.productTurnId) {
        headersByProductTurnId.set(row.productTurnId, row);
      }
      if (row.kind === "assistantText" && row.productTurnId && !isWorkflowShareFallbackRow(row)) {
        const texts = assistantTextByProductTurnId.get(row.productTurnId) ?? [];
        texts.push(row.text);
        assistantTextByProductTurnId.set(row.productTurnId, texts);
      }
    }

    for (const [productTurnId, textParts] of assistantTextByProductTurnId) {
      const header = headersByProductTurnId.get(productTurnId);
      if (!header) continue;
      const assistantText = textParts.join("\n\n");
      const references = extractConversationPreviewFileReferences(
        assistantText,
        input.workspacePath,
      );
      const needsFileChanges = references.some(
        (reference) => reference.kind === "markdown" || reference.kind === "html",
      );
      let fileChanges: Array<{ path: string; state: "active" | "reverted" }> | undefined;
      if (needsFileChanges && header.fileChanges?.state !== "reverted") {
        if (!header.entityId) {
          deferredIssues.push({
            code: "artifact_read_failed",
            scope: "artifact",
            rowId: header.rowId,
            turnOrdinal: turnOrdinalByProductTurnId.get(productTurnId),
            productTurnId,
            availability: "unknown",
          });
          continue;
        }
        const result = await agentService.conversationFileChangesV4({
          workspacePath: input.workspacePath,
          ...(input.workspaceIdentity ? { workspaceIdentity: input.workspaceIdentity } : {}),
          ...(input.remoteSessionId ? { remoteSessionId: input.remoteSessionId } : {}),
          sessionId: input.sessionId,
          target: { rowId: header.rowId, entityId: header.entityId },
          baseRevision: conversation.revision,
          baseLogEpoch: conversation.logEpoch,
        });
        fileChanges = result.items.map((item) => ({
          path: item.path,
          state: result.state === "reverted" ? ("reverted" as const) : ("active" as const),
        }));
      }

      const candidates = buildConversationPreviewArtifactCandidates({
        assistantText,
        productTurnId,
        workspacePath: input.workspacePath,
        fileChanges,
      });
      const visibleCandidates: ConversationPreviewArtifactCandidate[] = [];
      const visibleCandidateStats = new Map<string, { size: number; canonicalPath: string }>();
      const previewCanonicalPaths = new Set<string>();
      let previewStatSettled = this.artifactSource.stat !== undefined;
      // stat is issued concurrently while the judgment still proceeds in the original candidate order: dedup and the visible-card cap both depend on order,
      // and every stat under a remote workspace is a round trip.
      const artifactSourceStat = this.artifactSource.stat;
      const candidateStats = artifactSourceStat
        ? await mapWithConcurrency(candidates, SHARE_PREFLIGHT_STAT_CONCURRENCY, (candidate) =>
            settle(() =>
              artifactSourceStat({
                workspacePath: input.workspacePath,
                ref: candidate.sourceRef,
              }),
            ),
          )
        : [];
      for (const [candidateIndex, candidate] of candidates.entries()) {
        const issue = {
          scope: "artifact" as const,
          rowId: header.rowId,
          turnOrdinal: turnOrdinalByProductTurnId.get(productTurnId),
          productTurnId,
          artifactDisplayName: candidate.displayName,
          artifactType: candidate.artifactType,
          extension: shareFileExtension(candidate.displayName),
          mimeType: candidate.mimeType,
          allowedArtifacts: supportedArtifactTypes,
        } satisfies Omit<ConversationShareFailureIssue, "code">;

        // First check all paths within the candidate cap, then take the UI's same visible-card cap from the existing paths.
        // This way the existence check of later candidates is not missed just because the earlier few files exist.
        const settled = candidateStats[candidateIndex];
        if (!settled) {
          previewStatSettled = false;
          deferredIssues.push({
            code: "artifact_read_failed",
            ...issue,
            availability: "unknown",
          });
          continue;
        }
        if (settled.ok) {
          if (previewCanonicalPaths.has(settled.value.canonicalPath)) continue;
          previewCanonicalPaths.add(settled.value.canonicalPath);
        } else {
          if (isMissingArtifactReadError(settled.error)) {
            // When an Assistant preview file no longer exists, the UI does not show that card either, so no Share warning is produced.
            continue;
          }
          previewStatSettled = false;
          deferredIssues.push({
            code: "artifact_read_failed",
            ...issue,
            availability: "unknown",
          });
          continue;
        }
        if (visibleCandidates.length < CONVERSATION_PREVIEW_CARD_VISIBLE_LIMIT) {
          visibleCandidates.push(candidate);
          visibleCandidateStats.set(candidate.sourceRef, settled.value);
        }
      }

      for (const candidate of visibleCandidates) {
        const issue = {
          scope: "artifact" as const,
          rowId: header.rowId,
          turnOrdinal: turnOrdinalByProductTurnId.get(productTurnId),
          productTurnId,
          artifactDisplayName: candidate.displayName,
          artifactType: candidate.artifactType,
          extension: shareFileExtension(candidate.displayName),
          mimeType: candidate.mimeType,
          allowedArtifacts: supportedArtifactTypes,
        } satisfies Omit<ConversationShareFailureIssue, "code">;
        // The same decision as the publish stage: match by the extension of sourceRef, and video/audio do not enter the uploadable manifest.
        const allowed = matchAllowedArtifact(capabilities, candidate);
        const candidateStat = visibleCandidateStats.get(candidate.sourceRef);
        if (!allowed) {
          skippableWarnings.push({ code: "artifact_type_not_allowed", ...issue });
          continue;
        }
        // Within a turn, dedup is already done by real path. When the same file is referenced across turns, judge in every turn: canceling only one turn still lets publishing read it;
        // the count/total size are aggregated in the UI by the canonical-path dedup key, counting a cross-turn file only once.
        if (!candidateStat) continue;
        if (candidateStat.size > capabilities.max_artifact_bytes) {
          // Fix reason: the precheck only checked whether the preview file exists and its type, not the size; an over-limit file would only be
          // a limit_exceeded with no file information would fail the whole publish. stat already gives the size, so here it is reported early as the same
          // definite block as for user attachments, naming the file and the limit.
          blockingIssues.push({
            code: "artifact_size_limit",
            ...issue,
            actual: candidateStat.size,
            limit: capabilities.max_artifact_bytes,
          });
          continue;
        }
        addArtifactBudgetItem(
          productTurnId,
          `preview:${candidateStat.canonicalPath}`,
          candidateStat.size,
        );
      }
      const snapshotKey = previewPreflightKey(input, productTurnId);
      if (previewStatSettled) {
        this.setPreviewPreflightSnapshot(snapshotKey, {
          revision: conversation.revision,
          logEpoch: conversation.logEpoch,
          capabilitiesFingerprint: capabilitiesFingerprint(capabilities),
          candidateFingerprint: getConversationSharePreviewCandidateFingerprint(candidates),
          visibleSourceRefs: visibleCandidates.map((candidate) => candidate.sourceRef),
        });
      } else {
        this.previewPreflightSnapshots.delete(snapshotKey);
      }
    }

    // The whole-batch total is used only for the top-level result (old UI and the degradation when turnResults is missing); per-turn results do not carry these two items,
    // and the UI recomputes them from artifactBudget by the current selection.
    const batchArtifactItems = new Map(
      [...artifactBudgetByTurn.values()].flatMap((items) => [...items]),
    );
    const batchArtifactBytes = [...batchArtifactItems.values()].reduce(
      (total, bytes) => total + bytes,
      0,
    );
    if (batchArtifactItems.size > capabilities.max_artifact_count) {
      blockingIssues.push({
        code: "artifact_count_limit",
        scope: "conversation",
        actual: batchArtifactItems.size,
        limit: capabilities.max_artifact_count,
      });
    }
    if (batchArtifactBytes > capabilities.max_total_artifact_bytes) {
      blockingIssues.push({
        code: "artifact_total_size_limit",
        scope: "conversation",
        actual: batchArtifactBytes,
        limit: capabilities.max_total_artifact_bytes,
      });
    }

    const sanitizedBlockingIssues = sanitizeConversationShareIssues(blockingIssues);
    const sanitizedWarnings = sanitizeConversationShareIssues(skippableWarnings);
    const sanitizedDeferred = sanitizeConversationShareIssues(deferredIssues);
    return {
      revision: conversation.revision,
      logEpoch: conversation.logEpoch,
      capabilitiesFingerprint: capabilitiesFingerprint(capabilities),
      blockingIssues: sanitizedBlockingIssues.issues,
      skippableWarnings: sanitizedWarnings.issues,
      deferredIssues: sanitizedDeferred.issues,
      supportedArtifactTypes,
      ...(ttlOptions ? { ttlOptions } : {}),
      turnResults: buildTurnPreflightResults(
        selected.productTurnIds,
        turnOrdinalByProductTurnId,
        sanitizedBlockingIssues.issues.filter(
          (issue) =>
            issue.code !== "artifact_count_limit" && issue.code !== "artifact_total_size_limit",
        ),
        sanitizedWarnings.issues,
        sanitizedDeferred.issues,
      ).map((result) => ({
        ...result,
        rowBudget: {
          count: registeredProjection.rows.filter(
            (row) =>
              row.productTurnId ===
              registeredProjection.selectedProductTurnIds[
                selected.productTurnIds.indexOf(result.productTurnId)
              ],
          ).length,
          limit: capabilities.max_rows,
        },
        artifactBudget: {
          items: [...(artifactBudgetByTurn.get(result.productTurnId) ?? [])].map(
            ([key, bytes]) => ({ key, bytes }),
          ),
          countLimit: capabilities.max_artifact_count,
          bytesLimit: capabilities.max_total_artifact_bytes,
        },
      })),
    };
  }

  getPreview(shareCode: string) {
    return this.client.getPreview(shareCode);
  }

  getContinuation(input: { shareCode: string; clientRequestId: string }) {
    return this.client.getContinuation(input.shareCode, {
      schema_version: 1,
      client_request_id: input.clientRequestId,
    });
  }

  listManagedShares(input: { cursor?: string }) {
    return this.client.listManagedShares(input.cursor);
  }

  revokeManagedShare(shareId: string) {
    return this.client.revokeManagedShare(shareId);
  }

  restoreManagedShare(shareId: string) {
    return this.client.restoreManagedShare(shareId);
  }

  deleteManagedShare(shareId: string) {
    return this.client.deleteManagedShare(shareId);
  }

  /** Internal facade of the Host attachment: reuses the same business service, replacing only the trusted Agent scope of V4 Rows/File queries. */
  [conversationShareConnectionScopeFactory](
    agentService: ConversationShareAgentService,
  ): IConversationShareService {
    return {
      getCapabilities: () => this.getCapabilities(),
      preflight: async (input) => {
        try {
          return await this.preflightWithAgent(input, agentService);
        } catch (error) {
          throw normalizeConversationShareConnectionError(error);
        }
      },
      publish: (input, operationId) => this.publishWithAgent(input, operationId, agentService),
      onDynamicPublishProgress: (operationId) => this.onDynamicPublishProgress(operationId),
      importShare: (input, operationId) => this.importShare(input, operationId),
      onDynamicImportProgress: (operationId) => this.onDynamicImportProgress(operationId),
      getImportedConversation: (input) => this.getImportedConversation(input),
      getPreview: (shareCode) => this.getPreview(shareCode),
      getContinuation: (input) => this.getContinuation(input),
      listManagedShares: (input) => this.listManagedShares(input),
      revokeManagedShare: (shareId) => this.revokeManagedShare(shareId),
      restoreManagedShare: (shareId) => this.restoreManagedShare(shareId),
      deleteManagedShare: (shareId) => this.deleteManagedShare(shareId),
    };
  }

  onDynamicPublishProgress(operationId: string) {
    return this.getProgressEmitter(operationId).event;
  }

  onDynamicImportProgress(operationId: string) {
    return this.getImportProgressEmitter(operationId).event;
  }

  /**
   * Downloads the bytes of a single artifact: with a per-request timeout (including reading the body) and a Content-Length precheck.
   *
   * The download fallback must not be a bare fetch (no AbortSignal), and the size/SHA-256 check must not run only
   * after arrayBuffer() -- a hung connection would leave the import stuck in the downloading stage forever (undici's default
   * ~300s fallback, which feels like a freeze); tampered storage could also make the client read an oversized payload fully into memory
   * before finding the mismatch. A timeout counts as a network failure; when the declared Content-Length exceeds the manifest's size_bytes,
   * judge integrity failure directly before reading the body and abort the connection -- putting the integrity check after an unbounded download only guarantees
   * correctness and does not protect client resources.
   */
  private async downloadArtifactBytes(
    artifact: ConversationShareContinuation["artifacts"][number],
  ): Promise<{ bytes: Uint8Array; responseMimeType?: string }> {
    const artifactIssue = (
      code: ConversationShareFailureIssue["code"],
      extra?: { actual?: number; limit?: number },
    ): ConversationShareFailureIssue => ({
      code,
      scope: "artifact",
      artifactDisplayName: artifact.display_name,
      artifactType: artifact.artifact_type,
      extension: artifact.extension,
      mimeType: artifact.mime_type,
      phase: "downloading",
      ...(extra?.actual === undefined ? {} : { actual: extra.actual }),
      ...(extra?.limit === undefined ? {} : { limit: extra.limit }),
    });
    const controller = new AbortController();
    const abortTimer = setTimeout(() => controller.abort(), this.downloadTimeoutMs);
    try {
      const response = await this.download(artifact.download_url, { signal: controller.signal });
      if (!response.ok) {
        throw new ConversationShareServiceError(
          "network",
          "Conversation artifact download failed",
          { issues: [artifactIssue("unknown")] },
        );
      }
      const declaredBytes = Number(response.headers.get("content-length"));
      if (Number.isFinite(declaredBytes) && declaredBytes > artifact.size_bytes) {
        // The body is already certain not to pass validation: abort the connection first and then throw, so an oversized response is not read into memory.
        controller.abort();
        throw new ConversationShareServiceError(
          "invalid_contract",
          "Conversation artifact integrity check failed",
          {
            issues: [
              artifactIssue("artifact_changed", {
                actual: declaredBytes,
                limit: artifact.size_bytes,
              }),
            ],
          },
        );
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      const responseMimeType = response.headers.get("content-type")?.split(";", 1)[0]?.trim();
      return { bytes, responseMimeType };
    } catch (error) {
      if (controller.signal.aborted && !(error instanceof ConversationShareServiceError)) {
        throw new ConversationShareServiceError(
          "network",
          "Conversation artifact download timed out",
          {
            issues: [artifactIssue("unknown")],
          },
        );
      }
      throw error;
    } finally {
      clearTimeout(abortTimer);
    }
  }

  async importShare(
    input: ImportConversationShareInput,
    operationId: string,
  ): Promise<ImportConversationShareResult> {
    await this.completedImportsLoaded;
    const workspaceKey = workspaceKeyOf(input.targetWorkspacePath, input.targetWorkspaceIdentity);
    const workspaceKeyedShare = importDedupeKey(input.shareCode, workspaceKey);
    const key = `${workspaceKeyedShare}\u0000${input.clientRequestId}`;
    const completed =
      this.completedImports.get(key) ?? this.completedImportsByWorkspace.get(workspaceKeyedShare);
    if (completed) {
      this.logger.info(undefined, "conversation share import reused", {
        operationId,
        phase: "complete",
      });
      return { ...completed, reused: true };
    }
    const inFlight =
      this.inFlightImports.get(key) ?? this.inFlightImportsByWorkspace.get(workspaceKeyedShare);
    if (inFlight) {
      return inFlight;
    }
    const promise = this.importShareInternal(input, operationId)
      .then((result) => {
        this.completedImports.set(key, result);
        this.completedImportsByWorkspace.set(workspaceKeyedShare, result);
        return this.persistCompletedImportIndex()
          .catch(() => undefined)
          .then(() => result);
      })
      .finally(() => {
        this.inFlightImports.delete(key);
      });
    this.inFlightImports.set(key, promise);
    this.inFlightImportsByWorkspace.set(workspaceKeyedShare, promise);
    void promise.then(
      () => {
        if (this.inFlightImportsByWorkspace.get(workspaceKeyedShare) === promise) {
          this.inFlightImportsByWorkspace.delete(workspaceKeyedShare);
        }
      },
      () => {
        if (this.inFlightImportsByWorkspace.get(workspaceKeyedShare) === promise) {
          this.inFlightImportsByWorkspace.delete(workspaceKeyedShare);
        }
      },
    );
    return promise;
  }

  private async importShareInternal(
    input: ImportConversationShareInput,
    operationId: string,
  ): Promise<ImportConversationShareResult> {
    if (!this.sparkSessionService) {
      throwServiceError("feature_disabled", "Conversation share import is unavailable");
    }
    // The two digests were already re-verified in ConversationShareHttpClient.getContinuation against the values the server sent as is.
    // They must not be recomputed here from the parse output: zod strips unknown fields by default, and then a publisher adding one optional field would make
    // all old clients compute different hashes, misreporting a purely additive evolution as "share file verification failed".
    const continuation = await this.getContinuation(input);

    const remoteTarget =
      input.targetWorkspaceKind === "remote" || Boolean(input.targetWorkspaceIdentity);
    const workspacePath =
      input.targetWorkspacePath && !remoteTarget
        ? input.targetWorkspacePath
        : this.conversationWorkspaceRoot;
    const workspaceIdentity =
      input.targetWorkspaceIdentity && !remoteTarget ? input.targetWorkspaceIdentity : undefined;
    const shareRoot = join(workspacePath, ".zcode-share");
    const importRoot = join(shareRoot, sanitizeFileSegment(continuation.share.share_id));
    const markerPath = join(importRoot, ".zcode-share-import.json");
    const stagingPath = join(importRoot, ".share-import-staging");
    const finalArtifactsPath = join(importRoot, "shared-artifacts");
    const conversationPath = join(importRoot, "shared-conversation.json");
    const importId = randomUUID();
    const contextId = `shared-context-${randomUUID()}`;
    const sessionId = `share-import-${randomUUID()}`;
    // This URL goes into the persisted provenance and the sharedContextImport snapshot, and
    // sharedContextImportV2StateSchema accepts only the canonical /cn/share/<code>; a durable record also should not
    // store a value that varies with the UI language (if the user switches language later, what was stored would be wrong). Localization is done only at display time.
    const shareUrl = `${this.shareWebUrl}/${encodeURIComponent(input.shareCode)}`;
    await mkdir(shareRoot, { recursive: true });
    try {
      const existingMarker = JSON.parse(await readFile(markerPath, "utf8")) as Record<
        string,
        unknown
      >;
      if (
        existingMarker.shareCode === input.shareCode &&
        typeof existingMarker.sessionId === "string" &&
        existingMarker.sessionId.startsWith("share-import-")
      ) {
        const sessions = await this.sparkSessionService.listSessions({ workspacePath, limit: 100 });
        const existingSession = sessions.find(
          (item) => item.sessionId === existingMarker.sessionId,
        );
        if (
          existingSession &&
          typeof existingMarker.contextId === "string" &&
          typeof existingMarker.shareUrl === "string"
        ) {
          return {
            workspacePath,
            ...(workspaceIdentity ? { workspaceIdentity } : {}),
            sessionId: existingSession.sessionId,
            contextId: existingMarker.contextId,
            shareUrl: existingMarker.shareUrl,
            title: existingSession.title,
            reused: true,
          };
        }
        await rm(importRoot, { recursive: true, force: true });
      }
    } catch {
      // When there is no marker or the marker is incomplete, continue creating; directories not belonging to this share are never deleted.
    }
    // The semantics are "whether importRoot may still be deleted on failure", not "I created it": once the session is committed
    // it must be disarmed (see below after createSession).
    let importRootCleanupArmed = false;
    try {
      await mkdir(importRoot);
      importRootCleanupArmed = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        throwServiceError("unknown", "Conversation share import is already in progress");
      }
      throw error;
    }
    try {
      await writeFile(
        markerPath,
        JSON.stringify({
          importId,
          shareCode: input.shareCode,
          clientRequestId: input.clientRequestId,
          sessionId,
          shareId: continuation.share.share_id,
          contextId,
          shareUrl,
          workspaceKey: workspaceKeyOf(workspacePath, workspaceIdentity),
          phase: "preparing",
          createdAt: this.now(),
        }),
        "utf8",
      );
    } catch (error) {
      await rm(importRoot, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
    try {
      await mkdir(stagingPath);
      const installedArtifacts: Array<{
        artifactId: string;
        workspaceRelativePath: string;
        displayName: string;
        mimeType: string;
        sha256: string;
      }> = [];
      const usedNames = new Set<string>();
      let completedArtifacts = 0;
      this.reportImportProgress(operationId, "downloading", 0, continuation.artifacts.length);
      await writeFile(
        markerPath,
        JSON.stringify({
          importId,
          shareCode: input.shareCode,
          clientRequestId: input.clientRequestId,
          sessionId,
          shareId: continuation.share.share_id,
          contextId,
          shareUrl,
          workspaceKey: workspaceKeyOf(workspacePath, workspaceIdentity),
          phase: "downloading",
          createdAt: this.now(),
        }),
        "utf8",
      );
      for (const artifact of continuation.artifacts) {
        const typeIssue = (code: ConversationShareFailureIssue["code"]) => ({
          code,
          scope: "artifact" as const,
          artifactDisplayName: artifact.display_name,
          artifactType: artifact.artifact_type,
          extension: artifact.extension,
          mimeType: artifact.mime_type,
          phase: "downloading" as const,
        });
        // The manifest is provided by the publisher and the server only lets through by declared fields; the persisted type must be decided by this side's allowlist.
        const extension = importableArtifactExtension(artifact);
        if (!extension) {
          throw new ConversationShareServiceError(
            "invalid_contract",
            "Conversation artifact type is not importable",
            { issues: [typeIssue("artifact_type_not_allowed")] },
          );
        }
        const { bytes, responseMimeType } = await this.downloadArtifactBytes(artifact);
        const sha256 = createHash("sha256").update(bytes).digest("hex");
        if (bytes.byteLength !== artifact.size_bytes || sha256 !== artifact.sha256) {
          throw new ConversationShareServiceError(
            "invalid_contract",
            "Conversation artifact integrity check failed",
            {
              issues: [
                {
                  code: "artifact_changed",
                  scope: "artifact",
                  artifactDisplayName: artifact.display_name,
                  artifactType: artifact.artifact_type,
                  extension: artifact.extension,
                  mimeType: artifact.mime_type,
                  actual: bytes.byteLength,
                  limit: artifact.size_bytes,
                  phase: "downloading",
                },
              ],
            },
          );
        }
        // A content-type mismatch must not be directly judged invalid_contract, otherwise every .md would fail to import --
        // object storage/CDN labels downloads by its own rules (.md is often labeled text/plain or
        // application/octet-stream), which has nothing to do with the mime_type at publish time.
        //
        // And by this line the bytes have already passed the size + SHA-256 check, and the manifest itself is covered by artifact_set_sha256,
        // so artifact.mime_type is the authoritative value, and the response header provides no extra integrity guarantee --
        // using it as a gate would only cause wrongful rejection. Here it is degraded to a log record and no longer blocks.
        if (
          responseMimeType &&
          responseMimeType.toLowerCase() !== artifact.mime_type.toLowerCase()
        ) {
          this.logger.info(undefined, "conversation share artifact content-type differs", {
            artifactType: artifact.artifact_type,
            extension: artifact.extension,
            expectedMimeType: artifact.mime_type,
            responseMimeType,
          });
        }
        if (!importedArtifactContentMatches(artifact.artifact_type, extension, bytes)) {
          throw new ConversationShareServiceError(
            "invalid_contract",
            "Conversation artifact content does not match its declared type",
            { issues: [typeIssue("artifact_format_mismatch")] },
          );
        }
        const fileName = uniqueImportedFileName(
          artifact.display_name,
          extension,
          artifact.artifact_id,
          usedNames,
        );
        const filePath = join(stagingPath, fileName);
        await writeFile(filePath, bytes);
        // The marker is only a second line of defense (the persisted extension is already controlled); failing to write it does not block the import, but must leave a trace.
        await markImportedArtifactFromInternet(filePath).catch((error: unknown) => {
          this.logger.warn(undefined, "conversation share artifact download mark failed", {
            artifactType: artifact.artifact_type,
            extension,
            error: error instanceof Error ? error.message : String(error),
          });
        });
        installedArtifacts.push({
          artifactId: artifact.artifact_id,
          workspaceRelativePath: `.zcode-share/${sanitizeFileSegment(continuation.share.share_id)}/shared-artifacts/${fileName}`,
          displayName: artifact.display_name,
          mimeType: artifact.mime_type,
          sha256: artifact.sha256,
        });
        completedArtifacts += 1;
        this.reportImportProgress(
          operationId,
          "downloading",
          completedArtifacts,
          continuation.artifacts.length,
        );
      }
      this.reportImportProgress(
        operationId,
        "installing",
        completedArtifacts,
        continuation.artifacts.length,
      );
      await writeFile(
        markerPath,
        JSON.stringify({
          importId,
          shareCode: input.shareCode,
          clientRequestId: input.clientRequestId,
          sessionId,
          shareId: continuation.share.share_id,
          contextId,
          shareUrl,
          workspaceKey: workspaceKeyOf(workspacePath, workspaceIdentity),
          phase: "installing",
          createdAt: this.now(),
        }),
        "utf8",
      );
      await rename(stagingPath, finalArtifactsPath);
      // The read-only block must be openable offline permanently: a share may expire or not be online yet, and rendering must not go back to the source,
      // so the public rows are persisted together with the artifact metadata inside importRoot, and deleted along with failure cleanup.
      //
      // Write rawRows rather than the parse output: rows and fields this side does not recognize are still stored, and after the user upgrades they can be seen,
      // and are not permanently erased because the version on the day of import was older.
      await writeFile(
        conversationPath,
        JSON.stringify({
          formatVersion: IMPORTED_CONVERSATION_SHARE_FORMAT_VERSION,
          shareId: continuation.share.share_id,
          contextId,
          title: continuation.share.title,
          rows: continuation.rawRows,
          ...(continuation.content_blocks ? { content_blocks: continuation.content_blocks } : {}),
          artifacts: continuation.artifacts.map((artifact) => ({
            artifactId: artifact.artifact_id,
            displayName: artifact.display_name,
            mimeType: artifact.mime_type,
            workspaceRelativePath: installedArtifacts.find(
              (installed) => installed.artifactId === artifact.artifact_id,
            )?.workspaceRelativePath,
          })),
        }),
        "utf8",
      );
      const context = formatSharedContextV1({
        share: { shareId: continuation.share.share_id, title: continuation.share.title },
        rows: continuation.rows,
        installedArtifacts,
      });
      if (context.unsupportedKinds.length > 0) {
        // The model-side shared_context is missing content: do not block the import, but it must leave a trace.
        this.logger.info(undefined, "shared context skipped row kinds this build cannot format", {
          kinds: context.unsupportedKinds,
        });
      }
      this.reportImportProgress(
        operationId,
        "committing",
        completedArtifacts,
        continuation.artifacts.length,
      );
      await writeFile(
        markerPath,
        JSON.stringify({
          importId,
          shareCode: input.shareCode,
          clientRequestId: input.clientRequestId,
          sessionId,
          shareId: continuation.share.share_id,
          contextId,
          shareUrl,
          workspaceKey: workspaceKeyOf(workspacePath, workspaceIdentity),
          phase: "committing",
          createdAt: this.now(),
        }),
        "utf8",
      );
      const snapshot = await this.sparkSessionService.createSession({
        workspacePath,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
        sessionId,
        persistence: "immediate",
        importedHistory: {
          source: "sharedContext",
          // Prefix the session title, so imported sessions are recognizable at a glance in the task list.
          // Note that nowhere on the UI side reads sharedContextImport.title (only contextId/status/shareUrl),
          // so the prefix does not pollute display; the CLI already writes session.title directly from importedHistory.title.
          title: formatImportedShareSessionTitle(continuation.share.title, input.locale),
          markdown: context.markdown,
          provenance: {
            shareId: continuation.share.share_id,
            contextId,
            shareUrl,
            status: "pending",
            projectionSha256: continuation.integrity.projection_sha256,
            artifactSetSha256: continuation.integrity.artifact_set_sha256,
            formatterVersion: 1,
            markdownSha256: context.markdownSha256,
            installedArtifacts: installedArtifacts.map((artifact) => ({
              artifactId: artifact.artifactId,
              workspaceRelativePath: artifact.workspaceRelativePath,
            })),
          },
        },
      });
      // The session is committed, and its provenance references the artifacts already installed in
      // importRoot. If marker cleanup or progress reporting throws from here on, the old catch would rm -rf importRoot,
      // and the user would get a session referencing missing files. The failure radius must stop before createSession,
      // so cleanup is disarmed immediately here; the marker is a pure trace file, and failing to delete it should not fail the import.
      importRootCleanupArmed = false;
      await rm(markerPath, { force: true }).catch(() => undefined);
      this.reportImportProgress(
        operationId,
        "complete",
        completedArtifacts,
        continuation.artifacts.length,
      );
      return {
        workspacePath,
        workspaceIdentity,
        sessionId: snapshot.session.sessionId,
        contextId,
        shareUrl,
        title: continuation.share.title,
        reused: false,
        ...(remoteTarget
          ? { fallbackReason: "remote_workspace" as const }
          : input.targetWorkspacePath
            ? {}
            : { fallbackReason: "default_workspace" as const }),
      };
    } catch (error) {
      // Now that import lands in an existing workspace, deleting the workspace root directory would damage the user's project;
      // failure cleanup may touch only this import-owned subdirectory.
      if (importRootCleanupArmed) {
        await rm(importRoot, { recursive: true, force: true }).catch(() => undefined);
      }
      throw error;
    }
  }

  /**
   * Finds the public rows persisted at import time by contextId.
   *
   * The directory name uses share_id rather than contextId (the two are not equivalent), so scan each
   * importRoot under .zcode-share/ and compare the contextId inside the file -- no extra index is maintained, and historical imports can be read too.
   * The content comes from disk and crosses a storage boundary, so it must pass the schema before being handed to the rendering layer.
   */
  async getImportedConversation(input: {
    workspacePath: string;
    contextId: string;
  }): Promise<ImportedConversationShare | null> {
    const shareRoot = join(input.workspacePath, ".zcode-share");
    let entries: Dirent[];
    try {
      entries = await readdir(shareRoot, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(
          await readFile(join(shareRoot, entry.name, "shared-conversation.json"), "utf8"),
        );
      } catch {
        continue;
      }
      const validated = importedConversationShareFileSchema.safeParse(parsed);
      if (!validated.success || validated.data.contextId !== input.contextId) continue;
      const decoded = decodeConversationShareRows(validated.data.rows);
      // When formatVersion is newer than this side's (the user rolled back to an old version after importing in a newer one), unrecognized rows are still counted into
      // unsupportedRowCount, so the UI shows a soft hint -- content must not silently shrink.
      const unsupportedRowCount =
        decoded.unsupportedCount +
        (validated.data.formatVersion > IMPORTED_CONVERSATION_SHARE_FORMAT_VERSION ? 1 : 0);
      if (unsupportedRowCount > 0) {
        this.logger.info(
          undefined,
          "imported conversation share has content this build can't read",
          {
            formatVersion: validated.data.formatVersion,
            kinds: decoded.unsupportedKinds,
            droppedCount: decoded.unsupportedCount,
            keptCount: decoded.rows.length,
          },
        );
      }
      return {
        shareId: validated.data.shareId,
        contextId: validated.data.contextId,
        title: validated.data.title,
        rows: decoded.rows,
        contentBlocks: validated.data.content_blocks,
        artifacts: validated.data.artifacts,
        unsupportedRowCount,
      };
    }
    return null;
  }

  private async loadCompletedImportIndex(): Promise<void> {
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(this.importIndexPath, "utf8"));
    } catch {
      return;
    }
    if (!raw || typeof raw !== "object") return;
    for (const [key, value] of Object.entries(raw)) {
      if (!value || typeof value !== "object") continue;
      const record = value as Partial<ImportConversationShareResult>;
      if (
        typeof record.workspacePath !== "string" ||
        typeof record.sessionId !== "string" ||
        typeof record.title !== "string" ||
        typeof record.contextId !== "string" ||
        typeof record.shareUrl !== "string"
      ) {
        continue;
      }
      try {
        if (!(await stat(record.workspacePath)).isDirectory()) continue;
      } catch {
        continue;
      }
      const keyParts = key.split("\u0000");
      const shareCode = keyParts[0]!;
      const workspaceKey =
        keyParts[1] ?? workspaceKeyOf(record.workspacePath, record.workspaceIdentity);
      const workspaceKeyedShare = importDedupeKey(shareCode, workspaceKey);
      const result: ImportConversationShareResult = {
        workspacePath: record.workspacePath,
        ...(record.workspaceIdentity ? { workspaceIdentity: record.workspaceIdentity } : {}),
        sessionId: record.sessionId,
        contextId: record.contextId,
        shareUrl: record.shareUrl,
        title: record.title,
        reused: true,
      };
      this.completedImports.set(key, result);
      this.completedImportsByWorkspace.set(workspaceKeyedShare, result);
    }
  }

  private async writeCompletedImportIndexOnce(): Promise<void> {
    const data = Object.fromEntries(this.completedImports.entries());
    const temporaryPath = `${this.importIndexPath}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporaryPath, JSON.stringify(data), "utf8");
      await rename(temporaryPath, this.importIndexPath);
    } finally {
      await rm(temporaryPath, { force: true }).catch(() => undefined);
    }
  }

  private persistCompletedImportIndex(): Promise<void> {
    // The chain used not to catch; after the first write failure importIndexWriteChain stayed rejected forever,
    // and every later persist became a silent no-op (the call site also swallowed it with .catch(() => undefined)).
    // Once the index is lost there is no recovery source (the marker is already deleted on success), and importing the same share again would hit mkdir EEXIST
    // and permanently report "already in progress". The fix: the stored chain is always resolved and used only for serialization;
    // the return value stays observable, so the caller decides for itself whether to swallow this failure.
    const run = this.importIndexWriteChain
      .catch(() => undefined)
      .then(() => this.writeCompletedImportIndexOnce());
    this.importIndexWriteChain = run.catch(() => undefined);
    return run;
  }

  async publish(input: PublishTextConversationInput, operationId: string) {
    return this.publishWithAgent(input, operationId, this.sparkAgentService);
  }

  private async publishWithAgent(
    input: PublishTextConversationInput,
    operationId: string,
    agentService: ConversationShareAgentService,
  ) {
    this.logger.info(undefined, "conversation share publish started", {
      operationId,
      accessMode: input.accessMode,
      selectionKind: input.selection.kind,
      remoteWorkspace: Boolean(input.workspaceIdentity || input.remoteSessionId),
    });
    try {
      const result = await this.publishInternal(input, operationId, agentService);
      this.logger.info(undefined, "conversation share publish completed", {
        operationId,
        phase: "complete",
      });
      // A successful publish ends this share, and that session's precheck snapshot has no consumer any more: reclaim it immediately,
      // otherwise the long-lived desktop host would accumulate workspace+session+turn entries without bound.
      this.clearPreviewPreflightSnapshots(input);
      return result;
    } catch (rawError) {
      const error = normalizeConversationShareConnectionError(rawError);
      const record =
        error !== null && typeof error === "object" ? (error as Record<string, unknown>) : null;
      this.logger.warn(undefined, "conversation share publish failed", {
        operationId,
        phase: this.publishPhases.get(operationId) ?? "collecting",
        kind: typeof record?.kind === "string" ? record.kind : "unknown",
        ...(typeof record?.reasonCode === "string" ? { reasonCode: record.reasonCode } : {}),
        ...(record?.diagnostics && typeof record.diagnostics === "object"
          ? { diagnostics: record.diagnostics }
          : {}),
        ...(typeof record?.status === "number" ? { status: record.status } : {}),
        ...(typeof record?.code === "number" ? { code: record.code } : {}),
        ...(typeof record?.requestId === "string" ? { requestId: record.requestId } : {}),
        ...(error instanceof ConversationShareClientError && error.details?.clientRequestId
          ? { clientRequestId: error.details.clientRequestId }
          : {}),
        errorName:
          typeof record?.name === "string"
            ? record.name
            : error instanceof Error
              ? error.name
              : "UnknownError",
      });
      throw error;
    } finally {
      this.publishPhases.delete(operationId);
    }
  }

  private async publishInternal(
    input: PublishTextConversationInput,
    operationId?: string,
    agentService: ConversationShareAgentService = this.sparkAgentService,
  ): Promise<ConversationShareRecord> {
    const report = (
      phase: ConversationSharePublishProgress["phase"],
      completedArtifacts = 0,
      totalArtifacts = 0,
      warnings?: {
        issues: readonly ConversationShareFailureIssue[];
        issueCount: number;
        omittedIssueCount: number;
      },
    ) => {
      if (!operationId) return;
      this.publishPhases.set(operationId, phase);
      this.logger.info(undefined, "conversation share publish phase changed", {
        operationId,
        phase,
        completedArtifacts,
        totalArtifacts,
        ...(warnings ? { warningCount: warnings.issueCount } : {}),
      });
      this.getProgressEmitter(operationId).fire({
        operationId,
        phase,
        completedArtifacts,
        totalArtifacts,
        ...(warnings
          ? { warnings: warnings.issues, omittedWarningCount: warnings.omittedIssueCount }
          : {}),
      });
    };
    report("collecting");
    if (!input.title.trim() || !input.clientRequestId.trim()) {
      throwServiceError("invalid_contract", "Share title and request identity are required");
    }
    if (!Number.isSafeInteger(input.disclosureAcceptedAt) || input.disclosureAcceptedAt <= 0) {
      throwServiceError("disclosure_required", "Explicit disclosure confirmation is required");
    }
    if (input.selection.kind === "rowAnchors" && input.selection.rowIds.length === 0) {
      throwServiceError("invalid_selection", "At least one conversation row must be selected");
    }

    const capabilities = await this.client.getCapabilities();
    if (!capabilities.access_modes.includes(input.accessMode)) {
      throwServiceError("feature_disabled", "Requested share access mode is unavailable");
    }
    // Between precheck and publish the server may roll back or change config; when the validity period is unavailable, fail explicitly, and must not silently switch to the default.
    const ttlOptions = resolveConversationShareTtlOptions(capabilities);
    if (
      input.ttlMs !== undefined &&
      (!ttlOptions || input.ttlMs < ttlOptions.minMs || input.ttlMs > ttlOptions.maxMs)
    ) {
      throwServiceError("feature_disabled", "Requested share expiry is unavailable");
    }

    const conversation = await this.loadAllRows(input, agentService);
    const selected = selectRows(conversation.rows, input.selection);
    // Finalized structures that cannot be carried publicly are degraded first: drop fields or whole rows, replaced by a non-blocking hint,
    // and all later projection and artifact discovery are based on these sanitized rows.
    const inlineImages = materializeConversationShareInlineImages(
      removeIndependentArtifactRows(sanitizeUnsupportedShareStructures(selected.rows)),
      capabilities,
      turnOrdinalByProductTurn(conversation.rows),
    );
    const artifactSanitized = sanitizeUnsupportedShareArtifacts(
      inlineImages.rows,
      capabilities,
      conversation.rows,
    );
    const workflowSnapshot = await collectConversationShareWorkflowSnapshot({
      agent: agentService,
      input,
      rows: artifactSanitized.rows,
      allRows: conversation.rows,
      capabilities,
      capturedAt: this.now(),
    });
    if (!supportsConversationShareContent(capabilities, "tool-presentation")) {
      for (const row of selected.rows) {
        if (
          row.kind === "toolCall" &&
          (projectShareToolDisplay(row.output?.display) || row.display?.kind === "node_repl_images")
        )
          inlineImages.warnings.push({
            code: "content_unavailable",
            scope: "turn",
            productTurnId: row.productTurnId,
            rowId: row.rowId,
          });
      }
    }
    const selectedRows = workflowSnapshot.rows;
    const contentWarnings: ConversationShareFailureIssue[] = workflowSnapshot.drafts.flatMap(
      (draft) =>
        draft.payload.unavailable ||
        draft.payload.artifacts.some((artifact) => artifact.unavailable) ||
        !supportsConversationShareContent(capabilities)
          ? [
              {
                code: "content_unavailable",
                scope: "turn",
                productTurnId: draft.productTurnId,
                turnOrdinal: turnOrdinalByProductTurn(conversation.rows).get(draft.productTurnId),
              },
            ]
          : [],
    );
    const publishWarnings: ConversationShareFailureIssue[] = [
      ...inlineImages.warnings,
      ...artifactSanitized.warnings,
      ...contentWarnings,
    ];
    // Decision #10 (warn, never block): scan each selected row for keys and passwords.
    // The share goes ahead; each affected turn gets a visible warning, and the kinds go to the log.
    for (const row of selectedRows) {
      const kinds = findShareSecretsInRows([row]);
      if (kinds.length === 0) continue;
      this.logger.warn(undefined, "conversation share row may contain a secret", {
        rowId: row.rowId,
        kinds,
      });
      publishWarnings.push({
        code: "possible_secret",
        scope: "turn",
        productTurnId: row.productTurnId,
        rowId: row.rowId,
      });
    }
    // Fix reason: previously the public projection exited directly on the first unsupported structure, so the user could not know which other turns needed canceling;
    // now the structure precheck of the whole selected content is completed first, returning redacted issues so the UI can give item-by-item actionable suggestions.
    const structureIssues = collectShareStructureIssues(selectedRows, conversation.rows);
    if (structureIssues.length > 0) {
      const structureKind = structureIssues.some(
        (issue) => issue.code === "artifact_protocol_not_ready",
      )
        ? "artifact_protocol_not_ready"
        : "invalid_conversation";
      throw new ConversationShareServiceError(
        structureKind,
        "Selected conversation contains unsupported structure",
        { issues: structureIssues },
      );
    }
    // The local run projection contains subagent details and write-state IDs, which backend V1 rejects with 3205;
    // before confirm an independent public projection must be generated first, and the selected local rows must not be sent directly.
    const registeredProjection = buildConversationSharePublicProjection({
      rows: selectedRows,
      selectedProductTurnIds: selected.productTurnIds,
      toolPresentation: supportsConversationShareContent(capabilities, "tool-presentation"),
      toolImages: inlineImages.toolImages,
      sourceRows: conversation.rows,
    });
    this.validateArtifactManifest(capabilities, registeredProjection.artifacts);
    const preflightPreviewSnapshots = new Map<string, ConversationSharePreviewPreflightSnapshot>();
    for (const productTurnId of selected.productTurnIds) {
      const snapshot = this.previewPreflightSnapshots.get(
        previewPreflightKey(input, productTurnId),
      );
      if (snapshot) preflightPreviewSnapshots.set(productTurnId, snapshot);
    }
    const artifactSnapshot = await buildConversationShareArtifactSnapshot({
      sparkAgentService: agentService,
      artifactSource: this.artifactSource,
      input,
      selectedRows,
      registeredArtifacts: registeredProjection.artifacts,
      inlineBytesBySourceRef: new Map([
        ...inlineImages.bytesBySourceRef,
        ...workflowSnapshot.bytes,
      ]),
      capabilities,
      revision: conversation.revision,
      logEpoch: conversation.logEpoch,
      turnOrdinalByProductTurnId: turnOrdinalByProductTurn(conversation.rows),
      preflightPreviewSnapshots,
      currentCapabilitiesFingerprint: capabilitiesFingerprint(capabilities),
    });
    if (artifactSnapshot.issues.length > 0) {
      throw new ConversationShareServiceError(
        "artifact_not_allowed",
        "Conversation result artifacts are not allowed by server capabilities",
        { issues: artifactSnapshot.issues },
      );
    }
    if (artifactSnapshot.warnings.length > 0) {
      publishWarnings.push(...artifactSnapshot.warnings);
    }
    if (publishWarnings.length > 0) {
      // Non-blocking: when a file referenced by the body or a user input attachment cannot be materialized, publishing continues as usual, but the sharer must
      // know which real files did not enter the link; internal markers have been removed and inline images converted into artifacts.
      report("collecting", 0, 0, sanitizeConversationShareIssues(publishWarnings));
    }
    const publicProjection = buildConversationSharePublicProjection({
      rows: artifactSnapshot.rows,
      selectedProductTurnIds: selected.productTurnIds,
      additionalArtifacts: artifactSnapshot.additionalArtifacts,
      toolPresentation: supportsConversationShareContent(capabilities, "tool-presentation"),
      toolImages: inlineImages.toolImages,
      sourceRows: conversation.rows,
      ...(supportsConversationShareContent(capabilities)
        ? { contentDrafts: workflowSnapshot.drafts }
        : {}),
    });
    this.validateArtifactManifest(capabilities, publicProjection.artifacts);
    if (publicProjection.rows.length > capabilities.max_rows) {
      throw new ConversationShareServiceError(
        "limit_exceeded",
        "Conversation contains too many rows to share",
        {
          issues: [
            {
              code: "rows_limit",
              scope: "conversation",
              actual: publicProjection.rows.length,
              limit: capabilities.max_rows,
            },
          ],
        },
      );
    }

    const confirmRequest = buildConversationShareConfirmRequest({
      selected_product_turn_ids: publicProjection.selectedProductTurnIds,
      projection: {
        rows: publicProjection.rows,
        ...(publicProjection.contentBlocks
          ? { content_blocks: publicProjection.contentBlocks }
          : {}),
      },
      artifacts: publicProjection.artifacts.map((artifact) => artifact.descriptor),
      disclosure_confirmation: {
        version: 1,
        accepted_at: input.disclosureAcceptedAt,
        acknowledged_no_secret_detection: true,
      },
    });
    if (
      Buffer.byteLength(JSON.stringify(confirmRequest), "utf8") > capabilities.max_payload_bytes
    ) {
      const actualBytes = Buffer.byteLength(JSON.stringify(confirmRequest), "utf8");
      throw new ConversationShareServiceError(
        "limit_exceeded",
        "Conversation share payload is too large",
        {
          issues: [
            {
              code: "payload_size_limit",
              scope: "conversation",
              actual: actualBytes,
              limit: capabilities.max_payload_bytes,
            },
          ],
        },
      );
    }

    const payloadSha256 = sha256ConversationShareJson(confirmRequest);
    const preparation = await this.client.createPreparation({
      client_request_id: input.clientRequestId,
      title: input.title.trim(),
      schema_version: 1,
      access_mode: input.accessMode,
      ...(input.ttlMs === undefined ? {} : { ttl_ms: input.ttlMs }),
      // The source session is used only for the owner management list's "jump to conversation"; when it exceeds the server column width it is not sent, and it must not block publishing.
      ...sourceSessionIdOf(input.sessionId),
      payload_sha256: payloadSha256,
      artifact_count: publicProjection.artifacts.length,
    });
    if (preparation.status === "confirmed") {
      report("complete", publicProjection.artifacts.length, publicProjection.artifacts.length);
      return localizePublishedShare(preparation.share, input.locale);
    }
    report("uploading", 0, publicProjection.artifacts.length);
    const rejectionContext = {
      artifacts: publicProjection.artifacts.map((artifact) => artifact.descriptor),
      rows: publicProjection.rows,
      // Public IDs are assigned in the order of selected.productTurnIds, and the two sets of indexes correspond one to one.
      localProductTurnIdByPublicId: new Map(
        publicProjection.selectedProductTurnIds.map((publicId, index) => [
          publicId,
          selected.productTurnIds[index]!,
        ]),
      ),
      turnOrdinalByProductTurnId: turnOrdinalByProductTurn(conversation.rows),
    };
    let uploadedArtifacts = 0;
    for (const artifact of publicProjection.artifacts) {
      const bytes = artifactSnapshot.bytesBySourceRef.get(artifact.sourceRef);
      if (!bytes) {
        throwServiceError(
          "invalid_conversation",
          "Conversation artifact bytes are missing from the publication snapshot",
        );
      }
      const upload = await this.client
        .uploadArtifact(
          preparation.preparation_id,
          artifact.descriptor,
          new Blob([Uint8Array.from(bytes).buffer], {
            type: artifact.descriptor.mime_type,
          }),
        )
        .catch((error: unknown) => {
          throw attachServerRejectionContext(error, {
            ...rejectionContext,
            phase: "uploading",
            uploadingArtifactId: artifact.descriptor.artifact_id,
          });
        });
      if (
        upload.artifact_id !== artifact.descriptor.artifact_id ||
        upload.size_bytes !== artifact.descriptor.size_bytes ||
        upload.sha256 !== artifact.descriptor.sha256
      ) {
        throw new ConversationShareServiceError(
          "upload_incomplete",
          "Conversation artifact upload acknowledgement does not match the manifest",
          {
            issues: [
              {
                code: "upload_incomplete",
                scope: "artifact",
                artifactDisplayName: artifact.descriptor.display_name,
                artifactType: artifact.descriptor.artifact_type,
                extension: artifact.descriptor.extension,
                mimeType: artifact.descriptor.mime_type,
                actual: upload.size_bytes,
                limit: artifact.descriptor.size_bytes,
              },
            ],
          },
        );
      }
      uploadedArtifacts += 1;
      report("uploading", uploadedArtifacts, publicProjection.artifacts.length);
    }
    report("checking", uploadedArtifacts, publicProjection.artifacts.length);
    const share = await this.confirmUntilReady(preparation.preparation_id, confirmRequest).catch(
      (error: unknown) => {
        throw attachServerRejectionContext(error, { ...rejectionContext, phase: "checking" });
      },
    );
    report("complete", uploadedArtifacts, publicProjection.artifacts.length);
    // The server currently does not accept locale, so the issued link can only be rewritten to the site corresponding to the UI language;
    // localizeConversationShareUrl recognizes only known share path shapes, and other shapes are kept as is.
    return localizePublishedShare(share, input.locale);
  }

  private getProgressEmitter(operationId: string): Emitter<ConversationSharePublishProgress> {
    const existing = this.progressEmitters.get(operationId);
    if (existing) return existing;
    const emitter = new Emitter<ConversationSharePublishProgress>({
      onDidRemoveLastListener: () => {
        this.progressEmitters.delete(operationId);
        emitter.dispose();
      },
    });
    this.progressEmitters.set(operationId, emitter);
    return emitter;
  }

  private getImportProgressEmitter(operationId: string): Emitter<ConversationShareImportProgress> {
    const existing = this.importProgressEmitters.get(operationId);
    if (existing) return existing;
    const emitter = new Emitter<ConversationShareImportProgress>({
      onDidRemoveLastListener: () => {
        this.importProgressEmitters.delete(operationId);
        emitter.dispose();
      },
    });
    this.importProgressEmitters.set(operationId, emitter);
    return emitter;
  }

  private reportImportProgress(
    operationId: string,
    phase: ConversationShareImportProgress["phase"],
    completedArtifacts: number,
    totalArtifacts: number,
  ) {
    this.getImportProgressEmitter(operationId).fire({
      operationId,
      phase,
      completedArtifacts,
      totalArtifacts,
    });
  }

  private async cleanupAbandonedImports(): Promise<void> {
    if (!this.sparkSessionService) return;
    await this.completedImportsLoaded;
    // Scan only the import-owned subdirectories of the default conversation workspace; markers of other workspaces
    // are handled on the next import request carrying a target, avoiding enumerating and touching user project directories at startup.
    const shareRoot = join(this.conversationWorkspaceRoot, ".zcode-share");
    const imports = await readdir(shareRoot, { withFileTypes: true }).catch(() => []);
    for (const entry of imports) {
      if (!entry.isDirectory()) continue;
      const importRoot = join(shareRoot, entry.name);
      const markerPath = join(importRoot, ".zcode-share-import.json");
      let marker: {
        sessionId?: unknown;
        shareCode?: unknown;
        clientRequestId?: unknown;
        workspaceKey?: unknown;
        contextId?: unknown;
        shareUrl?: unknown;
      };
      try {
        marker = JSON.parse(await readFile(markerPath, "utf8")) as typeof marker;
      } catch {
        continue;
      }
      if (typeof marker.sessionId !== "string" || !marker.sessionId.startsWith("share-import-"))
        continue;
      try {
        const sessions = await this.sparkSessionService.listSessions({
          workspacePath: this.conversationWorkspaceRoot,
          limit: 100,
        });
        const session = sessions.find((item) => item.sessionId === marker.sessionId);
        if (session) {
          if (
            typeof marker.shareCode === "string" &&
            typeof marker.clientRequestId === "string" &&
            typeof marker.contextId === "string" &&
            typeof marker.shareUrl === "string"
          ) {
            const workspaceKeyedShare = importDedupeKey(
              marker.shareCode,
              typeof marker.workspaceKey === "string"
                ? marker.workspaceKey
                : this.conversationWorkspaceRoot,
            );
            const result: ImportConversationShareResult = {
              workspacePath: this.conversationWorkspaceRoot,
              sessionId: session.sessionId,
              contextId: marker.contextId,
              shareUrl: marker.shareUrl,
              title: session.title,
              reused: true,
            };
            this.completedImports.set(
              `${workspaceKeyedShare}\u0000${marker.clientRequestId}`,
              result,
            );
            this.completedImportsByWorkspace.set(workspaceKeyedShare, result);
            await this.persistCompletedImportIndex().catch(() => undefined);
          }
          await rm(markerPath, { force: true });
        } else {
          // Delete only this import's importRoot that has a valid marker and no matching session.
          await rm(importRoot, { recursive: true, force: true });
        }
      } catch {
        // When the session state cannot be proven, keep importRoot; never escalate a transient error into data deletion.
      }
    }
  }

  private collectArtifactManifestIssues(
    capabilities: ConversationShareCapabilities,
    artifacts: Array<{
      sourceRef: string;
      descriptor: ConversationShareArtifactDescriptor;
    }>,
  ): ConversationShareFailureIssue[] {
    const artifactIds = new Set<string>();
    const issues: ConversationShareFailureIssue[] = [];
    if (artifacts.length > capabilities.max_artifact_count) {
      issues.push({
        code: "artifact_count_limit",
        scope: "conversation",
        actual: artifacts.length,
        limit: capabilities.max_artifact_count,
      });
    }
    let declaredTotalBytes = 0;
    for (const { descriptor } of artifacts) {
      if (artifactIds.has(descriptor.artifact_id)) {
        issues.push({
          code: "artifact_manifest",
          scope: "artifact",
          artifactDisplayName: descriptor.display_name,
        });
        continue;
      }
      artifactIds.add(descriptor.artifact_id);
      declaredTotalBytes += descriptor.size_bytes;
      if (descriptor.size_bytes > capabilities.max_artifact_bytes) {
        issues.push({
          code: "artifact_size_limit",
          scope: "artifact",
          artifactDisplayName: descriptor.display_name,
          artifactType: descriptor.artifact_type,
          extension: descriptor.extension,
          mimeType: descriptor.mime_type,
          actual: descriptor.size_bytes,
          limit: capabilities.max_artifact_bytes,
        });
      }
      const allowed = capabilities.allowed_artifacts.some(
        (candidate) =>
          candidate.type === descriptor.artifact_type &&
          candidate.extensions.some(
            (extension) => extension.replace(/^\./u, "").toLowerCase() === descriptor.extension,
          ) &&
          candidate.mime_types.some(
            (mimeType) => mimeType.toLowerCase() === descriptor.mime_type.toLowerCase(),
          ),
      );
      if (!allowed) {
        issues.push({
          code: "artifact_type_not_allowed",
          scope: "artifact",
          artifactDisplayName: descriptor.display_name,
          artifactType: descriptor.artifact_type,
          extension: descriptor.extension,
          mimeType: descriptor.mime_type,
          allowedFormats: allowedFormatLabels(capabilities),
          allowedArtifacts: allowedArtifactSummaries(capabilities),
        });
      }
    }
    if (declaredTotalBytes > capabilities.max_total_artifact_bytes) {
      issues.push({
        code: "artifact_total_size_limit",
        scope: "conversation",
        actual: declaredTotalBytes,
        limit: capabilities.max_total_artifact_bytes,
      });
    }
    return issues;
  }

  private validateArtifactManifest(
    capabilities: ConversationShareCapabilities,
    artifacts: Array<{
      sourceRef: string;
      descriptor: ConversationShareArtifactDescriptor;
    }>,
  ): void {
    const issues = this.collectArtifactManifestIssues(capabilities, artifacts);
    if (issues.length > 0) {
      const hasTypeIssue = issues.some((issue) => issue.code === "artifact_type_not_allowed");
      throw new ConversationShareServiceError(
        hasTypeIssue ? "artifact_not_allowed" : "limit_exceeded",
        "Conversation artifacts cannot be shared",
        { issues },
      );
    }
  }

  private async confirmUntilReady(
    preparationId: string,
    request: ConversationShareConfirmRequest,
  ): Promise<ConversationShareRecord> {
    let deadline: number | undefined;
    let lastRequestId: string | undefined;
    let lastStatus: number | undefined;
    let lastCode: number | undefined;
    while (true) {
      try {
        return await this.client.confirm(preparationId, request);
      } catch (error) {
        if (
          !(error instanceof ConversationShareClientError) ||
          error.kind !== "safety_check_pending"
        ) {
          throw error;
        }
        lastRequestId = error.requestId ?? lastRequestId;
        lastStatus = error.status ?? lastStatus;
        lastCode = error.code ?? lastCode;

        // 3215 is a non-terminal state of the backend safety check; the same preparation/DTO must be retried serially;
        // it must not prepare again, nor wait indefinitely.
        const currentTime = this.now();
        deadline ??= currentTime + this.confirmPollTimeoutMs;
        const remainingMs = deadline - currentTime;
        if (remainingMs <= 0) {
          throw new ConversationShareServiceError(
            "safety_check_timeout",
            "Conversation share safety check timed out",
            {
              ...(lastRequestId === undefined ? {} : { requestId: lastRequestId }),
              ...(lastStatus === undefined ? {} : { status: lastStatus }),
              ...(lastCode === undefined ? {} : { code: lastCode }),
            },
          );
        }
        const requestedDelayMs = error.retryAfterMs ?? this.confirmPollIntervalMs;
        await this.sleep(Math.min(requestedDelayMs, remainingMs));
        if (this.now() >= deadline) {
          throw new ConversationShareServiceError(
            "safety_check_timeout",
            "Conversation share safety check timed out",
            {
              ...(lastRequestId === undefined ? {} : { requestId: lastRequestId }),
              ...(lastStatus === undefined ? {} : { status: lastStatus }),
              ...(lastCode === undefined ? {} : { code: lastCode }),
            },
          );
        }
      }
    }
  }

  private async loadAllRows(
    input: Pick<
      PublishTextConversationInput,
      "workspacePath" | "workspaceIdentity" | "remoteSessionId" | "sessionId"
    >,
    agentService: ConversationShareAgentService,
  ): Promise<ConversationRowsRead> {
    // The rows read are of a wide type (and may contain unreadable placeholder rows); only after the rejection check passes are they narrowed into wire rows.
    const pages: ConversationRow[][] = [];
    let beforeRowId: number | undefined;
    let logEpoch: string | undefined;
    let revision: number | undefined;

    while (true) {
      const result = await agentService.conversationRowsRangeV4({
        workspacePath: input.workspacePath,
        ...(input.workspaceIdentity ? { workspaceIdentity: input.workspaceIdentity } : {}),
        ...(input.remoteSessionId ? { remoteSessionId: input.remoteSessionId } : {}),
        sessionId: input.sessionId,
        ...(beforeRowId === undefined ? {} : { beforeRowId }),
        limit: PROTOCOL_V4_LIMITS.rowsRangeMaxLimit,
      });
      if (
        (logEpoch !== undefined && result.atLogEpoch !== logEpoch) ||
        (revision !== undefined && result.atRevision !== revision)
      ) {
        throwServiceError("invalid_conversation", "Conversation changed while preparing share");
      }
      logEpoch = result.atLogEpoch;
      revision = result.atRevision;
      pages.unshift(result.rows);
      if (!result.hasMore) break;
      const firstRowId = result.rows[0]?.rowId;
      if (firstRowId === undefined || firstRowId === beforeRowId) {
        throwServiceError("invalid_contract", "Conversation row pagination did not advance");
      }
      beforeRowId = firstRowId;
    }

    // rows/range now degrade row by row (04-sync-and-recovery closed rule 13), so an unreadable
    // placeholder row may be received here. Sharing must **reject**, not omit silently: a share missing a few rows would show whoever opens the link a distorted conversation,
    // which is worse than failing to send. If this side cannot read it, the sender is newer than this side, and the user is told to upgrade and retry.
    const rows = pages.flat().filter(isWireConversationRow);
    if (rows.length !== pages.reduce((total, page) => total + page.length, 0)) {
      throwServiceError(
        "invalid_conversation",
        "Conversation contains rows this version cannot read; update Spark and try again",
      );
    }
    for (let index = 1; index < rows.length; index += 1) {
      const previous = rows[index - 1]!;
      const current = rows[index]!;
      if (previous.rowId >= current.rowId) {
        throwServiceError("invalid_contract", "Conversation rows are not globally ordered");
      }
    }
    if (logEpoch === undefined || revision === undefined) {
      throwServiceError("invalid_contract", "Conversation rows are missing a read watermark");
    }
    return { rows, revision, logEpoch };
  }
}
