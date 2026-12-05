import { createHash } from "node:crypto";

import {
  conversationShareConfirmRequestSchema,
  type ConversationShareArtifactDescriptor,
  type ConversationShareConfirmRequest,
} from "@spark/shared";

type ConversationShareConfirmRequestBase = Omit<ConversationShareConfirmRequest, "integrity"> & {
  artifacts: ConversationShareArtifactDescriptor[];
};

function assertValidUnicode(value: string): void {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        throw new TypeError("Conversation share JSON contains invalid Unicode");
      }
      index += 1;
      continue;
    }
    if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      throw new TypeError("Conversation share JSON contains invalid Unicode");
    }
  }
}

function canonicalizeValue(value: unknown): string {
  if (value === null) return "null";

  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "number": {
      if (!Number.isFinite(value)) {
        throw new TypeError("Conversation share JSON numbers must be finite");
      }
      return JSON.stringify(value);
    }
    case "string":
      assertValidUnicode(value);
      return JSON.stringify(value);
    case "object": {
      if (Array.isArray(value)) {
        return `[${value.map((entry) => canonicalizeValue(entry)).join(",")}]`;
      }

      const record = value as Record<string, unknown>;
      const entries = Object.keys(record)
        .sort()
        .map((key) => {
          assertValidUnicode(key);
          const entry = record[key];
          if (entry === undefined) {
            throw new TypeError("Conversation share JSON cannot contain undefined values");
          }
          return `${JSON.stringify(key)}:${canonicalizeValue(entry)}`;
        });
      return `{${entries.join(",")}}`;
    }
    default:
      throw new TypeError(`Conversation share JSON cannot contain ${typeof value}`);
  }
}

export function canonicalizeConversationShareJson(value: unknown): string {
  return canonicalizeValue(value);
}

export function sha256ConversationShareJson(value: unknown): string {
  return createHash("sha256")
    .update(canonicalizeConversationShareJson(value), "utf8")
    .digest("hex");
}

export function buildConversationShareConfirmRequest(
  input: ConversationShareConfirmRequestBase,
): ConversationShareConfirmRequest {
  const artifacts = [...input.artifacts].sort((left, right) =>
    left.artifact_id.localeCompare(right.artifact_id),
  );
  const projectionSha256 = sha256ConversationShareJson(input.projection.rows);
  const artifactSetSha256 = sha256ConversationShareJson(artifacts);
  const { artifacts: _artifacts, ...confirmRequest } = input;

  return conversationShareConfirmRequestSchema.parse({
    ...confirmRequest,
    integrity: {
      ...(input.projection.content_blocks === undefined
        ? {}
        : { content_blocks_sha256: sha256ConversationShareJson(input.projection.content_blocks) }),
      projection_sha256: projectionSha256,
      artifact_set_sha256: artifactSetSha256,
    },
  });
}

/**
 * Fields that exist only when the server issues a signed URL, and take no part in the artifact set digest.
 *
 * This is a list of "fields the server attaches at read time", not an allowlist of "fields this side knows" -- the two point in opposite directions,
 * and choosing the former is what matches version skew:
 * - A newer publisher adds a field to the descriptor -> it enters server storage and also the digest the server computes,
 *   and an old importer computing from the raw value includes it as well, so the hashes match (exactly the direction to preserve);
 * - If changed to project by the fields this side knows, that new field would be cut off, and the hashes would immediately disagree.
 *
 * The cost: when the server later adds a field to the read response (rather than echoing uploaded content), it must be added to this list in sync,
 * otherwise the digests disagree. That counts as the server violating the revision contract (continuation integrity is defined on
 * the descriptor set), with unmistakable symptoms, and the fix is to add one key here.
 */
const ARTIFACT_URL_KEYS = ["download_url", "download_url_expires_at", "url", "url_expires_at"];

function artifactIdOf(value: unknown): string {
  const id = (value as { artifact_id?: unknown } | null)?.artifact_id;
  return typeof id === "string" ? id : "";
}

function stripArtifactUrls(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const stripped: Record<string, unknown> = { ...(value as Record<string, unknown>) };
  for (const key of ARTIFACT_URL_KEYS) delete stripped[key];
  return stripped;
}

/**
 * Re-verifies the two digests using the rows / artifacts **sent by the server as is**.
 *
 * The key point is the "raw value": this used to take the zod parse output, and zod strips unknown fields by default, so as soon as the publisher
 * added one optional field to a row, the hash recomputed by an old importer would necessarily disagree, reporting "share file verification
 * failed" -- an alert that looks like tampering, plus a retry button that can never succeed.
 *
 * After verification is done on the raw bytes, integrity is fully decoupled from schema awareness: the schema can evolve additively and freely, and
 * a hash mismatch again means what it was meant to mean -- the content was really altered or corrupted.
 */
export function verifyConversationShareIntegrity(input: {
  rawRows: unknown;
  rawContentBlocks?: unknown;
  rawArtifacts: unknown;
  integrity: {
    projection_sha256: string;
    artifact_set_sha256: string;
    content_blocks_sha256?: string;
  };
}): boolean {
  const artifacts = Array.isArray(input.rawArtifacts)
    ? [...(input.rawArtifacts as unknown[])]
        .sort((left, right) => artifactIdOf(left).localeCompare(artifactIdOf(right)))
        .map(stripArtifactUrls)
    : input.rawArtifacts;
  return (
    (input.rawContentBlocks === undefined
      ? input.integrity.content_blocks_sha256 === undefined
      : sha256ConversationShareJson(input.rawContentBlocks) ===
        input.integrity.content_blocks_sha256) &&
    sha256ConversationShareJson(input.rawRows) === input.integrity.projection_sha256 &&
    sha256ConversationShareJson(artifacts) === input.integrity.artifact_set_sha256
  );
}
