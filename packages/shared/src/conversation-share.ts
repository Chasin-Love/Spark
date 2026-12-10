import { z } from "zod";
import {
  conversationShareContentBlockSchema,
  SHARE_CONTENT_LIMITS,
} from "./conversation-share-content.js";

import { toZhOrEnLocale } from "./locale.js";
import type { Locale } from "./protocol.js";
import {
  conversationArtifactTypeSchema,
  conversationRowSchema,
  type WireConversationRow,
} from "./forge-protocol-v4/rows.js";

/**
 * The share site has separate paths per language: the Chinese site carries the /cn prefix, and the English site is a bare /share.
 * The web route, publish backlink rewriting and import backlink share this one definition, to avoid writing the prefix three times.
 */
const CONVERSATION_SHARE_LOCALE_PATH_PREFIX: Readonly<Record<"zh-CN" | "en-US", string>> = {
  "zh-CN": "/cn",
  "en-US": "",
};

const CONVERSATION_SHARE_PATHNAME_RE = /^\/(cn\/)?share\/([^/]+)\/?$/u;

/**
 * Parse the share page pathname, returning the undecoded code segment and the language corresponding to that path.
 * Recognizes only the two shapes `/share/<code>` and `/cn/share/<code>`; the caller is responsible for decoding and safety validation of the code.
 */
export function parseConversationSharePathname(
  pathname: string,
): { rawCode: string; locale: "zh-CN" | "en-US" } | null {
  const match = CONVERSATION_SHARE_PATHNAME_RE.exec(pathname);
  if (!match) return null;
  return { rawCode: match[2]!, locale: match[1] ? "zh-CN" : "en-US" };
}

/**
 * Rewrite a share link to the target language site.
 *
 * Rewrite only when the pathname exactly matches a known share shape, and replace only the language prefix without touching the code segment
 * (to avoid a decode/encode round trip changing the code). Any other shape is returned as is -- if the server later switches to
 * another URL shape or a separate domain, this will quietly do nothing, rather than rewrite wrongly.
 */
export function localizeConversationShareUrl(shareUrl: string, locale: Locale): string {
  let url: URL;
  try {
    url = new URL(shareUrl);
  } catch {
    return shareUrl;
  }
  const parsed = parseConversationSharePathname(url.pathname);
  if (!parsed) return shareUrl;
  // The share site has only two sets of paths, Chinese and English; non-Chinese UI languages go to the English site.
  url.pathname = `${CONVERSATION_SHARE_LOCALE_PATH_PREFIX[toZhOrEnLocale(locale)]}/share/${parsed.rawCode}`;
  return url.toString();
}

export const conversationShareAccessModeSchema = z.enum([
  "private",
  "public_readonly",
  "public_importable",
]);
export type ConversationShareAccessMode = z.infer<typeof conversationShareAccessModeSchema>;

/**
 * The share payload version this side produces and understands.
 *
 * Bump only when the semantics of rows have a 'non-skippable' breaking change (adding a row kind / enum value does not count --
 * those are digested by decodeConversationShareRows with row-by-row degradation). One bump means all existing clients and
 * all deployed landing page mirrors can no longer view new shares at the same time, so before bumping you must first look at the proportion of existing versions.
 */
export const CONVERSATION_SHARE_SCHEMA_VERSION = 1;

/**
 * An inbound schema_version is always first accepted as a number, and then judged by isConversationShareSchemaVersionSupported.
 * Using z.literal would squeeze 'version too new' and 'response shape wrong' into the same invalid_contract,
 * and the user would see 'share format invalid' instead of 'please upgrade Spark'.
 */
const conversationShareSchemaVersionSchema = z.number().int().positive();

/** When the version is higher than this side knows, semantics are not guessed: the caller must turn it into 'please upgrade' rather than a generic contract error. */
export function isConversationShareSchemaVersionSupported(version: number): boolean {
  return version <= CONVERSATION_SHARE_SCHEMA_VERSION;
}

