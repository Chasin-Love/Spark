import { z } from "zod";

/** The in-memory credential issued by the Agent; Main's initId is used only for the port handshake. */
export const mcpAppInstanceSchema = z
  .object({
    runtimeId: z.string().min(1),
    generation: z.number().int().positive(),
    appIdentity: z.string().regex(/^[a-f0-9]{64}$/),
    token: z.string().min(1),
  })
  .strict();
export type McpAppInstance = z.infer<typeof mcpAppInstanceSchema>;
