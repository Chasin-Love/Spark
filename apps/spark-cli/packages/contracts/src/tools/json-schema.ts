// ============================================================
// Zod -> provider-neutral JSON Schema for tool contracts
// ============================================================

import { z } from "zod";
import type { JsonSchema } from "../model/index.js";

export const TOOL_JSON_SCHEMA_VERSION = "https://json-schema.org/draft/2020-12/schema";

// A temporary marker on anyOf / allOf branches, valued undefined. zod merges branches holding only type into `type: [...]`;
// with this key a branch is no longer "type only", and the `anyOf: [{type}, {type: "null"}]` shape is preserved;
// zod does one JSON serialization at generation end, and undefined-valued keys disappear with it.
const KEEP_BRANCH_KEY = "x-forge-keep-branch";

type ZodNode = z.core.$ZodType;
type JsonNode = Record<string, unknown>;

/**
 * Turns a tool zod schema into the JSON Schema sent to the model; rules in
 * docs/design/v2/tool/00-tool-change-chain.md "tool JSON Schema generation". Every tool schema in contracts goes through here,
 * runtime validation and the provider-visible parameters come from the same zod definition. Types JSON Schema cannot express fail loudly under zod default
 * `unrepresentable: "throw"`.
 * The reason for the fix: it once errored with `"any"` plus a hand-written type list, and the list missed types like undefined, which silently became `{}`.
 */
export function toToolJsonSchema(schema: ZodNode): JsonSchema {
  return z.toJSONSchema(schema, {
    override: ({ zodSchema, jsonSchema }) => normalizeNode(zodSchema, jsonSchema as JsonNode),
  }) as JsonSchema;
}

function normalizeNode(schema: ZodNode, node: JsonNode): void {
  if (schema._zod.def.type === "union" && node.oneOf !== undefined) {
    node.anyOf = node.oneOf;
    delete node.oneOf;
  }
  markBranches(node.anyOf);
  markBranches(node.allOf);
  moveMetadataFirst(schema, node);
}

function markBranches(branches: unknown): void {
  if (!Array.isArray(branches)) return;
  for (const branch of branches) {
    if (branch && typeof branch === "object") (branch as JsonNode)[KEEP_BRANCH_KEY] = undefined;
  }
}

// Metadata keys like description come first; the rest keep zod output order.
function moveMetadataFirst(schema: ZodNode, node: JsonNode): void {
  const metadata = z.globalRegistry.get(schema);
  if (!metadata) return;
  for (const key of Object.keys(node)) {
    if (Object.hasOwn(metadata, key)) continue;
    const value = node[key];
    delete node[key];
    node[key] = value;
  }
}