/**
 * Decode the public projection rows one by one, skipping rows it cannot recognize and counting them.
 *
 * The transport layer deliberately does not understand row semantics (on the wire rows is unknown[]): a whole share must not fail to open because one row used
 * a new kind, a new enum value or a new timelineMarker type. One mechanism covers these three cases, so
 * no enum needs .catch(fallback) either -- guessing enum semantics wrongly is far more dangerous than dropping a row.
 *
 * The render chain is already fault tolerant (buildConversationTurnRenderUnits puts an unrecognized kind into assistantWork,
 * and the switch of ConversationShareReadonlyTimeline does not render what it cannot recognize), so here it only needs not to throw.
 * The count is handed to the caller to turn into a soft prompt 'some content needs a Spark update to view', and must not be silent.
 */
export function decodeConversationShareRows(rows: readonly unknown[]): {
  rows: WireConversationRow[];
  unsupportedCount: number;
  unsupportedKinds: string[];
} {
  const decoded: WireConversationRow[] = [];
  const unsupportedKinds: string[] = [];
  let unsupportedCount = 0;
  for (const row of rows) {
    const parsed = conversationRowSchema.safeParse(row);
    if (parsed.success) {
      decoded.push(parsed.data);
      continue;
    }
    unsupportedCount += 1;
    const kind = (row as { kind?: unknown } | null)?.kind;
    const label = typeof kind === "string" && kind.trim() ? kind.trim() : "unknown";
    if (!unsupportedKinds.includes(label)) unsupportedKinds.push(label);
  }
  return { rows: decoded, unsupportedCount, unsupportedKinds };
}

export const conversationShareSha256Schema = z.string().regex(/^[0-9a-f]{64}$/u);

const conversationShareArtifactDescriptorFields = {
  artifact_id: z.string().trim().min(1),
  logical_artifact_key: z.string().trim().min(1),
  producer_product_turn_id: z.string().trim().min(1),
  artifact_version: z.number().int().positive(),
  state: z.literal("current"),
  // LEGACY COMPAT: share refs created before the scheme rename use the old scheme.
  ref: z.string().regex(/^(?:spark|forge)-artifact:\/\/share\/[A-Za-z0-9._~-]+$/u),
  artifact_type: conversationArtifactTypeSchema,
  display_name: z.string().trim().min(1),
  original_path: z.string().min(1).optional(),
  extension: z.string().trim().min(1),
  mime_type: z.string().trim().min(1),
  size_bytes: z.number().int().nonnegative(),
  sha256: conversationShareSha256Schema,
} as const;

/**
 * The outbound descriptor (upload / confirm): strict, used to catch our own bugs.
 *
 * Strict outbound and tolerant inbound is the general discipline of this contract: an extra field in what we send out is our fault,
 * and an extra field in what the server sends back is its freedom.
 */
export const conversationShareArtifactDescriptorSchema = z
  .object(conversationShareArtifactDescriptorFields)
  .strict();
export type ConversationShareArtifactDescriptor = z.infer<
  typeof conversationShareArtifactDescriptorSchema
>;

/** The inbound descriptor (preview / continuation echo): the server is allowed to add fields. */
export const conversationShareInboundArtifactDescriptorSchema = z.object(
  conversationShareArtifactDescriptorFields,
);

const conversationShareAllowedArtifactShapeSchema = z.object({
  // The artifact type enum is deliberately not used: capabilities is the server's capability discovery list, and when the backend adds a new kind of
  // artifact type it must not make the whole response validation fail and kill publishing (including publishing that contains no artifacts at all).
  // Unknown types are dropped at narrow time -- the client cannot produce such a type and cannot take part in any allow judgment.
  type: z.string().trim().min(1),
  extensions: z.array(z.string().trim().min(1)),
  mime_types: z.array(z.string().trim().min(1)),
});

