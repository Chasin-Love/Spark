import { z } from "zod";
import * as schemas from "@spark/session-control/contracts";
import type { ToolEntry, ToolExecutionContext } from "../types.js";
export type { SessionControlBinding } from "./contract.js";

const OUTPUT_BYTES = 32_768;
const TOOL_TIMEOUT_MS = 60_000;
const WAIT_TIMEOUT_MS = 310_000;
type Shape = z.ZodType;

/**
 * Spec 0.11 / 0.14: the model sees only the `tool` variant - no full reference, no `requestId`.
 * The port and use-case layers still use the original schema, and list/read return values keep carrying the full reference for display and cross-layer routing.
 */
function modelFacing(schema: Shape): Shape {
  const variant = (schema as { tool?: Shape }).tool;
  return variant ?? schema;
}

/**
 * Spec 0.14: the request identity is injected by the tool layer, never invented by the model.
 *
 * The normal path uses this call's `toolCallId` - unique per call, so the first call naturally gets a stable identity. A retry is a new toolCall
 * and cannot get the same identity, so the model puts the last receipt's `requestId` into `retryOf`, and it is restored here.
 */
function requestIdentity(input: unknown, toolCallId: string): string {
  const retryOf = (input as { retryOf?: unknown } | null)?.retryOf;
  return typeof retryOf === "string" ? retryOf : toolCallId;
}
function withRequestId(parsed: unknown, context: ToolExecutionContext): Record<string, unknown> {
  const { retryOf: _retryOf, ...rest } = parsed as Record<string, unknown>;
  return { ...rest, requestId: requestIdentity(parsed, context.toolCallId) };
}

/**
 * Spec 0.15: when the receipt cannot be sent back (timeout or cancellation mid-execution), the same identity is handed to the model with the error.
 *
 * 0.14 returns requestId only in the receipt, and a call that fails before the handler returns has no receipt - the model sees only
 * "timed out", never gets the identity, and can only start a new request, thus creating a session or sending a message twice. The identity shares a source with withRequestId
 * (requestIdentity), or a model doing exactly the right thing still cannot match the original request.
 */
function describeUnsettledRequest(input: unknown, toolCallId: string): string {
  return `This request may already have been admitted. Its identity is requestId=${requestIdentity(input, toolCallId)}: to retry this exact request, pass it as \`retryOf\`. Do not start a new request.`;
}

/** Whether the tool needs a request identity: a tool surface with `retryOf` needs `requestId` on the port side.*/
function needsRequestId(schema: Shape): boolean {
  const shape = (schema as { shape?: Record<string, unknown> }).shape;
  return shape !== undefined && "retryOf" in shape;
}

const sharedInstructions = [
  "Target an existing session by its sessionId. When you do not know the id, find it with ListSessions by title substring; never infer identity from a title or a path.",
  "Create or send work only when authorized by the user or an existing delegation. Keep the target session's permissions; this tool never approves its later permission requests.",
  "Accepted or queued means admitted, not completed. Wait for the returned operation, and surface needs_attention to the user.",
] as const;
/**
 * The retry instruction goes only to write tools that truly accept `retryOf` (spec 0.14).
 *
 * It used to go to all 12 tools together with the other three lines, so even a read-only tool like ListSessions was told about a parameter it
 * does not accept - model-visible copy must match the tool's schema, or it teaches the model to pass fields that will be rejected.
 */
const retryInstruction =
  "An inconclusive result needs reconciliation, not a fresh call: take the requestId from that result and pass it as `retryOf`. Otherwise leave `retryOf` out — there is no requestId input to set." as const;
function instructionsFor(schema: Shape): readonly string[] {
  return needsRequestId(modelFacing(schema))
    ? [...sharedInstructions, retryInstruction]
    : sharedInstructions;
}

