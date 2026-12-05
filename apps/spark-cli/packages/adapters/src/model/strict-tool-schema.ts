// ============================================================
// Anthropic strict tool schema: eligibility judgment + subset folding
// ============================================================
// Anthropic \`strict: true\` uses constrained decoding to guarantee tool_use.input exactly satisfies input_schema,
// but accepts only a subset of JSON Schema (the API docs' "JSON Schema Limitations"):
//   Supported: object/array/string/integer/number/boolean/null, enum/const/anyOf/allOf,
//         a set of string formats, \`additionalProperties: false\` (all object fields required).
//   Not supported: numeric constraints (minimum/maximum/multipleOf), string length constraints, complex array constraints, recursive \$ref,
//         \`additionalProperties\` taking values other than false.
// This module turns an ordinary schema into an equivalent in the strict subset: foldable constraints are **folded into description** (the model still reads them,
// and the engine-side validator still enforces them); unfoldable shapes return undefined (the caller sends as-is, without strict).
// The first user is the dwf mono sub-agent's typed \`submit_result\`.

import type { JsonSchema } from "@spark/contracts";

/** The string formats strict mode knows; other formats fold into description.*/
const STRICT_STRING_FORMATS = new Set([
  "date-time",
  "time",
  "date",
  "duration",
  "email",
  "hostname",
  "uri",
  "ipv4",
  "ipv6",
  "uuid",
]);

/** The keywords folded into description, with their phrasing.*/
const FOLDED_KEYWORDS: Record<string, (value: unknown) => string> = {
  minimum: (v) => `minimum ${String(v)}`,
  maximum: (v) => `maximum ${String(v)}`,
  exclusiveMinimum: (v) => `greater than ${String(v)}`,
  exclusiveMaximum: (v) => `less than ${String(v)}`,
  multipleOf: (v) => `multiple of ${String(v)}`,
  minLength: (v) => `at least ${String(v)} characters`,
  maxLength: (v) => `at most ${String(v)} characters`,
  pattern: (v) => `must match /${String(v)}/`,
  minItems: (v) => `at least ${String(v)} items`,
  maxItems: (v) => `at most ${String(v)} items`,
  default: (v) => `default ${JSON.stringify(v)}`,
};

/**
 * Judges whether a modelId is an Anthropic first-party direct model (bare \`claude-\` prefix; \`anthropic/claude-...\` style
 * gateway-routed IDs do not count). Only first-party models go strict. A compatible gateway may reject unfamiliar tool fields, so
 * eligibility judgment and the provider capability boundary must stay separate; when eligibility cannot be confirmed, ordinary schema behavior applies.
 */
export function isAnthropicFirstPartyModelId(modelId: string | undefined): boolean {
  return typeof modelId === "string" && modelId.startsWith("claude-");
}

/**
 * Converts a schema into an equivalent in the strict subset; returns undefined when the shape is inexpressible.
 *
 * Inexpressible = \`\$ref\`/\`\$defs\` (recursive), \`additionalProperties\` as a schema (Record<string, T>),
 * empty schema \`{}\` (\`unknown\`, no type to constrain), tuple (\`prefixItems\`). Foldable = FOLDED_KEYWORDS
 * plus \`format\`s outside strict. Objects default to \`additionalProperties: false\` (the synthesis side already emits it).
 */
export function toStrictToolSchema(schema: JsonSchema): JsonSchema | undefined {
  const out = strictNode(schema);
  return out === INELIGIBLE ? undefined : out;
}

const INELIGIBLE = Symbol("ineligible");
type StrictNode = JsonSchema | typeof INELIGIBLE;

function strictNode(node: JsonSchema): StrictNode {
  if ("$ref" in node || "$defs" in node || "prefixItems" in node) return INELIGIBLE;

  const notes: string[] = [];
  const out: JsonSchema = {};
  for (const [key, value] of Object.entries(node)) {
    const fold = FOLDED_KEYWORDS[key];
    if (fold !== undefined) {
      notes.push(fold(value));
      continue;
    }
    if (key === "format" && typeof value === "string" && !STRICT_STRING_FORMATS.has(value)) {
      notes.push(`format ${value}`);
      continue;
    }
    out[key] = value;
  }

  // Recursion: properties / items / anyOf / allOf / additionalProperties.
  if (isRecord(out.properties)) {
    const properties: Record<string, JsonSchema> = {};
    for (const [name, child] of Object.entries(out.properties)) {
      if (!isRecord(child)) return INELIGIBLE;
      const strictChild = strictNode(child);
      if (strictChild === INELIGIBLE) return INELIGIBLE;
      properties[name] = strictChild;
    }
    out.properties = properties;
  }
  if (isRecord(out.items)) {
    const items = strictNode(out.items);
    if (items === INELIGIBLE) return INELIGIBLE;
    out.items = items;
  }
  for (const combinator of ["anyOf", "allOf"] as const) {
    const branches = out[combinator];
    if (!Array.isArray(branches)) continue;
    const strictBranches: JsonSchema[] = [];
    for (const branch of branches) {
      if (!isRecord(branch)) return INELIGIBLE;
      const strictBranch = strictNode(branch);
      if (strictBranch === INELIGIBLE) return INELIGIBLE;
      strictBranches.push(strictBranch);
    }
    out[combinator] = strictBranches;
  }

  const types = Array.isArray(out.type) ? out.type : out.type === undefined ? [] : [out.type];
  if (types.includes("object")) {
    // Record<string, T>: additionalProperties is a schema, which the strict subset cannot express.
    if (isRecord(out.additionalProperties)) return INELIGIBLE;
    if (out.additionalProperties !== false) out.additionalProperties = false;
    if (!isRecord(out.properties)) out.properties = {};
  }
  // Empty schema (unknown): nothing to constrain, and strict does not accept it.
  if (Object.keys(out).length === 0 && notes.length === 0) return INELIGIBLE;

  if (notes.length > 0) {
    const existing = typeof out.description === "string" ? out.description.trim() : "";
    const folded = notes.join("; ");
    out.description = existing.length > 0 ? `${existing} (${folded})` : folded;
  }
  return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