const conversationShareCapabilitiesBaseFields = {
  content_block_versions: z.record(z.string(), z.number().int().positive()).optional(),
  ttl_ms: z.number().int().positive(),
  // The validity range the creator may choose. Old servers do not return these two fields, and the client then offers no validity choice and does not send ttl_ms.
  min_ttl_ms: z.number().int().positive().optional(),
  max_ttl_ms: z.number().int().positive().optional(),
  max_rows: z.number().int().positive(),
  max_payload_bytes: z.number().int().positive(),
  max_artifact_count: z.number().int().nonnegative(),
  max_artifact_bytes: z.number().int().positive(),
  max_total_artifact_bytes: z.number().int().positive(),
};

/**
 * The on-the-wire response shape: non-strict, and the values of type / access mode are forward compatible.
 *
 * access_modes and allowed_artifacts likewise: when the backend launches a new access mode, it must not kill the old client's
 * capability discovery (that is, the whole publish entry). Unknown values are dropped at narrow time -- the client cannot pick a mode it does not recognize.
 */
export const conversationShareCapabilitiesWireSchema = z.object({
  ...conversationShareCapabilitiesBaseFields,
  schema_version: conversationShareSchemaVersionSchema,
  access_modes: z.array(z.string().trim().min(1)),
  allowed_artifacts: z.array(conversationShareAllowedArtifactShapeSchema),
});
export type ConversationShareCapabilitiesWire = z.infer<
  typeof conversationShareCapabilitiesWireSchema
>;

/** The internal shape after narrow: values are narrowed to the enums this side recognizes, and can stay strict from here. */
export const conversationShareCapabilitiesDataSchema = z
  .object({
    ...conversationShareCapabilitiesBaseFields,
    schema_version: conversationShareSchemaVersionSchema,
    access_modes: z.array(conversationShareAccessModeSchema),
    allowed_artifacts: z.array(
      z
        .object({
          type: conversationArtifactTypeSchema,
          extensions: z.array(z.string().trim().min(1)),
          mime_types: z.array(z.string().trim().min(1)),
        })
        .strict(),
    ),
  })
  .strict();
export type ConversationShareCapabilities = z.infer<typeof conversationShareCapabilitiesDataSchema>;

/**
 * Drop the artifact types and access modes the client does not recognize, and report the dropped values back to the caller for logging.
 *
 * Note that dropping is lossless only for 'values the client truly cannot produce/pick'. Once the client can extract an uploadable extension as a
 * preview candidate (see PREVIEW_FILE_TYPES in conversation-preview-artifacts) but has not added the corresponding type to
 * conversationArtifactTypeSchema, here a type the server clearly allows would be trimmed off, and the trimmed allowlist would then
 * be used to tell the user in turn 'this type is not supported' -- md was once misjudged in exactly this way. video/audio are an explicit exception used only for the internal preview
 * warning, and should not be added to the uploadable artifact enum.
 */
export function narrowConversationShareCapabilities(wire: ConversationShareCapabilitiesWire): {
  capabilities: ConversationShareCapabilities;
  unsupportedArtifactTypes: string[];
  unsupportedAccessModes: string[];
} {
  const supported: ConversationShareCapabilities["allowed_artifacts"] = [];
  const unsupportedArtifactTypes: string[] = [];
  for (const entry of wire.allowed_artifacts) {
    const type = conversationArtifactTypeSchema.safeParse(entry.type);
    if (type.success) supported.push({ ...entry, type: type.data });
    else if (!unsupportedArtifactTypes.includes(entry.type))
      unsupportedArtifactTypes.push(entry.type);
  }
  const accessModes: ConversationShareAccessMode[] = [];
  const unsupportedAccessModes: string[] = [];
  for (const mode of wire.access_modes) {
    const parsed = conversationShareAccessModeSchema.safeParse(mode);
    if (parsed.success) accessModes.push(parsed.data);
    else if (!unsupportedAccessModes.includes(mode)) unsupportedAccessModes.push(mode);
  }
  return {
    capabilities: { ...wire, access_modes: accessModes, allowed_artifacts: supported },
    unsupportedArtifactTypes,
    unsupportedAccessModes,
  };
}

