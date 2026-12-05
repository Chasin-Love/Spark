import { z } from "zod";

/** The Agent mode the Composer can explicitly submit; auto is a Runtime-internal state and does not enter the user Submission. */
export const submissionModeSchema = z.enum(["build", "edit", "plan", "yolo", "guarded"]);
export type SubmissionMode = z.infer<typeof submissionModeSchema>;
