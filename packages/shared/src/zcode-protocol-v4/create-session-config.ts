import { z } from "zod";
import { modelSelectionSchema } from "../model-selection.js";

export const createSessionRequestedConfigSchema = z.object({
  modelSelection: modelSelectionSchema.optional(),
  provider: z.string().optional(),
  model: z.string().optional(),
  thought: z.string().optional(),
  followupMode: z.enum(["queue", "guide"]).optional(),
  // Bugfix: createSession.config expresses "request override fields", and cannot reuse the snapshot's
  // sessionConfigStateSchema.partial(); for compatibility with old snapshots the snapshot gives mode a default("build"),
  // which would wrongly turn "mode not passed" into "request switching back to build", overriding the workspace default yolo.
  mode: z.string().optional(),
  planEnabled: z.boolean().optional(),
});
