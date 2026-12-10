/**
 * The redaction chokepoint for telemetry text and model identity.
 *
 * The exception / api / click events ARMS collects automatically, and the free-text fields in custom events, may all contain
 * local paths, emails, full URLs and credentials. This provides a pure-function implementation, shared by the `beforeReport` of desktop main and
 * the renderer-side telemetry, so each telemetry point does not write its own copy of the patterns.
 *
 * The patterns stay consistent with `apps/spark-cli/packages/telemetry/src/error-sanitizer.ts` of the CLI; the two sit in different
 * workspaces and must not depend on each other, so when extending either side the other must be synced.
 */

import { decodeCustomModelValue } from "./custom-model-value.js";
import { migrateLegacyModelProviderId } from "./legacy-model-provider-identity.js";
import { isBuiltinModelProviderId } from "./model-provider-types.js";
import { OFFICIAL_GLM_MODEL_IDS } from "./official-glm-model-id.js";

/** The default per-field limit; an over-long single ARMS field is truncated or rejected, so truncating proactively ensures the key head gets through. */
export const TELEMETRY_TEXT_MAX_LENGTH = 2_048;

/** The input limit before redaction: an error may carry a whole response body, so truncate with a bound first and then clean with regexes, to avoid unbounded CPU cost. */
const TELEMETRY_TEXT_SCAN_LIMIT = 4_096;

/** The maximum length of a route segment kept verbatim; any longer segment is treated as untrusted content. */
const TELEMETRY_ROUTE_SEGMENT_MAX_LENGTH = 128;

export interface RedactTelemetryTextOptions {
  /** The output limit, defaulting to {@link TELEMETRY_TEXT_MAX_LENGTH}. */
  maxLength?: number;
}

/**
 * Clean free text into a reportable form: strip the query from URLs, normalize paths/emails/credentials into placeholders, and truncate with a bound.
 *
 * It acts only on the reported copy; error display, local logs, crash archives and classification logic must keep using the original value.
 */
export function redactTelemetryText(
  value: string | undefined | null,
  options: RedactTelemetryTextOptions = {},
): string {
  if (typeof value !== "string" || !value) {
    return "";
  }

  const maxLength = options.maxLength ?? TELEMETRY_TEXT_MAX_LENGTH;
  const redacted = value
    .slice(0, TELEMETRY_TEXT_SCAN_LIMIT)
    .replace(/\bhttps?:\/\/[^\s"'<>]+/giu, (match) => redactTelemetryUrl(match))
    .replace(
      /(\bauthorization\b["']?\s*[:=])\s*(?:(?:Bearer|Basic)\s+)?[^\s,"'};]+/giu,
      "$1 {redacted}",
    )
    .replace(
      /([?&](?:api[_-]?key|token|access[_-]?token|authorization|password|passwd|secret|cookie|session)=)[^&\s]+/giu,
      "$1{redacted}",
    )
    .replace(
      /(["']?(?:api[_-]?key|token|access[_-]?token|password|passwd|secret|client[_-]?secret|cookie|set-cookie|session)["']?\s*[:=]\s*["']?)(?!\{redacted\})[^\s,"'};]+/giu,
      "$1{redacted}",
    )
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/giu, "$1 {redacted}")
    .replace(/\b(?:sk|rk|pk)-[A-Za-z0-9_-]{12,}\b/giu, "{secret}")
    .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/gu, "{secret}")
    .replace(/\bAKIA[A-Z0-9]{16}\b/gu, "{secret}")
    .replace(/\bAIza[0-9A-Za-z_-]{30,}\b/gu, "{secret}")
    .replace(/\b[^/@\s]+@[^/@\s]+\.[^/@\s]+\b/gu, "{email}")
    // Reason for the fix: absolute paths in crash/exception messages carry the local username and workspace directory name, and must be normalized before leaving the machine.
    .replace(/\/(?:private\/)?(?:var\/folders|tmp)\/[^\s:;,)\]}]+/gu, "{path}")
    .replace(
      /\/(?:Users|home|root|workspace|workspaces|Volumes)\/[^/\s]+(?:\/[^\s:;,)\]}]+)*/gu,
      "{path}",
    )
    .replace(/\b[A-Za-z]:\\[^\\\s]+(?:\\[^\s:;,)\]}]+)*/gu, "{path}")
    .replace(/\p{Cc}+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();

  return redacted.slice(0, maxLength);
}