export const conversationShareConfirmDataSchema = z.object({
  share_code: z.string().trim().min(1),
  share_url: z.string().url(),
  access_mode: conversationShareAccessModeSchema,
  expires_at: z.number().int().nonnegative(),
});
export type ConversationShareRecord = z.infer<typeof conversationShareConfirmDataSchema>;

// The outbound request stays strict: schema_version hardcodes this side's constant, and an extra field is our own bug.
export const conversationSharePreparationRequestSchema = z
  .object({
    client_request_id: z.string().trim().min(1),
    title: z.string().trim().min(1),
    schema_version: z.literal(CONVERSATION_SHARE_SCHEMA_VERSION),
    access_mode: conversationShareAccessModeSchema,
    payload_sha256: conversationShareSha256Schema,
    artifact_count: z.number().int().nonnegative(),
    /** The share validity duration; when omitted the server uses the default. Sent only when capabilities declared a range. */
    ttl_ms: z.number().int().positive().optional(),
    /** The source session ID (an opaque value, containing no path), returned only to the owner's management list for 'Jump to conversation'. */
    source_session_id: z.string().trim().min(1).max(128).optional(),
  })
  .strict();
export type ConversationSharePreparationRequest = z.infer<
  typeof conversationSharePreparationRequestSchema
>;

const conversationSharePreparationBaseFields = {
  preparation_id: z.string().trim().min(1),
  access_mode: conversationShareAccessModeSchema,
  expires_at: z.number().int().nonnegative(),
} as const;

export const conversationSharePreparationDataSchema = z.discriminatedUnion("status", [
  z.object({
    ...conversationSharePreparationBaseFields,
    status: z.literal("preparing"),
  }),
  z.object({
    ...conversationSharePreparationBaseFields,
    status: z.literal("confirmed"),
    share: conversationShareConfirmDataSchema,
  }),
]);
export type ConversationSharePreparation = z.infer<typeof conversationSharePreparationDataSchema>;

export const conversationShareArtifactUploadDataSchema = z.object({
  artifact_id: z.string().trim().min(1),
  size_bytes: z.number().int().nonnegative(),
  sha256: conversationShareSha256Schema,
  status: z.literal("uploaded"),
  safety_status: z.string().trim().min(1),
});
export type ConversationShareArtifactUpload = z.infer<
  typeof conversationShareArtifactUploadDataSchema
>;

const conversationShareIntegrityFields = {
  content_blocks_sha256: conversationShareSha256Schema.optional(),
  projection_sha256: conversationShareSha256Schema,
  artifact_set_sha256: conversationShareSha256Schema,
} as const;

/** The inbound integrity: non-strict, and the server later carrying an extra digest field should not kill the response. */
export const conversationShareIntegritySchema = z.object(conversationShareIntegrityFields);
export type ConversationShareIntegrity = z.infer<typeof conversationShareIntegritySchema>;

/**
 * The outbound integrity: strict. confirm submits only two digests (not including payload_sha256),
 * and an extra field is this side's bug, which must blow up on the spot rather than be sent to the wire.
 */
const conversationShareOutboundIntegritySchema = z
  .object(conversationShareIntegrityFields)
  .strict();

// The outbound request: rows use the formal row schema and are strict throughout -- the projection sent out must be something we fully understand.
export const conversationShareConfirmRequestSchema = z
  .object({
    selected_product_turn_ids: z.array(z.string().trim().min(1)).min(1),
    projection: z
      .object({
        rows: z.array(conversationRowSchema).min(1),
        content_blocks: z
          .array(conversationShareContentBlockSchema)
          .min(1)
          .max(SHARE_CONTENT_LIMITS.blocks)
          .optional(),
      })
      .strict(),
    integrity: conversationShareOutboundIntegritySchema,
    disclosure_confirmation: z
      .object({
        version: z.literal(1),
        accepted_at: z.number().int().nonnegative(),
        acknowledged_no_secret_detection: z.literal(true),
      })
      .strict(),
  })
  .strict();
