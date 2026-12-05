import type { RequestVerificationReason } from "@spark/shared";
import { generateText as aiGenerateText, streamText as aiStreamText } from "ai";
import type {
  ModelProperties,
  ModelRequestAuth,
  ModelRequestSessionFeature,
  ModelTextRequest,
  TraceContext,
} from "@spark/contracts";
import type { SparkProviderAccountAccess } from "@spark/shared";
import type { AiSdkResolvedModel } from "./model-execution.js";

export type AiSdkGenerateTextOptions = Parameters<typeof aiGenerateText>[0];
export type AiSdkGenerateTextResult = Awaited<ReturnType<typeof aiGenerateText>>;
export type AiSdkStreamTextOptions = Parameters<typeof aiStreamText>[0];
export type AiSdkStreamTextResult = ReturnType<typeof aiStreamText>;
export type ResolvedAiSdkModel = AiSdkResolvedModel & {
  properties: ModelProperties;
  accountAccess?: SparkProviderAccountAccess;
};

export interface AiSdkModelRuntime {
  generateText(options: AiSdkGenerateTextOptions): Promise<AiSdkGenerateTextResult>;
  streamText(options: AiSdkStreamTextOptions): AiSdkStreamTextResult;
}

export interface AiSdkModelTextRequest extends ModelTextRequest {
  abortSignal?: AbortSignal;
  traceContext?: TraceContext;
  // Start Plan account auth material refreshes per attempt; an adapter-internal retry is also a real model request,
  // so core/host must get a refresh chance before every attempt is sent.
  refreshRuntimeHeadersBeforeAttempt?: (input: {
    accountAccess?: SparkProviderAccountAccess;
    expectedAccountScope?: string;
    rejectedProjectTokenFingerprint?: string;
    attempt: number;
    reason?: RequestVerificationReason;
    abortSignal?: AbortSignal;
    providerId: string;
    modelId: string;
    traceContext?: TraceContext;
  }) => Promise<{
    headersApplied: boolean;
    requestAuth?: ModelRequestAuth;
  }>;
  // Adapter tests and dev mode often load source files directly; here the SSE idle-timeout increment sequence passed through by core recovery is caught explicitly.
  streamIdleTimeoutRetryNumber?: number;
  // The same source-file load boundary also needs the compact-specific provider stream boundary caught explicitly,
  // so the adapter's standalone typecheck does not lose that runtime-only field when contracts build output is not yet refreshed.
  preserveProviderStreamBoundaries?: boolean;
  // The runtime layer's session capability labels reach the adapter only via the call context (docs/design/v2/model/session-features-header.md),
  // not as part of the business ModelTextRequest; here they are caught when the runner expands the call context.
  modelRequestSessionFeatures?: readonly ModelRequestSessionFeature[];
}

export const defaultRuntime: AiSdkModelRuntime = {
  generateText: aiGenerateText,
  streamText: aiStreamText,
};
