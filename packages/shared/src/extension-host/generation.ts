import { z } from "zod";
import { workspaceRefSchema } from "#src/extension-host/slots.js";

// Generation rate (docs/plugins/extension-host.md section 10). The only aggregation point is the Window Host:
// during streaming it is estimated from the stream.chunk character count, and after the request ends the accurate value comes from the provider usage. Only main turn requests are counted.

/** The streaming estimate is pushed at most once every 500ms per request. */
export const GENERATION_STREAMING_PUSH_INTERVAL_MS = 500;

export const generationMetricsSchema = z.strictObject({
  sessionId: z.string().min(1),
  workspace: workspaceRefSchema,
  requestId: z.string().min(1),
  model: z.strictObject({ providerId: z.string(), modelId: z.string() }),
  phase: z.enum(["streaming", "final"]),
  outputTokensPerSecond: z.number().nonnegative(),
  /** At final, the value reported by the provider. */
  outputTokens: z.number().nonnegative().optional(),
  /** Provided at final. */
  timeToFirstTokenMs: z.number().nonnegative().optional(),
});
export type GenerationMetrics = z.infer<typeof generationMetricsSchema>;