export type ConversationShareConfirmRequest = z.infer<typeof conversationShareConfirmRequestSchema>;

const conversationSharePublicMetadataSchema = z.object({
  title: z.string(),
  access_mode: conversationShareAccessModeSchema,
  created_at: z.number().int().nonnegative(),
  expires_at: z.number().int().nonnegative(),
});

export const conversationSharePreviewArtifactSchema =
  conversationShareInboundArtifactDescriptorSchema.extend({
    // Public URLs enter links, media and fetch, and an API response is not allowed to start any other protocol.
    url: z
      .string()
      .url()
      .refine((url) => /^https?:\/\//iu.test(url)),
    url_expires_at: z.number().int().nonnegative(),
  });

/**
 * The inbound wire shape: rows is unknown[], degraded row by row by decodeConversationShareRows.
 *
 * The transport layer not understanding row semantics is deliberate -- otherwise an old client meeting one row of a new kind could not open the whole share.
 * The external type ConversationSharePreview is the 'after decoding' shape, and is not inferred from this schema.
 */
export const conversationSharePreviewDataSchema = z.object({
  schema_version: conversationShareSchemaVersionSchema,
  share: conversationSharePublicMetadataSchema,
  rows: z.array(z.unknown()),
  content_blocks: z.array(z.unknown()).optional(),
  artifacts: z.array(conversationSharePreviewArtifactSchema),
  integrity: conversationShareIntegritySchema,
});
export type ConversationSharePreviewWire = z.infer<typeof conversationSharePreviewDataSchema>;
export type ConversationSharePreview = Omit<ConversationSharePreviewWire, "rows"> & {
  rows: WireConversationRow[];
  /** The number of rows this side could not recognize and has skipped; when >0 the UI must give a soft prompt 'some content needs a Spark update to view'. */
  unsupportedRowCount: number;
};

export const conversationShareContinuationRequestSchema = z
  .object({
    schema_version: z.literal(CONVERSATION_SHARE_SCHEMA_VERSION),
    client_request_id: z.string().trim().min(1),
  })
  .strict();
export type ConversationShareContinuationRequest = z.infer<
  typeof conversationShareContinuationRequestSchema
>;

export const conversationShareContinuationArtifactSchema =
  conversationShareInboundArtifactDescriptorSchema.extend({
    download_url: conversationSharePreviewArtifactSchema.shape.url,
    download_url_expires_at: z.number().int().nonnegative(),
  });

export const conversationShareContinuationDataSchema = z.object({
  schema_version: conversationShareSchemaVersionSchema,
  import_grant_id: z.string().trim().min(1),
  import_grant_expires_at: z.number().int().nonnegative(),
  share: conversationSharePublicMetadataSchema.extend({
    share_id: z.string().trim().min(1),
  }),
  rows: z.array(z.unknown()),
  content_blocks: z.array(z.unknown()).optional(),
  artifacts: z.array(conversationShareContinuationArtifactSchema),
  integrity: conversationShareIntegritySchema,
});
export type ConversationShareContinuationWire = z.infer<
  typeof conversationShareContinuationDataSchema
>;
export type ConversationShareContinuation = Omit<ConversationShareContinuationWire, "rows"> & {
  rows: WireConversationRow[];
  /** The unparsed raw rows: saved as is when writing the read-only copy to disk, to avoid unknown fields being permanently erased by this side. */
  rawRows: readonly unknown[];
  /** The number of rows this side could not recognize and has skipped; when >0 the UI must give a soft prompt 'some content needs a Spark update to view'. */
  unsupportedRowCount: number;
};

/** The business error codes known to this side; the wire does no enum validation, and an unknown code keeps the server msg and falls to unknown. */
export const conversationShareKnownErrorCodeSchema = z.union([
  z.literal(3001),
  z.literal(3002),
  z.literal(3200),
  z.literal(3201),
  z.literal(3203),
  z.literal(3204),
  z.literal(3205),
  z.literal(3206),
  z.literal(3207),
  z.literal(3208),
  z.literal(3209),
  z.literal(3210),
  z.literal(3211),
  z.literal(3212),
  z.literal(3213),
  z.literal(3214),
  z.literal(3215),
  z.literal(3216),
  z.literal(3217),
  z.literal(3218),
]);
export type ConversationShareApiErrorCode = z.infer<typeof conversationShareKnownErrorCodeSchema>;

const SHARE_ERROR_KIND_BY_CODE = {
  3001: "invalid_contract",
  3002: "rate_limited",
  3200: "feature_disabled",
  3201: "authentication_required",
  3203: "unsupported_schema_version",
  3204: "invalid_contract",
  3205: "invalid_conversation",
  3206: "disclosure_required",
  3207: "unsafe_structure",
  3208: "artifact_not_allowed",
  3209: "limit_exceeded",
  3210: "upload_incomplete",
  3211: "not_found",
  3212: "expired",
  3213: "authentication_required",
  3214: "import_not_allowed",
  3215: "safety_check_pending",
  3216: "safety_check_rejected",
  3217: "safety_check_unavailable",
  3218: "revoked",
} as const satisfies Record<ConversationShareApiErrorCode, string>;

export type ConversationShareErrorKind =
  | (typeof SHARE_ERROR_KIND_BY_CODE)[ConversationShareApiErrorCode]
  | "service_unavailable"
  | "network"
  | "unknown";

/** The classification shared by desktop and web; error codes express business semantics, and an unknown code still judges a service fault by HTTP. */
export function classifyConversationShareError(
  status: number,
  code?: number,
): ConversationShareErrorKind {
  const known = conversationShareKnownErrorCodeSchema.safeParse(code);
  if (known.success) return SHARE_ERROR_KIND_BY_CODE[known.data];
  if (status === 401) return "authentication_required";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "service_unavailable";
  if (status === 403 || status === 404) return "not_found";
  if (status === 410) return "expired";
  if (status === 413) return "limit_exceeded";
  // An HTTP rejection and a broken response contract are separate; only a successful response lacking the contract is classified as invalid_contract.
  return status >= 200 && status < 300 && code === undefined ? "invalid_contract" : "unknown";
}

const rejectionCoordinateSchema = z
  .string()
  .min(1)
  .max(65)
  .regex(/^[A-Za-z0-9_.[\]~-]+$/u);
// The protocol cap of artifact_id is 128; after server-side sanitization a `~` may be appended. The coordinate cap of 65 must not be reused,
// otherwise a long ID would be dropped entirely, and the client could not look up which file it is.
const rejectionArtifactIdSchema = z
  .string()
  .min(1)
  .max(129)
  .regex(/^[A-Za-z0-9_.[\]~-]+$/u);
export const conversationShareRejectionSchema = z.object({
  rule: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z][a-z0-9_]*$/u),
  path: rejectionCoordinateSchema.optional().catch(undefined),
  field: rejectionCoordinateSchema.optional().catch(undefined),
  row_index: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional().catch(undefined),
  row_kind: rejectionCoordinateSchema.optional().catch(undefined),
  /** The artifact involved in a server rejection (the artifact_id chosen by the publisher), by which the client looks up the file name and the turn it belongs to. */
  artifact_id: rejectionArtifactIdSchema.optional().catch(undefined),
  /** The actual value and the limit of an over-limit rule. */
  actual: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional().catch(undefined),
  limit: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional().catch(undefined),
});
export type ConversationShareRejection = z.infer<typeof conversationShareRejectionSchema>;

