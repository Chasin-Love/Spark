// Regression: the approval entry of the standalone TUI stays valid for the whole mount (session tool design 0.5).
// Previously the entry was only valid within a single submission, so background sessions created by CreateSession were rejected outright when asking outside the initiator turn.
import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { testRender } from "@mbears/opentui-react/test-utils";
import type { PermissionBrokerRequest, PermissionBrokerResult } from "@spark/contracts";
import { TuiApp } from "../src/app.js";
import { approvalOriginSessionId } from "../src/app-approval-panel.js";
import type { TuiOptions, TuiRequestPermission } from "../src/types.js";

const MAIN = "sess_main";
const BACKGROUND = "sess_background";

function permissionRequest(sessionId: string, file: string): PermissionBrokerRequest {
  return {
    input: { content: "E2E", file_path: file },
    mode: "build",
    reason: "Tool has side effects and requires approval",
    requestedAt: new Date(0),
    requestId: `permission-${file}`,
    riskLevel: "medium",
    ruleId: "mode.build.sideEffect",
    sessionId: sessionId as PermissionBrokerRequest["sessionId"],
    toolCallId: `tool-${file}` as PermissionBrokerRequest["toolCallId"],
    toolName: "Write",
    traceId: "trace-1" as PermissionBrokerRequest["traceId"],
  };
}

test("labels only requests from another session, and never guesses without a main session", () => {
  assert.equal(approvalOriginSessionId(BACKGROUND, MAIN), BACKGROUND);
  assert.equal(approvalOriginSessionId(MAIN, MAIN), undefined);
  assert.equal(approvalOriginSessionId(BACKGROUND, undefined), undefined);
});

test("approvals raised outside any submit show their source session and resolve from the keyboard", async () => {
  let view: Awaited<ReturnType<typeof testRender>> | undefined;
  let registered: TuiRequestPermission | undefined;
  let unregistered = 0;
  let submits = 0;
  const options: TuiOptions = {
    getMainSessionId: () => MAIN,
    noColor: true,
    registerPermissionRequester: (requestPermission) => {
      registered = requestPermission;
      return () => {
        unregistered += 1;
      };
    },
    stderr: process.stderr,
    stdin: process.stdin,
    stdout: process.stdout,
    submitPrompt: async () => {
      submits += 1;
      return { response: "done" };
    },
  };

  await act(async () => {
    view = await testRender(
      React.createElement(TuiApp, {
        copySelection: async () => ({ kind: "empty" }),
        hasCopyableSelection: () => false,
        onExit: () => undefined,
        options,
      }),
      { height: 30, kittyKeyboard: true, otherModifiersMode: true, width: 100 },
    );
    await view.renderOnce();
  });

  // React only commits state when act ends; perform the action first, then render in the next act.
  const step = async (action: () => unknown) => {
    await act(async () => {
      await action();
    });
    await act(async () => {
      await view!.renderOnce();
    });
  };

  try {
    assert.ok(view && registered);
    await step(() => view!.mockInput.typeText("keep this draft"));

    // A question from a background session: no submission in progress.
    let background: Promise<PermissionBrokerResult> | undefined;
    await step(() => {
      background = registered!(permissionRequest(BACKGROUND, "background.txt"));
    });
    let frame = view.captureCharFrame();
    assert.match(frame, /From background session sess_background/);
    assert.match(frame, /Approval required: Write/);

    // Deny is selected by default; move up twice to Allow once, then confirm.
    await step(() => view!.mockInput.pressArrow("up"));
    await step(() => view!.mockInput.pressArrow("up"));
    await step(() => view!.mockInput.pressEnter());
    const allowed = await background!;
    assert.equal(allowed.decision, "allow");
    assert.equal(allowed.permissionUpdates, undefined);

    // Questions from the main session itself are not source-marked; Enter confirms the default Deny directly.
    let main: Promise<PermissionBrokerResult> | undefined;
    await step(() => {
      main = registered!(permissionRequest(MAIN, "main.txt"));
    });
    frame = view.captureCharFrame();
    assert.match(frame, /Approval required: Write/);
    assert.doesNotMatch(frame, /From background session/);
    await step(() => view!.mockInput.pressEnter());
    assert.equal((await main!).decision, "deny");

    // When the owner closes the background session, the signal aborts: the panel is removed automatically and the request ends canceled, not left as a dead question for the user.
    const controller = new AbortController();
    let cancelled: Promise<PermissionBrokerResult> | undefined;
    await step(() => {
      cancelled = registered!(permissionRequest(BACKGROUND, "cancelled.txt"), {
        signal: controller.signal,
      });
    });
    assert.match(view.captureCharFrame(), /From background session sess_background/);
    // Attach the rejection assertion before aborting, avoiding the rejection being treated as unhandled before the assertion.
    const rejection = assert.rejects(cancelled!, /Permission request cancelled/);
    await step(() => controller.abort());
    await rejection;
    assert.doesNotMatch(view.captureCharFrame(), /Approval required|From background session/);

    // After the approval panel disappears, the draft remains; the approval triggered no submission.
    assert.match(view.captureCharFrame(), /keep this draft/);
    assert.equal(submits, 0);
  } finally {
    await act(async () => {
      view?.renderer.destroy();
    });
  }
  // Unmounting unregisters; later questions go back to fail closed.
  assert.equal(unregistered, 1);
});
