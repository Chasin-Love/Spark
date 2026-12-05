import { z } from "zod";
import { modelSelectionSchema } from "#src/model-selection.js";
import { workspaceRefSchema } from "#src/extension-host/slots.js";

// The session on screen (docs/plugins/extension-host.md sections 3.4, 7.1 and 9). The only owner is the Renderer:
// the Renderer reports when panes, drafts, focus or the model selected by a draft change, and the Window Host keeps only the latest report.

const sessionIdSchema = z.string().min(1).max(200);

/** The session an extension reads through the workbench capability: it does not include the draft's selected model. */
export const workbenchSessionSchema = z.strictObject({
  sessionId: sessionIdSchema,
  workspace: workspaceRefSchema,
  isDraft: z.boolean(),
  focused: z.boolean(),
});
export type WorkbenchSession = z.infer<typeof workbenchSessionSchema>;

/** The product has at most 4 split panes; the limit only prevents an abnormal report from inflating the message. */
export const WORKBENCH_REPORT_MAX_SESSIONS = 16;

/**
 * The Renderer -> Window Host report. A draft also carries its selected model: the draft's model lives only in the Renderer (not sent to the CLI before sending),
 * and the Window Host uses it only for the context rehearsal query (section 9), not exposing it to extensions through the workbench capability.
 */
export const workbenchReportSessionSchema = z.strictObject({
  sessionId: sessionIdSchema,
  workspace: workspaceRefSchema,
  isDraft: z.boolean(),
  focused: z.boolean(),
  draftModel: modelSelectionSchema.optional(),
});
export type WorkbenchReportSession = z.infer<typeof workbenchReportSessionSchema>;

export const workbenchReportSchema = z.strictObject({
  sessions: z.array(workbenchReportSessionSchema).max(WORKBENCH_REPORT_MAX_SESSIONS),
});
export type WorkbenchReport = z.infer<typeof workbenchReportSchema>;

/** Removes from the report the fields used only by the Window Host, giving the shape visible to extensions. */
export function toWorkbenchSessions(report: WorkbenchReport): WorkbenchSession[] {
  return report.sessions.map(({ sessionId, workspace, isDraft, focused }) => ({
    sessionId,
    workspace,
    isDraft,
    focused,
  }));
}

// workbench.startDraft (section 18.1 H2): asks the Renderer to open a new draft with prefilled text, without sending automatically

/** The upper limit of the prefilled text, the same as the insertText of a composer.mention candidate. */
export const WORKBENCH_DRAFT_TEXT_MAX_LENGTH = 4000;

/**
 * `text` must not be empty after trimming leading and trailing whitespace (with whitespace-only text Root does not prefill, and the draft is empty). When `workspace` is omitted the current workspace is used;
 * when specified it is resolved by Root's new-task rule (inheriting the project of that workspace's current task).
 */
export const workbenchStartDraftInputSchema = z.strictObject({
  text: z
    .string()
    .max(WORKBENCH_DRAFT_TEXT_MAX_LENGTH)
    .refine((text) => text.trim().length > 0, { message: "text must not be blank" }),
  workspace: workspaceRefSchema.optional(),
});
export type WorkbenchStartDraftInput = z.infer<typeof workbenchStartDraftInputSchema>;