export const conversationShareRequestIdSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9._:-]{1,128}$/u);

/**
 * The error envelope sets no enum for code: when the backend launches a new business code, an old client should still be able to get the server msg,
 * rather than the whole envelope failing to parse and degrading into an "HTTP 4xx" without context.
 */
export const conversationShareErrorEnvelopeSchema = z.object({
  code: z.number().int(),
  msg: z.string(),
  logid: conversationShareRequestIdSchema.optional().catch(undefined),
  data: conversationShareRejectionSchema.optional().catch(undefined),
});
export type ConversationShareErrorEnvelope = z.infer<typeof conversationShareErrorEnvelopeSchema>;

/**
 * Share validity options: the default value and the selectable range both come from the same capabilities used to execute the publish.
 * Returns undefined when the server does not declare a range, and the caller neither shows the choice nor sends ttl_ms.
 */
export interface ConversationShareTtlOptions {
  defaultMs: number;
  minMs: number;
  maxMs: number;
}

export function resolveConversationShareTtlOptions(
  capabilities: Pick<ConversationShareCapabilities, "ttl_ms" | "min_ttl_ms" | "max_ttl_ms">,
): ConversationShareTtlOptions | undefined {
  const { ttl_ms: defaultMs, min_ttl_ms: minMs, max_ttl_ms: maxMs } = capabilities;
  if (minMs === undefined || maxMs === undefined || minMs > maxMs) return undefined;
  if (defaultMs < minMs || defaultMs > maxMs) return undefined;
  return { defaultMs, minMs, maxMs };
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** The validity presets shared by publish and the management page; only values within the server range are shown, and the server default is merged in. */
export const CONVERSATION_SHARE_TTL_PRESETS_MS: readonly number[] = [
  HOUR_MS,
  DAY_MS,
  7 * DAY_MS,
  30 * DAY_MS,
];

export function conversationShareTtlChoices(options: ConversationShareTtlOptions): number[] {
  const choices = new Set(
    CONVERSATION_SHARE_TTL_PRESETS_MS.filter(
      (value) => value >= options.minMs && value <= options.maxMs,
    ),
  );
  choices.add(options.defaultMs);
  return [...choices].sort((left, right) => left - right);
}

/** The number of items per page of the management list; consistent with the server default, passed explicitly to avoid depending on the server default. Shared by Web and desktop. */
export const CONVERSATION_SHARE_MANAGE_PAGE_SIZE = 20;

/** The status of the management API can only be active/revoked; other values are treated as a contract error. */
export const conversationShareManagedStatusSchema = z.enum(["active", "revoked"]);
export type ConversationShareManagedStatus = z.infer<typeof conversationShareManagedStatusSchema>;

export const conversationShareManagedItemSchema = z.object({
  share_id: z.string().trim().min(1),
  share_code: z.string().trim().min(1),
  share_url: z.string().url(),
  title: z.string(),
  access_mode: conversationShareAccessModeSchema,
  status: conversationShareManagedStatusSchema,
  created_at: z.number().int().nonnegative(),
  expires_at: z.number().int().nonnegative(),
  /** The source session ID uploaded at publish time; old servers or old shares do not have this field. */
  source_session_id: z.string().min(1).optional(),
});
export type ConversationShareManagedItem = z.infer<typeof conversationShareManagedItemSchema>;

export const conversationShareManagedListSchema = z.object({
  items: z.array(conversationShareManagedItemSchema),
  next_cursor: z.string().min(1).optional(),
});
export type ConversationShareManagedList = z.infer<typeof conversationShareManagedListSchema>;

// The outbound request stays strict; carrying at least one field is guaranteed by the caller.
export const conversationShareManagedUpdateRequestSchema = z
  .object({
    access_mode: conversationShareAccessModeSchema.optional(),
    ttl_ms: z.number().int().positive().optional(),
  })
  .strict();
export type ConversationShareManagedUpdateRequest = z.infer<
  typeof conversationShareManagedUpdateRequestSchema
>;

export function createConversationShareSuccessEnvelopeSchema<TSchema extends z.ZodType>(
  dataSchema: TSchema,
) {
  return z.object({
    code: z.literal(0),
    // msg used to be z.literal(""): the day the backend returned an "ok" it would judge every successful response a contract error.
    msg: z.string(),
    data: dataSchema,
  });
}
