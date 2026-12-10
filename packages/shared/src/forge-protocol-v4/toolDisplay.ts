// The display-layer schema of forge-protocol-v4 toolCall.
// Split out of rows.ts: after the increments from both sides stacked up, rows.ts triggered the oxlint max-lines (400) limit.
// This file holds only the pure display union that does not depend on rowBaseFields; rows.ts depends on it one way, with no cycle.
import { z } from "zod";
import { bashOutputDisplaySchema } from "../bash-output-display.js";
import { timestampSchema } from "./core.js";
import { OFFICIAL_MCP_TOOL_ERROR_CODES } from "../official-mcp-tool-error.js";
import { cuaRequestAccessStatusSchema } from "./cuaPermission.js";
import { mcpToolDisplayUiSchema } from "../mcp-apps/schemas.js";
import { toolCallCreateWorkflowDisplaySchema } from "./create-workflow-display.js";
import {
  toolCallEvalWorkflowSnippetDisplaySchema,
  toolCallGetWorkflowRunDisplaySchema,
  toolCallListModelsDisplaySchema,
  toolCallListWorkflowRunsDisplaySchema,
  toolCallSavedWorkflowListDisplaySchema,
  toolCallResumeWorkflowRunDisplaySchema,
} from "./workflow-observation-display.js";

// The structured display model of the terminal output of a toolCall (ported from feat; CUA tools use the kind:"cua" branch to carry
// structured content such as errorCode/suggestedAction/media(screenshot) to the renderer). Before consume-main
// lacked this union + the toolOutputSchema.display field: the protocol-layer zod validation would strip the display sent down by the agent whole,
// so the UI never got display?.kind==="cua", and CUA tool calls degraded to fallback rendering.
export const toolResultDisplaySchema = z.discriminatedUnion("kind", [
  bashOutputDisplaySchema,
  z.object({
    kind: z.literal("file_diff"),
    filePath: z.string().min(1),
    additions: z.number().int().nonnegative(),
    deletions: z.number().int().nonnegative(),
    structuredPatch: z.array(
      z.object({
        oldStart: z.number().int(),
        oldLines: z.number().int(),
        newStart: z.number().int(),
        newLines: z.number().int(),
        lines: z.array(z.string()),
      }),
    ),
    truncated: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal("local_agent_message"),
    status: z.enum(["success", "failed"]),
    error: z.string().optional(),
    message: z.string().optional(),
  }),
  z.object({
    kind: z.literal("task_stop"),
    taskId: z.string().min(1),
    taskType: z.string().min(1),
    command: z.string().min(1).optional(),
    message: z.string().min(1),
    truncated: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal("task_output"),
    retrievalStatus: z.enum(["success", "not_ready", "timeout"]),
    taskStatus: z.string().min(1).max(64).optional(),
    output: z.string().min(1).max(2_000).optional(),
    truncated: z.literal(true).optional(),
  }),
  z.object({
    kind: z.literal("respond_to_coordinator"),
    status: z.enum(["success", "failed"]),
  }),
  z.object({
    kind: z.literal("cua"),
    schemaVersion: z.literal(1),
    toolName: z.string().min(1),
    status: z.enum(["success", "failed"]),
    // Old v1 snapshots once carried ToolCallRow.input redundantly; still accepted only for historical replay.
    input: z.string().optional(),
    structuredContent: z.string().optional(),
    text: z.string().optional(),
    errorCode: z.string().optional(),
    suggestedAction: z.string().optional(),
    permissionStatus: cuaRequestAccessStatusSchema.optional(),
    targetApp: z
      .object({
        schemaVersion: z.literal(1),
        displayName: z.string().trim().min(1).max(512).optional(),
        iconLocators: z
          .array(
            z.discriminatedUnion("kind", [
              z
                .object({
                  kind: z.literal("darwin-bundle-id"),
                  value: z.string().trim().min(1).max(512),
                })
                .strict(),
              z
                .object({
                  kind: z.literal("windows-executable-path"),
                  value: z.string().trim().min(1).max(32_768),
                })
                .strict(),
              z
                .object({
                  kind: z.literal("windows-aumid"),
                  value: z.string().trim().min(1).max(512),
                })
                .strict(),
            ]),
          )
          .max(3),
      })
      .strict()
      .optional(),
    media: z
      .array(
        z.object({
          mimeType: z.string().min(1),
          data: z.string().min(1).max(349_528).optional(),
          artifactUri: z.string().min(1).optional(),
        }),
      )
      .max(4)
      .optional(),
    truncated: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal("mcp_tool"),
    serverName: z.string().min(1).max(256),
    toolName: z.string().min(1).max(256),
    description: z
      .string()
      .min(1)
      .max(4 * 1024)
      .optional(),
    // Same source as toolCallMcpDisplaySchema: if it is not declared here, zod silently strips the unavailable sent down by the agent,
    // and the official MCP quota notice stops working on the v4 path (the same trap as the display strip at the top of this file).
    unavailable: z
      .object({ code: z.enum(OFFICIAL_MCP_TOOL_ERROR_CODES) })
      .strict()
      .optional(),
    // Plugin UI metadata; reused from the same source as mcpToolResultDisplayPayloadSchema in the CLI contracts, see mcp-apps/schemas.ts.
    ui: mcpToolDisplayUiSchema.optional(),
  }),
  // buildToolOutput stuffs the CLI-side ToolResultDisplayPayload as is into toolOutput.display,
  // and this union is strict: create_workflow is not among its members, so the display of CreateWorkflow would be rejected/stripped
  // whole, and the tool card would degrade to plain text. The member tables on both sides must stay in sync (same as the contracts
  // toolResultDisplayPayloadSchema), so the same-shape schema on the toolCall side is reused directly.
  toolCallCreateWorkflowDisplaySchema,
  // The five display kinds of observation-type workflow tools + the resume card of ResumeWorkflowRun (same as above: in sync with the contracts
  // side; a missing member = the whole block is stripped).
  toolCallGetWorkflowRunDisplaySchema,
  toolCallListWorkflowRunsDisplaySchema,
  toolCallEvalWorkflowSnippetDisplaySchema,
  toolCallSavedWorkflowListDisplaySchema,
  toolCallListModelsDisplaySchema,
  toolCallResumeWorkflowRunDisplaySchema,
]);
export type ToolResultDisplay = z.infer<typeof toolResultDisplaySchema>;