/**
 * Clean a URL into `protocol//host` plus a normalized route; drop the query and fragment.
 *
 * `file://` and local absolute paths are normalized to `local_file`, `blob:` / `data:` keep only the protocol marker,
 * and when it cannot be parsed it returns `unknown`, and does not fall back to the original value.
 */
export function redactTelemetryUrl(value: string | undefined | null): string {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) {
    return "unknown";
  }
  if (/^blob:/iu.test(raw)) {
    return "blob";
  }
  if (/^data:/iu.test(raw)) {
    return "data";
  }
  // Root cause of the bug: enumerating common root directories would miss legitimate POSIX absolute paths such as /opt, /root and /mnt.
  if (/^file:/iu.test(raw) || /^[a-zA-Z]:[\\/]/u.test(raw) || raw.startsWith("/")) {
    return "local_file";
  }

  try {
    // Root cause of the bug: adding `https://` unconditionally would let plain text such as `!!!` be parsed by the URL parser as a host and echoed back as is.
    // Only input that carries a scheme itself, or really looks like host[:port][/path], enters parsing.
    const candidate = raw.includes("://")
      ? raw
      : /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?(?:[/?#]|$)/iu.test(raw)
        ? `https://${raw}`
        : "";
    if (!candidate) {
      return "unknown";
    }
    const parsed = new URL(candidate);
    if (parsed.protocol === "file:" || !parsed.host) {
      return "local_file";
    }
    const route = parsed.pathname
      .split("/")
      .map((segment) => redactTelemetryRouteSegment(segment))
      .join("/");
    return `${parsed.protocol}//${parsed.host}${route}`;
  } catch {
    return "unknown";
  }
}

function redactTelemetryRouteSegment(segment: string): string {
  if (!segment) {
    return segment;
  }
  if (
    // Emails, long numeric IDs, hashes and UUIDs are all high-cardinality identities, and must not stay in the route as they are.
    /@/u.test(segment) ||
    /^\d{7,}$/u.test(segment) ||
    /^[0-9a-f]{16,}$/iu.test(segment) ||
    /^[0-9a-f]{8}-[0-9a-f-]{27,}$/iu.test(segment)
  ) {
    return "{segment}";
  }
  return segment.slice(0, TELEMETRY_ROUTE_SEGMENT_MAX_LENGTH);
}

/** Historical built-in models outside the official GLM list; they are still stable IDs published by Spark itself, not user-named. */
const TELEMETRY_LEGACY_BUILTIN_MODEL_IDS: readonly string[] = ["charglm-4", "codegeex-4", "emohaa"];

/**
 * The telemetry model allowlist: only the built-in stable model IDs here may enter telemetry as they are.
 *
 * The allowlist is independent of the runtime catalog the account returns, but takes the manually maintained official GLM list as its source:
 * reason for the fix: a hand-copied list used to miss GLM-5.3 / GLM-5.3-Flash / GLM-5V-Turbo, so the flagship models were all written as `custom` in
 * plan_* / perf_ui_*. Once derived from the official list, the two places no longer drift apart separately.
 */
export const TELEMETRY_SAFE_BUILTIN_MODEL_IDS: ReadonlySet<string> = new Set([
  ...OFFICIAL_GLM_MODEL_IDS.map((id) => id.toLowerCase()),
  ...TELEMETRY_LEGACY_BUILTIN_MODEL_IDS,
]);

export type TelemetryProviderScope = "builtin" | "custom" | "unknown";

export interface TelemetryProviderIdentity {
  providerId: string;
  providerScope: TelemetryProviderScope;
}

/**
 * The old report identities (`builtin:zai` / `builtin:zai-start-plan` etc.) are Spark's own fixed IDs.
 *
 * Reason for the fix: when the V4 supervisor projects /report detail, it maps the runtime
 * `account:*` to these old identities with legacyTelemetryProviderId, and plan_ttft / perf_ui_* reuse the same detail. Recognizing only `account:*`
 * would make all built-in users be treated as a custom provider and normalized to `custom`. Reuse the one-way migration table of shared to decide,
 * and an unknown `builtin:` prefix is still treated as custom, so nothing can sneak in via the prefix.
 */
function isLegacyBuiltinTelemetryProviderId(providerId: string): boolean {
  const migrated = migrateLegacyModelProviderId(providerId);
  return migrated !== undefined && migrated !== providerId;
}

/** A built-in provider keeps its stable ID; a custom provider is named by the user, and reporting it as is would leak a private name and create high cardinality. */
export function resolveTelemetryProviderScope(
  providerId: string | undefined | null,
): TelemetryProviderIdentity {
  const normalized = providerId?.trim();
  if (!normalized) {
    return { providerId: "", providerScope: "unknown" };
  }
  if (isBuiltinModelProviderId(normalized) || isLegacyBuiltinTelemetryProviderId(normalized)) {
    return { providerId: normalized, providerScope: "builtin" };
  }
  return { providerId: "custom", providerScope: "custom" };
}

/**
 * Strip the bare model ID out of a `custom:<providerId>:<modelName>` encoded value or a `<providerId>/<modelId>` composite value.
 * A bare ID is used only to look up the allowlist; whatever the provider part is, it never enters telemetry as is.
 */
function extractBareModelId(value: string): string {
  const decoded = decodeCustomModelValue(value);
  if (decoded) {
    return decoded.modelName ?? "";
  }
  const separator = value.indexOf("/");
  return separator > 0 ? value.slice(separator + 1) : value;
}

/**
 * Keep only the built-in model IDs inside the allowlist.
 *
 * Models of a custom provider, and models under a built-in provider that miss the allowlist, are uniformly written as `custom`;
 * when the provider scope is unknown or the model is missing, an empty string is written, consistent with the existing blank convention.
 */
export function resolveTelemetryModelId(
  providerScope: TelemetryProviderScope,
  modelId: string | undefined | null,
): string {
  const normalized = modelId?.trim();
  if (!normalized || providerScope === "unknown") {
    return "";
  }
  if (providerScope === "custom") {
    return "custom";
  }
  // Reason for the fix: the detail.model_name projected by the supervisor is a `<providerId>/<modelId>` composite value or a
  // `custom:` encoded value, and looking up the allowlist with the whole string necessarily misses; strip the bare model ID first and then decide.
  const bareModelId = extractBareModelId(normalized).toLowerCase();
  return TELEMETRY_SAFE_BUILTIN_MODEL_IDS.has(bareModelId) ? bareModelId : "custom";
}

/**
 * Normalize the scenario where "only one model value is available, with no separate provider field".
 *
 * Three forms are supported: the `custom:<providerId>[:<modelName>]` encoded value, the `<providerId>/<modelId>` composite value and
 * the bare model ID. A bare ID is judged directly by the allowlist, and a miss is always downgraded to `custom`; this is exactly the requirement that
 * "a newly added built-in model not yet in the allowlist must downgrade by default", so the caller does not need to pass the provider separately.
 */
export function sanitizeTelemetryModelValue(value: string | undefined | null): string {
  const normalized = value?.trim();
  if (!normalized) {
    return "";
  }

  // The `custom:` prefix itself means a non-built-in provider, so it can be decided without decoding the user-given name.
  const decoded = decodeCustomModelValue(normalized);
  if (decoded) {
    return resolveTelemetryModelId(
      resolveTelemetryProviderScope(decoded.providerId).providerScope,
      decoded.modelName,
    );
  }

  const separator = normalized.indexOf("/");
  if (separator > 0) {
    const { providerScope } = resolveTelemetryProviderScope(normalized.slice(0, separator));
    return resolveTelemetryModelId(providerScope, normalized.slice(separator + 1));
  }

  return resolveTelemetryModelId("builtin", normalized);
}
