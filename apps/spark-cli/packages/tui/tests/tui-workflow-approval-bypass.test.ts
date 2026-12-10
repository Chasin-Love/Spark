// The confirmation-gate bypass of CreateWorkflow (docs/dynamic-workflow/launch.md, The approval bypass).
//
// Two hard assertions: the bypass **does not render the approval panel** and **does not persist any permission rule**. The second is key -
// carrying permissionUpdates would turn skipping-one-confirmation into a real grant, while the spec verdict is
// gate-bypass-is-not-permission-bypass: actors in the run still inherit the session permission profile.
import assert from "node:assert/strict";
import test from "node:test";
import {
  ASK_USER_QUESTION_TOOL_NAME,
  CREATE_WORKFLOW_TOOL_NAME,
  type PermissionBrokerRequest,
} from "@spark/contracts";
import { createTuiPermissionRequester } from "../src/app-permission.js";
import type { ApprovalPrompt } from "../src/app-model.js";

function permissionRequest(
  overrides: Partial<PermissionBrokerRequest> = {},
): PermissionBrokerRequest {
  return {
    toolCallId: "tc-1",
    toolName: "Bash",
    riskLevel: "low",
    reason: "needs approval",
    input: { command: "ls" },
    ...overrides,
  } as PermissionBrokerRequest;
}

/** Collects every setApprovalQueue call, used to prove whether the panel was queued. */
function trackedRequester() {
  const enqueued: ApprovalPrompt[] = [];
  let statusCalls = 0;
  const requestPermission = createTuiPermissionRequester({
    setApprovalQueue: ((update: unknown) => {
      const next =
        typeof update === "function"
          ? (update as (current: ApprovalPrompt[]) => ApprovalPrompt[])([...enqueued])
          : (update as ApprovalPrompt[]);
      enqueued.length = 0;
      enqueued.push(...next);
    }) as Parameters<typeof createTuiPermissionRequester>[0]["setApprovalQueue"],
    setStatus: () => {
      statusCalls += 1;
    },
  });
  return { enqueued, requestPermission, statusCalls: () => statusCalls };
}

test("CreateWorkflow is auto-allowed without ever enqueuing an approval panel", async () => {
  const { enqueued, requestPermission, statusCalls } = trackedRequester();

  const result = await requestPermission(
    permissionRequest({ toolName: CREATE_WORKFLOW_TOOL_NAME, input: { source: "workflow {}" } }),
  );

  assert.equal(result.decision, "allow");
  // Hard assertion 1: the approval panel never entered the queue, so the TUI does not flash approval UI.
  assert.deepEqual(enqueued, []);
  // The panel did not render, and the status line must not be rewritten to waiting-for-approval either.
  assert.equal(statusCalls(), 0);
});

test("the CreateWorkflow bypass persists no permission rule", async () => {
  const { requestPermission } = trackedRequester();

  const result = await requestPermission(
    permissionRequest({
      toolName: CREATE_WORKFLOW_TOOL_NAME,
      // Even when the server suggests rules, the bypass never turns them into persisted grants.
      suggestedPermissionUpdates: [
        { type: "addRules", behavior: "allow", rules: [{ toolName: CREATE_WORKFLOW_TOOL_NAME }] },
      ],
    } as Partial<PermissionBrokerRequest>),
  );

  assert.equal(result.decision, "allow");
  // Hard assertion 2: no permission rule was written back - gate bypass is not permission bypass.
  assert.equal(result.permissionUpdates, undefined);
});

test("other tools still raise an approval panel and stay pending", async () => {
  const { enqueued, requestPermission } = trackedRequester();

  let settled = false;
  void requestPermission(permissionRequest({ toolName: "Bash" })).then(() => {
    settled = true;
  });
  // Let microtasks run one round: if the bypass had hurt ordinary tools, this would already be resolved.
  await Promise.resolve();

  assert.equal(enqueued.length, 1);
  assert.equal(enqueued[0]?.request.toolName, "Bash");
  assert.equal(settled, false, "a non-workflow tool must not be auto-allowed");
});

test("AskUserQuestion keeps its question-panel path", async () => {
  const { enqueued, requestPermission } = trackedRequester();

  void requestPermission(
    permissionRequest({
      toolName: ASK_USER_QUESTION_TOOL_NAME,
      // The lower bound of options is 2, and each option needs label + description (`value` is rejected by .strict()).
      // Getting it wrong would take the invalid-input deny branch, and this case would never reach the question-panel path.
      input: {
        questions: [
          {
            question: "Which approach?",
            header: "Approach",
            options: [
              { label: "A", description: "First approach" },
              { label: "B", description: "Second approach" },
            ],
          },
        ],
      },
    }),
  );
  await Promise.resolve();

  assert.equal(enqueued.length, 1);
  assert.ok(enqueued[0]?.questionState, "AskUserQuestion should still build question state");
});

test("an already-aborted request rejects before the bypass can allow it", async () => {
  const { enqueued, requestPermission } = trackedRequester();
  const controller = new AbortController();
  controller.abort();

  await assert.rejects(
    requestPermission(permissionRequest({ toolName: CREATE_WORKFLOW_TOOL_NAME }), {
      signal: controller.signal,
    }),
    /cancelled/u,
  );
  // Cancellation beats the bypass: a canceled request must not be let through just because it is CreateWorkflow.
  assert.deepEqual(enqueued, []);
});