type Definition = {
  name: string;
  method: string;
  hint: string;
  description: string;
  input: Shape;
  output: Shape;
  readOnly?: boolean;
};
const commonDefinitions = (kind: "cli" | "app"): Definition[] => [
  {
    name: "ListSessions",
    method: "listSessions",
    hint:
      kind === "cli"
        ? "find sessions in the bound workspace by title"
        : "find App sessions across projects by title substring",
    description:
      kind === "cli"
        ? "List authorized sessions and their actual available actions without resuming or navigating."
        : 'List App sessions across projects by case-insensitive title substring, not full-text message search. Search unarchived sessions first: omit archived or use archived:"exclude". If the target is not found, explicitly search archived:"only"; use archived:"include" or "only" immediately only when the user asks for archived sessions. A project filter narrows the search. searchScope.scopes reports searched ranges; empty results apply only there. Empty scopes means no range was successfully searched. Non-empty unavailableSources means partial coverage. availableActions reports supported operations. Does not resume or navigate.',
    input: kind === "cli" ? schemas.cliListSessionsInputSchema : schemas.appListSessionsInputSchema,
    output: kind === "cli" ? schemas.listSessionsResultSchema : schemas.appListSessionsResultSchema,
    readOnly: true,
  },
  {
    name: "ReadSession",
    method: "readSession",
    hint: "read session status or message history",
    description:
      "Read a session summary or bounded history without execution, navigation or marking it read.",
    input: kind === "cli" ? schemas.cliReadSessionInputSchema : schemas.appReadSessionInputSchema,
    output: schemas.readSessionResultSchema,
    readOnly: true,
  },
  {
    name: "CreateSession",
    method: "createSession",
    hint: "create an independent session with a first prompt",
    description:
      "Create a root session and submit its first prompt. Creation and input admission are reported separately. Does not steal focus.",
    input:
      kind === "cli" ? schemas.cliCreateSessionInputSchema : schemas.appCreateSessionInputSchema,
    output: schemas.createSessionResultSchema,
  },
  {
    name: "ForkSession",
    method: "forkSession",
    hint: "fork a session at a stable message",
    description:
      "Fork at an explicit stable message boundary. Does not copy running tools, permission approvals, pending inputs, or change workspace files. Does not send a prompt.",
    input: kind === "cli" ? schemas.cliForkSessionInputSchema : schemas.appForkSessionInputSchema,
    output: schemas.forkSessionResultSchema,
  },
  {
    name: "SendToSession",
    method: "sendToSession",
    hint: "send a prompt to an existing session",
    description:
      "Submit input to the target session owner. Busy targets queue it. Preserve the target model, mode and permissions.",
    input:
      kind === "cli" ? schemas.cliSendToSessionInputSchema : schemas.appSendToSessionInputSchema,
    output: schemas.sendToSessionResultSchema,
  },
  {
    name: "WaitSessions",
    method: "waitSessions",
    hint: "wait for specific session operations",
    description:
      "Wait for the exact create/send operations, using any or all. timeoutMs=0 queries now. Cancelling this wait does not stop target execution. Never wait for your own future completion.",
    input: kind === "cli" ? schemas.cliWaitSessionsInputSchema : schemas.appWaitSessionsInputSchema,
    output: schemas.waitSessionsResultSchema,
    readOnly: true,
  },
  {
    name: "InterruptSession",
    method: "interruptSession",
    hint: "interrupt an observed session execution",
    description:
      "Interrupt only expectedExecutionId. A changed execution is rejected; session history is retained.",
    input:
      kind === "cli"
        ? schemas.cliInterruptSessionInputSchema
        : schemas.appInterruptSessionInputSchema,
    output: schemas.mutationResultSchema,
  },
  {
    name: "RenameSession",
    method: "renameSession",
    hint: "rename a session title",
    description: "Set the target session title through its metadata owner.",
    input:
      kind === "cli" ? schemas.cliRenameSessionInputSchema : schemas.appRenameSessionInputSchema,
    output: schemas.mutationResultSchema,
  },
];

function requireBinding(context: ToolExecutionContext, kind: "cli" | "app") {
  const binding = context.sessionControl;
  if (!binding || binding.kind !== kind || context.runtimeScope === "subagent") {
    throw new schemas.SessionControlError(
      "forbidden",
      "Session control is unavailable in this execution context.",
    );
  }
  const trusted = binding.context();
  if (trusted.rootSession.sessionId !== context.sessionId || trusted.rootSession.kind !== kind) {
    throw new schemas.SessionControlError(
      "forbidden",
      "Session control root binding does not match the executing session.",
    );
  }
  return {
    binding,
    trusted: {
      ...trusted,
      signal: context.abortSignal,
      traceId: context.traceId,
      turnId: context.traceContext?.turnId ?? context.turnId,
      toolCallId: context.toolCallId,
    },
  };
}

