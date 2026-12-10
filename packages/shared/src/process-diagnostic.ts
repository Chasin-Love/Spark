import { z } from "zod";

// In early startup or on a protocol fault stdout is not yet available, and process diagnostics use an independent single-line stderr contract.
export const SPARK_PROCESS_DIAGNOSTIC_PREFIX = "[zcode-process-exception] ";
export const SPARK_PROCESS_DIAGNOSTIC_NAME_MAX_CHARS = 128;
export const SPARK_PROCESS_DIAGNOSTIC_MESSAGE_MAX_CHARS = 4_000;
export const SPARK_PROCESS_DIAGNOSTIC_STACK_MAX_CHARS = 16_000;
export const SPARK_PROCESS_DIAGNOSTIC_MAX_LINE_CHARS = 128 * 1024;
export const SPARK_AGENT_LIFECYCLE_LOG_MARKER = "[zcode-agent-lifecycle-reported]";

const processErrorKindSchema = z.enum(["uncaughtException", "unhandledRejection"]);
export const sparkProcessDiagnosticSchema = z
  .object({
    version: z.literal(1),
    errorId: z.uuid(),
    kind: processErrorKindSchema,
    origin: processErrorKindSchema,
    name: z.string().min(1).max(SPARK_PROCESS_DIAGNOSTIC_NAME_MAX_CHARS),
    message: z.string().max(SPARK_PROCESS_DIAGNOSTIC_MESSAGE_MAX_CHARS),
    stack: z.string().max(SPARK_PROCESS_DIAGNOSTIC_STACK_MAX_CHARS).optional(),
    occurredAt: z.number().int().nonnegative(),
  })
  .strict();
export type SparkProcessDiagnostic = z.infer<typeof sparkProcessDiagnosticSchema>;

export function parseSparkProcessDiagnostic(line: string): SparkProcessDiagnostic | undefined {
  if (
    !line.startsWith(SPARK_PROCESS_DIAGNOSTIC_PREFIX) ||
    line.length > SPARK_PROCESS_DIAGNOSTIC_MAX_LINE_CHARS
  ) {
    return undefined;
  }
  try {
    const result = sparkProcessDiagnosticSchema.safeParse(
      JSON.parse(line.slice(SPARK_PROCESS_DIAGNOSTIC_PREFIX.length)),
    );
    return result.success ? result.data : undefined;
  } catch {
    // The diagnostic side channel must not interrupt the business protocol or exit handling because of a corrupt frame.
    return undefined;
  }
}
