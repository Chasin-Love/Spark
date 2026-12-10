import { z } from "zod";

// Session tool design 0.8: the sole successor of the original ReadSessionContext(topic, attachment); reads only resources (A1, A2...)
// in the current session's accepted topic snapshot, not other sessions or unaccepted group messages.
export const READ_TOPIC_RESOURCE_TOOL_NAME = "ReadTopicResource";

export const ReadTopicResourceInputSchema = z
  .object({
    inputId: z
      .string()
      .min(1)
      .max(256)
      .optional()
      .describe(
        "Snapshot inputId from the topic history file; selects only an admitted input in this task.",
      ),
    messageId: z
      .string()
      .min(1)
      .max(256)
      .describe("Message id of the resource in the topic history file resource index."),
    index: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe("Resource position inside that message, starting at zero. Defaults to 0."),
  })
  .strict();

export type ReadTopicResourceInput = z.infer<typeof ReadTopicResourceInputSchema>;

export const ReadTopicResourceInputJsonSchema = z.toJSONSchema(ReadTopicResourceInputSchema);

export const ReadTopicResourceOutputSchema = z
  .object({
    status: z.literal("success"),
    path: z.string().min(1),
    fileName: z.string(),
    mime: z.string(),
    bytes: z.number().int().nonnegative(),
    messageId: z.string(),
    index: z.number().int().nonnegative(),
  })
  .strict();

export type ReadTopicResourceOutput = z.infer<typeof ReadTopicResourceOutputSchema>;

export const ReadTopicResourceOutputJsonSchema = z.toJSONSchema(ReadTopicResourceOutputSchema);
