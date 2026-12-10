import type {
  JsonSchema,
  ModelInputMessage,
  ModelId,
  ModelProviderId,
  ModelStreamEvent,
  ModelTextResult,
  ModelToolContract,
} from "./index.js";
import { modelSelectionSchema, type ModelSelection } from "@spark/shared/model-selection";
import type { ModelPropertiesData, ModelOptionSpecsData } from "@spark/shared/model-config";
import type { ToolSearchCapability } from "../tools/tool-search.js";

export type { ModelSelection } from "@spark/shared/model-selection";

// Keeps only the CLI public type names; fields come from the same data Schema, and Provider config definitions are not copied.
export type {
  ModelInputFormatData as ModelInputFormat,
  ModelOutputFormatData as ModelOutputFormat,
  EnumOptionSpecData as EnumOptionSpec,
  LimitOptionSpecData as LimitOptionSpec,
} from "@spark/shared/model-config";
export type ModelOptionSpecs = ModelOptionSpecsData;
export type ModelProperties = ModelPropertiesData;
export type ModelPropertiesInput = ModelProperties;

export interface ModelOptions {
  reasoningLevel?: string;
  maxOutputTokens?: number;
}

export interface ModelRequest {
  toolSearchEnabled?: boolean;
  messages: ModelInputMessage[];
  tools?: ModelToolContract[];
  responseJsonSchema?: JsonSchema;
  options?: ModelOptions;
  abortSignal?: AbortSignal;
}

// The first phase reuses the result and stream event fields already normalized by the Provider SDK;
// the old names stay only at the Adapter compatibility boundary, and business callers uniformly use the two names below.
export type ModelResult = ModelTextResult;
export type ModelEvent = ModelStreamEvent;

export interface Model {
  readonly requestCapabilities?: {
    readonly toolSearch?: ToolSearchCapability;
    /** True when the protocol merges a tool result with the following user text into one message; the projection merges the trailing reminder into the tool result accordingly. */
    readonly foldRemindersIntoToolResults?: boolean;
    /** True when the protocol request drops replies that have no tool call and no visible content (only thinking and blank text); the projection deletes such replies first. */
    readonly dropReasoningOnlyOrBlankAssistants?: boolean;
  };
  readonly providerId: ModelProviderId;
  readonly modelId: ModelId;
  readonly displayName?: string;
  readonly properties: ModelProperties;
  readonly optionSpecs: ModelOptionSpecs;
  readonly options: ModelOptions;

  bind(options?: ModelOptions): Model;
  generateText(request: ModelRequest): Promise<ModelResult>;
  streamText(request: ModelRequest): AsyncIterable<ModelEvent>;
}

/** The data fields of a Model (call methods excluded). */
export type ModelDescriptor = Omit<Model, "bind" | "generateText" | "streamText">;

// The key table is type-forced to be complete: adding a data field to Model without registering it here fails type checking.
const MODEL_DESCRIPTOR_KEYS = {
  requestCapabilities: true,
  providerId: true,
  modelId: true,
  displayName: true,
  properties: true,
  optionSpecs: true,
  options: true,
} as const satisfies Record<keyof ModelDescriptor, true>;

/**
 * A decorator wrapping a Model uses it to copy every data field and implements only the call methods itself.
 * Fix reason: when decorators copied fields by hand, the off-peak wrapper missed the later-added requestCapabilities, so the off-peak turn did not merge into
 * tool_result and ToolSearch was treated as protocol-unsupported - two request shapes in one session.
 */
export function modelDescriptorOf(model: Model): ModelDescriptor {
  const descriptor: Partial<Record<keyof ModelDescriptor, unknown>> = {};
  for (const key of Object.keys(MODEL_DESCRIPTOR_KEYS) as Array<keyof ModelDescriptor>) {
    if (model[key] !== undefined) descriptor[key] = model[key];
  }
  return descriptor as ModelDescriptor;
}

/** Validates the current ModelSelection value; the old database format converts only in a versioned migration, never by fallback on ordinary reads. */
export function parseModelSelectionValue(value: unknown): ModelSelection | undefined {
  const parsed = modelSelectionSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
