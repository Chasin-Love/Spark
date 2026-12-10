import { z } from "zod";
import { browserErrorCodeSchema, browserPageStateSchema } from "./commands.js";
import { browserViewportSizeSchema } from "./command-metadata.js";
import { browserBackendTypeSchema } from "./backend.js";
import { browserSnapshotSchema, browserSnapshotElementSchema } from "./snapshot.js";

/**
 * A controlled tab summary (returned by the list command): the agent addresses a specific tab by tabId (including tabs opened by the human).
 */
export const browserTabSummarySchema = z
  .object({
    tabId: z.string(),
    url: z.string(),
    title: z.string(),
    /** The guest's current real CSS viewport; both normal/free-size must return it. */
    viewport: browserViewportSizeSchema,
    /**
     * The most recently visible/activated built-in browser tab on the main side. It lets the agent, after the user changes the address by hand,
     * first bind to and read the current page, rather than misreading the session's default tab.
     */
    active: z.boolean().optional(),
    lifecycle: z.enum(["active", "deliverable", "handoff"]).optional(),
  })
  .strict();
export type BrowserTabSummary = z.infer<typeof browserTabSummarySchema>;

/** A user IAB tab not yet claimed by the current browser session; an ordinary Tab command cannot run before it is claimed. */
export const browserUserTabInfoSchema = z
  .object({
    id: z.string().min(1),
    lastOpened: z.string().optional(),
    tabGroup: z.string().optional(),
    title: z.string().optional(),
    url: z.string().optional(),
  })
  .strict();
export type BrowserUserTabInfo = z.infer<typeof browserUserTabInfoSchema>;

/** JS dialog info (returned by getDialog). */
export const browserDialogSchema = z
  .object({
    type: z.enum(["alert", "confirm", "prompt", "beforeunload"]),
    message: z.string(),
    defaultPrompt: z.string().optional(),
  })
  .strict();
export type BrowserDialog = z.infer<typeof browserDialogSchema>;

/** UI/client metadata of a browser command; it does not automatically become a model image block. */
export const browserResponseMetaSchema = z
  .object({
    browserUse: z.literal(true),
    backendType: browserBackendTypeSchema,
    browserId: z.string().min(1),
    browserGeneration: z.number().int().nonnegative(),
    openTabIds: z.array(z.string()),
    tabId: z.string().optional(),
    currentUrl: z.string().optional(),
    lifecycle: z.enum(["active", "deliverable", "handoff", "closed"]).optional(),
  })
  .strict();
export type BrowserResponseMeta = z.infer<typeof browserResponseMetaSchema>;

export const browserRecordingArtifactSchema = z
  .object({
    path: z.string().min(1),
    mimeType: z.literal("video/webm"),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    fps: z.number().positive(),
    durationMs: z.number().nonnegative(),
    frameCount: z.number().int().nonnegative(),
  })
  .strict();
export type BrowserRecordingArtifact = z.infer<typeof browserRecordingArtifactSchema>;

export const browserRecordingJobSchema = z
  .object({
    id: z.string().min(1),
    status: z.enum(["running", "completed", "failed", "cancelled"]),
    phase: z.enum(["preparing", "capturing", "finalizing", "completed", "failed", "cancelled"]),
    progress: z.number().min(0).max(1),
    startedAt: z.number().nonnegative(),
    updatedAt: z.number().nonnegative(),
    artifact: browserRecordingArtifactSchema.optional(),
    error: z.string().optional(),
  })
  .strict();
export type BrowserRecordingJob = z.infer<typeof browserRecordingJobSchema>;

/**
 * The unified result of a browser command (the agent BrowserControlPort / the protocol result / the main executor share one source).
 * A screenshot goes through image; navigation/getState return state; snapshot returns snapshot; list returns tabs; a failure returns a structured error.
 */
export const browserCommandResultSchema = z
  .object({
    ok: z.boolean(),
    scope: z
      .object({ id: z.string().min(1), state: z.enum(["open", "released", "absent", "rejected"]) })
      .strict()
      .optional(),
    state: browserPageStateSchema.optional(),
    snapshot: browserSnapshotSchema.optional(),
    image: z
      .object({ base64: z.string(), mimeType: z.literal("image/png") })
      .strict()
      .optional(),
    /** Returned by the list command: only the tabs visible in the current window/workspace/session/generation scope. */
    tabs: z.array(browserTabSummarySchema).optional(),
    /** Returned by BrowserUser.openTabs(); strictly separate from the current session's own tabs.list(). */
    userTabs: z.array(browserUserTabInfoSchema).optional(),
    /** A single real tab returned by newTab. */
    tab: browserTabSummarySchema.optional(),
    /** Returned by evaluate: the JSON-serializable result of the page expression. */
    value: z.unknown().optional(),
    /** Returned by elementInfo: info about the element hit at the coordinates (reuses the snapshot element structure; omitted when nothing is hit). */
    element: browserSnapshotElementSchema.optional(),
    /** Returned by getDialog: the current JS dialog info; null when there is no dialog. */
    dialog: browserDialogSchema.nullable().optional(),
    /** A WebView async recording task; the main temporary path is rewritten to a workspace path after the Host materializes it. */
    recording: browserRecordingJobSchema.optional(),
    error: z
      .object({
        code: browserErrorCodeSchema,
        message: z.string(),
        sideEffect: z.enum(["none", "uncertain"]).optional(),
      })
      .strict()
      .optional(),
    meta: browserResponseMetaSchema.optional(),
    elapsedMs: z.number().nonnegative(),
  })
  .strict();
export type BrowserCommandResult = z.infer<typeof browserCommandResultSchema>;