// Sec. 4.4.5 toolCall. The terminal output is uniformly head+tail truncated at every level (R-10), and what exceeds goes through truncated.ref to be pulled on demand.
//
// Note: display is **not gated** at the envelope layer (`.optional().catch(undefined)`): if parsing fails it degrades to "this card has no
// payload", rather than failing the whole row, the whole frame, the whole subscription. The four embed points share this rule: this file's
// toolOutputSchema, toolCallRow in rows.ts, the confirmation preview in snapshot.ts, the launch-row graph in workflow-row-meta.ts;
// the spec is in docs/v4-refactor/10-protocol-spec.md Sec. 4.4.5 and
// docs/v4-refactor/04-sync-and-recovery.md closed rule 11.
//
// Root cause (2026-09-21, sess_4142de31): display is a decorative payload, yet it grew in the liveness-critical envelope. The CLI added two lineage keys to the run rows of
// `list_workflow_runs`, and the mirror on this side did not follow => the whole frame was rejected by
// `proto.frameAssemblyInvalidPayload` => the recovery ladder retried on the same content => the session stopped at
// `fault.subscription.recoveryFailed`; and every snapshot replays the same stored payload, so the session never self-heals. The same incident
// already happened once on 2026-09-17 (`providerStop` of `get_workflow_run`), and at that time only that one field was fixed.
//
// Strictness is not lost, only returned to the layer where it belongs: the renderer-side readToolResultDisplay
// (packages/ui/src/ToolCallBlocks/toolResultDisplay.ts) already parses strictly per kind, and a failure
// returns undefined and the card degrades to plain text: that is exactly the behavior every spec has promised. The gate at the envelope layer is a duplicate second
// gate, whose only unique effect is killing the session.
//
// Member schemas are still `.strict()`: they define "the shape this end recognizes", and the catch only downgrades "not recognized" from fatal to
// no card. The cost is that skew becomes silent, and the compensation is parity tests between the construction side and the mirror side, rather than letting the on-wire subscription find out.
export const toolOutputSchema = z.object({
  text: z.string(),
  display: toolResultDisplaySchema.optional().catch(undefined),
  truncated: z
    .object({
      totalBytes: z.number(),
      ref: z.string(),
    })
    .optional(),
});
export type ToolOutput = z.infer<typeof toolOutputSchema>;

