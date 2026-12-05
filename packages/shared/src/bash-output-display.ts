import { z } from "zod";

// The raw Bash file does not enter the protocol; only a bounded head and the real truncation/file-retention facts are passed.
export const bashOutputDisplaySchema = z
  .object({
    kind: z.literal("bash_output"),
    output: z.string().max(150_000),
    truncated: z.boolean(),
    outputPath: z.string().min(1).max(32_768).optional(),
  })
  .strict();
