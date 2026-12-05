import { z } from "zod";

/** Text material passes only a file reference, and must not fall back to automatic full-text injection because of cross-device upload. */
export const attachmentSourceKindSchema = z.enum(["clipboard-text", "topic-history"]);
export type AttachmentSourceKind = z.infer<typeof attachmentSourceKindSchema>;