function createEntry(kind: "cli" | "app", definition: Definition): ToolEntry {
  // The same tool name shares one declaration across both run locations; only trusted assembly chooses the input schema and implementation.
  // Names use PascalCase (spec 0.12): snake_case would hit the UI's legacy kind prefix heuristic,
  // rendering ReadSession as a read-file card and CreateSession as a write-file card.
  const name = definition.name;
  const readOnly = definition.readOnly === true;
  const timeoutMs = definition.method === "waitSessions" ? WAIT_TIMEOUT_MS : TOOL_TIMEOUT_MS;
  const sideEffectScope = readOnly ? "none" : "system";
  const riskLevel = readOnly ? "low" : "medium";
  return {
    capability: definition.description,
    metadata: {
      name,
      description: definition.description,
      searchHint: definition.hint,
      modelInstructions: instructionsFor(definition.input),
      shouldDefer: true,
      readOnly,
      destructive: false,
      concurrentSafe: readOnly,
      sideEffectScope,
      riskLevel,
      needsApproval: !readOnly,
      maxOutputBytes: OUTPUT_BYTES,
      timeoutMs,
    },
    // io: "input" - the default output projection would count .default() fields into required, marking archived,
    // timeoutMs required despite their defaults, directly contradicting the tool description's 'may be omitted' (spec 0.14).
    inputSchema: z.toJSONSchema(modelFacing(definition.input), { io: "input" }),
    outputSchema: z.toJSONSchema(definition.output),
    runtimeInputSchema: modelFacing(definition.input),
    runtimeOutputSchema: definition.output,
    permission: {
      permission: `session_control.${definition.method}`,
      reason: definition.description,
      riskLevel,
      sideEffectScope,
      needsApproval: !readOnly,
      patternSources: ["toolName", "input"],
      denyPriority: "beforeAsk",
    },
    resultBudget: {
      maxInlineBytes: OUTPUT_BYTES,
      maxModelBytes: OUTPUT_BYTES,
      strategy: "artifact",
      preview: { maxBytes: OUTPUT_BYTES, direction: "head" },
      artifact: { enabled: true, retention: "session" },
    },
    timeout: { defaultMs: timeoutMs, maxMs: timeoutMs, allowCallOverride: false },
    cancellation: {
      supported: true,
      cleanup: "required",
      // Spec 0.15: no longer tells the model to 'reconcile with the original identity' - it cannot get it. A write tool's identity is appended by describeUnsettledCall.
      userVisibleMessage: "Session control cancelled. Target work is not stopped.",
    },
    trace: {
      required: true,
      propagateToAdapters: true,
      recordInput: "summary",
      recordOutput: "summary",
    },
    // Only for write tools accepting retryOf: read-only tools have no re-runnable side effect and need no reconciliation.
    ...(needsRequestId(modelFacing(definition.input))
      ? { describeUnsettledCall: describeUnsettledRequest }
      : {}),
    handler: async (input, context) => {
      const { binding, trusted } = requireBinding(context, kind);
      context.abortSignal.throwIfAborted();
      const tool = modelFacing(definition.input);
      const raw = tool.parse(input);
      const parsed = needsRequestId(tool) ? withRequestId(raw, context) : raw;
      // This table contains only statically declared finite methods; schema and facade both come from the core public contract, reading no storage and choosing no other surface.
      const method = (
        binding.control as unknown as Record<
          string,
          (ctx: typeof trusted, value: unknown) => Promise<unknown>
        >
      )[definition.method];
      if (!method)
        throw new schemas.SessionControlError(
          "unavailable",
          "Session control capability is unavailable.",
        );
      return definition.output.parse(await method(trusted, parsed));
    },
  };
}

const appOnlyTools: ToolEntry[] = [
  {
    name: "ListProjects",
    method: "listProjects",
    hint: "list accessible App projects and devices",
    description:
      "List projects in trusted discovery scopes across connected sources without starting a session. searchScope.scopes reports successfully searched ranges; empty results mean no matches only there. Empty scopes means no range was successfully searched. Non-empty unavailableSources means partial coverage. Discovery does not grant read or control access.",
    input: schemas.appListProjectsInputSchema,
    output: schemas.listProjectsResultSchema,
    readOnly: true,
  },
  {
    name: "OpenSession",
    method: "openSession",
    hint: "open a session in an App interface",
    description:
      "Explicitly open the session in the UI bound to this caller. Unavailable UI is reported without fallback navigation.",
    input: schemas.appOpenSessionInputSchema,
    output: schemas.openSessionResultSchema,
  },
  {
    name: "SetSessionArchived",
    method: "setSessionArchived",
    hint: "archive or restore an App session",
    description:
      "Archive or restore a product session. Archiving does not interrupt its execution.",
    input: schemas.appSetSessionArchivedInputSchema,
    output: schemas.mutationResultSchema,
  },
  {
    name: "SetSessionPinned",
    method: "setSessionPinned",
    hint: "pin or unpin an App session",
    description: "Pin or unpin a product session without changing its execution.",
    input: schemas.appSetSessionPinnedInputSchema,
    output: schemas.mutationResultSchema,
  },
].map((definition) => createEntry("app", definition));

/** The tools registered in the two run locations: same name, variant chosen by trusted assembly. App is a superset of the standalone CLI.*/
export const sessionControlToolsByKind: Readonly<Record<"cli" | "app", readonly ToolEntry[]>> = {
  cli: commonDefinitions("cli").map((definition) => createEntry("cli", definition)),
  app: [
    ...commonDefinitions("app").map((definition) => createEntry("app", definition)),
    ...appOnlyTools,
  ],
};

/** The deduplicated tool-name list (represented by the App variant), used by the built-in tool table and tool contract checks.*/
export const sessionControlTools: readonly ToolEntry[] = sessionControlToolsByKind.app;
export const SESSION_CONTROL_TOOL_NAMES: ReadonlySet<string> = new Set(
  sessionControlTools.map((entry) => entry.metadata.name),
);
