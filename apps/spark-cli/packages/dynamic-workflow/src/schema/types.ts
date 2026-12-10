/**
 * The shared vocabulary of the schema subsystem: the JSON Schema subset types we "emit", and the violation
 * model the validator produces. The {@link JsonSchema} here is not general JSON Schema - it
 * corresponds exactly to the keyword set {@link synthesizeAskSchemas} can produce, and the validator only understands this subset.
 */

/** Any legal JSON value. The literals appearing in const/enum/default are all expressed with it. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

/** The JSON Schema primitive type labels we emit. The validator supports `integer` but the synthesis side never produces it. */
export type JsonSchemaType =
  | "string"
  | "number"
  | "integer"
  | "boolean"
  | "null"
  | "array"
  | "object";

/**
 * The JSON Schema subset we emit. The fields are a union of optional keywords: a concrete schema only uses the few
 * relevant to its shape (an object schema uses properties/required/additionalProperties,
 * a union uses enum or anyOf). The validator only handles the keywords appearing here.
 */
export interface JsonSchema {
  // structure
  type?: JsonSchemaType | JsonSchemaType[];
  const?: JsonValue;
  enum?: JsonValue[];
  anyOf?: JsonSchema[];
  // object
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean | JsonSchema;
  // array / tuple
  items?: JsonSchema;
  prefixItems?: JsonSchema[];
  minItems?: number;
  maxItems?: number;
  // string constraints
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  format?: string;
  // number constraints
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  // annotations
  description?: string;
  default?: JsonValue;
  // recursive types: references and the definition table
  $ref?: string;
  $defs?: Record<string, JsonSchema>;
}

/**
 * A single violation the validator produces, designed to go straight into a repair tool_result: one per line, carrying
 * the JSON path, the expectation (expected) and the actual (got).
 */
export interface Violation {
  /** The JSON path of the violation, like `$`, `$.foo`, `$.items[0]`. */
  path: string;
  /** A short description of the expected shape/value. */
  expected: string;
  /** A short description of the value actually got. */
  got: string;
}

/** The synthesis-side diagnostic codes. 9001 is already taken by the facade-siting rule (see analysis/sites.ts). */
export const SCHEMA_DIAGNOSTIC_CODE = 9002;

/**
 * The union member-count cap. Beyond it a union is treated as a "pathologically wide union" and diagnosed at the ask site.
 *
 * 100 chosen: it both accommodates reasonable enums (status codes, country codes and other common enums sit far below) and blocks
 * the obviously runaway-type cases. Applies to both literal-union (-> enum) and general-union (-> anyOf) member counts.
 *
 * What actually triggers it is usually not a hand-written giant union, but the cartesian product the checker produces expanding a template
 * literal type - for example `` `${Dir}-${Size}` `` expands into the literal union of all combinations,
 * and a few crossed dimensions explode.
 */
export const MAX_UNION_MEMBERS = 100;