// Progress of a running tool (): MCP `notifications/progress` is projected onto the row through the ToolCallProgress event.
// fraction is derived from payload progress/total (not filled when total is missing); bytes / previewLine are kept for shell-output-style progress.
export const toolProgressSchema = z.object({
  bytes: z.number().optional(),
  previewLine: z.string().optional(),
  fraction: z.number().min(0).max(1).optional(),
  total: z.number().optional(),
  message: z.string().max(200).optional(),
  updatedAt: timestampSchema,
});
export type ToolProgress = z.infer<typeof toolProgressSchema>;

/**
 * The target app identity of a node_repl cell (the tool card icon of Computer Use). Must be the same set as the CLI contracts'
 * `nodeReplCuaAppDisplaySchema`: both sides are strict, and one missing field makes the whole display be stripped.
 */
const toolCallNodeReplCuaAppDisplaySchema = z
  .object({
    appKey: z.string().trim().min(1).max(2_048),
    displayName: z.string().trim().min(1).max(512).optional(),
  })
  .strict();

const toolCallNodeReplImageDisplaySchema = z
  .object({
    kind: z.literal("node_repl_images"),
    // images is optional: a pure-action CUA cell has no screenshot, but still has to carry the app identity. The kind name is kept unchanged,
    // since renaming would make already persisted rows fail validation whole in this strict union.
    images: z
      .array(
        z
          .object({
            base64: z
              .string()
              .min(1)
              .max(200 * 1024),
            mimeType: z.string().regex(/^image\/[a-z0-9.+-]+$/iu),
          })
          .strict(),
      )
      .min(1)
      .max(2)
      .optional(),
    app: toolCallNodeReplCuaAppDisplaySchema.optional(),
    truncated: z.boolean().optional(),
    source: z.literal("browser_turn_end").optional(),
  })
  .strict();

const toolCallTaskOutputDisplaySchema = z
  .object({
    kind: z.literal("task_output"),
    retrievalStatus: z.enum(["success", "not_ready", "timeout"]),
    taskStatus: z.string().min(1).max(64).optional(),
    output: z.string().min(1).max(2_000).optional(),
    truncated: z.literal(true).optional(),
  })
  .strict();

const toolCallRespondToCoordinatorDisplaySchema = z
  .object({
    kind: z.literal("respond_to_coordinator"),
    status: z.enum(["success", "failed"]),
  })
  .strict();

const toolCallMcpDisplaySchema = z
  .object({
    kind: z.literal("mcp_tool"),
    serverName: z.string().min(1).max(256),
    toolName: z.string().min(1).max(256),
    description: z
      .string()
      .min(1)
      .max(4 * 1024)
      .optional(),
    /**
     * The structured marker sent down when the official Server MCP judges this call unavailable (quota exhausted / no Coding Plan).
     * The CLI side fills it only for official source + isError, and the UI uses it to show a prompt above the input box.
     * Must stay in sync with the CLI contracts' mcpToolResultDisplayPayloadSchema: both sides are strict,
     * and missing one place makes the whole row fail validation.
     */
    unavailable: z
      .object({ code: z.enum(OFFICIAL_MCP_TOOL_ERROR_CODES) })
      .strict()
      .optional(),
    ui: mcpToolDisplayUiSchema.optional(),
  })
  .strict();

export const toolCallDisplaySchema = z.discriminatedUnion("kind", [
  toolCallNodeReplImageDisplaySchema,
  toolCallTaskOutputDisplaySchema,
  toolCallRespondToCoordinatorDisplaySchema,
  toolCallMcpDisplaySchema,
  toolCallCreateWorkflowDisplaySchema,
  toolCallGetWorkflowRunDisplaySchema,
  toolCallListWorkflowRunsDisplaySchema,
  toolCallEvalWorkflowSnippetDisplaySchema,
  toolCallSavedWorkflowListDisplaySchema,
  toolCallListModelsDisplaySchema,
  toolCallResumeWorkflowRunDisplaySchema,
]);
export type ToolCallDisplay = z.infer<typeof toolCallDisplaySchema>;
