import { z } from "zod";

export const forgeProtocolTraceSchema = z
  .object({
    traceId: z.string().min(1).optional(),
    parentId: z.string().min(1).optional(),
    spanId: z.string().min(1).optional(),
    traceparent: z.string().min(1).optional(),
  })
  .strict();
export type ForgeProtocolTrace = z.infer<typeof forgeProtocolTraceSchema>;
