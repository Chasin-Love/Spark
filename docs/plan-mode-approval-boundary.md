# Plan Mode Approval Boundary

## Background

Plan mode's `ExitPlanMode` is the plan review boundary: after the model submits a plan, it must wait for explicit user approval before exiting `plan` and continuing implementation.

## Semantics

- `EnterPlanMode` may enter the read-only planning state without confirmation.
- `ExitPlanMode` always requires user confirmation in `plan` mode, including the scenario of entering plan from `yolo`.
- Only after the user approves `ExitPlanMode` does the runtime restore the mode from before entering plan and allow subsequent edits.
- When the user rejects `ExitPlanMode` without filling in revision feedback, the current turn must end, and the session stays in `plan` mode, waiting for the user to continue with revision feedback.
- When the user fills in revision feedback in the `ExitPlanMode` approval, the runtime stays in `plan` mode and persists the feedback as a real, ordinary `user` message; `ExitPlanMode`'s tool result only returns a bridging note, telling the model the user feedback follows in the next user message. This way UI / resume / provider-visible history all treat the feedback as the user's new query, instead of swallowing it into a tool result or showing it as a turn-steer guided message.

## Tool Permissions: Plan Gate Plus Original Mode

Plan only tightens on top of the mode before entering (the original mode below), adding no allowances. Decision order:

```text
Plan switching tools (EnterPlanMode / ExitPlanMode)   (their own existing rules)
  → tools needing user interaction (AskUserQuestion etc.)    → ask
  → guarded dangerous command one-time confirmation (when Plan is off)
  → alwaysAsk tools                              → ask; in-session authorization, workflow revisions initiated by this session allowed
  → disallowedTools / project deny / project ask       (order unchanged, taking priority over Plan)
  → ReplyToChannel pre-approval                         (only matches the original session reply)
  → Plan gate
      read-only, non-destructive, approval-free              → allow (the original mode allows the same)
      session control tools declaring allowedInPlanMode     → allow (unchanged)
      read-only but approval-requiring (WebFetch, readOnlyHint MCP) → not blocked, handed to the original mode
      non-read-only, non-destructive MCP
          original mode yolo / guarded                 → not blocked, handed to the original mode
          other original modes                            → ask, one-time confirmation
      other non-read-only tools, destructive MCP           → reject mode.plan.nonReadOnly
  → guarded dangerous command one-time confirmation                  (when the gate did not reject and the dangerous-command rule hits, consistent with standalone guarded)
  → original-mode decision (yolo/guarded allow; build/edit go through allow rules, pre-approved URLs, mode default policy)
```

- With Plan on, guarded's dangerous-command one-time confirmation is ordered after the Plan gate: approval cannot lift Plan's rejection, and a tool the gate lets through
  still needs one-time confirmation when it hits the dangerous-command rule. The current dangerous-command rule only matches Bash write commands, which the gate rejects first.
- Branches ordered before the Plan gate are not constrained by Plan: alwaysAsk tools' in-session authorization, and project ask-rule questions
  (executed once agreed or a PreToolUse Hook allows). So under guarded + Plan, a dangerous command hitting a project ask rule
  goes through an ordinary question rather than one-time confirmation. These two are existing order, not adjusted this round.
- Old sessions' `mode=plan` did not record the original mode; the original mode is judged as build.
- MCP identity is recognized by the tool permission declaration `permission.permission === "mcp"`, not inferred from the `mcp__` name prefix.
- `readOnlyHint` is self-reported by the MCP server, only used to let the tool pass the Plan gate, not to directly allow;
  under build/edit it still asks per the MCP default policy unless an allow rule hits.
- A non-read-only MCP's question under Plan is ordered before allow rules: project allow rules and `allowedTools`
  cannot skip it. The question offers only one-time allow and deny, not "always allow" and "full access":
  rules remembered under Plan would not take effect, and offering these options would make the user think they have authorized.
  PreToolUse and PermissionRequest Hooks can still answer this question per the existing rules.
- MCP with explicit `destructiveHint: true` and other non-read-only tools are rejected under Plan, even when the original mode is yolo.
- Both `Agent` and `SendMessage` are declared read-only, passing the Plan gate per the table above (project deny / ask rules still take effect before the gate):
  A subagent's tools are judged by the child session's own permission mode.
  New-start and resumed-finished subagents use the same rule, computing the child session mode from the parent session's current state (see CLI `07-subagent.md`
  "Child Session Permission Mode"); when the profile does not declare `permissionMode` and the parent session is in Plan, the child session is also in Plan;
  messaging a running subagent only delivers the message, not changing the mode it started with.
- MCP tool registration, model-visible schema, output budget, timeout, cancellation, logging and the UI permission display protocol are unchanged.

### Why the SendMessage Fix (2026-11-09)

`SendMessage` was originally declared non-read-only, rejected under Plan by `mode.plan.nonReadOnly`, while `Agent` was declared read-only and could pass.
When a subagent finished with an empty report, the parent session under Plan could not wake it to resend the report, only starting a new subagent to redo (ZCT-2119028473032097792).
For a finished subagent, resume and new-start compute the child session mode by the same rule, so this path is no wider than `Agent`. For a running subagent, Plan
became wider: the parent session can send it new instructions under Plan, and it still executes by the mode at its start (for example yolo at start, executing approval-free).
This is an accepted behavior change.

### Why the Fix (2026-10-31)

The original implementation replaced the original mode under Plan with a separate decision: read-only tools and non-destructive MCP passed directly, without looking at
`needsApproval`. So Plan was instead looser than build: WebFetch of arbitrary URLs, MCP write tools without declared annotations, and
the host `node_repl`'s `js` (able to execute local Node code) need approval under build, but executed directly under Plan.
`EnterPlanMode` needs no confirmation, so a prompt-injected model could enter Plan first and then call these tools.
Now the Plan gate only intercepts, and allowance only comes from the original mode; non-read-only tools and destructive MCP are still directly rejected.

## Interaction Implementation

`ExitPlanMode` is still a model-called tool, and the runtime still creates the approval boundary through the permission broker. To let the user type revision feedback directly in the approval dialog, `ExitPlanMode`'s broker implementation reuses `AskUserQuestion`'s `interaction/requestUserInput` channel instead of showing an ordinary `interaction/requestPermission`.

- `approve` maps to permission `allow`.
- Closing the dialog maps to permission `deny`, carrying no feedback, keeping the old behavior of stopping the current turn.
- Custom input maps to permission `deny + reason`, carrying `reasonSource: "plan_approval_feedback"`, expressing "the plan needs revision"; the runtime can only interpret this explicit source as "the user requests plan revision", and must not treat other `deny + reason` from a hook, project rule or broker as feedback.
- After the runtime receives `reasonSource: "plan_approval_feedback"`, it first injects a tool result for `ExitPlanMode` to close the provider's tool-use protocol, then writes the custom input into the real user message history through the active-turn pending input path with `source: "plan_approval_feedback"`. This order guarantees provider-visible history is `assistant tool_use` → `tool_result` → `user feedback`, while reusing `persistUserPrompt`, letting the next resume see this feedback. The UI renders active-turn steer of the default source as guided/steer messages; plan approval feedback must render as an ordinary user bubble.
- An ordinary `AskUserQuestion` does not apply this rule: its answer is still the tool-call result; only `ExitPlanMode` approval feedback is upgraded to a new user message.
- The projection layer maps `ExitPlanMode`'s pending permission to a pending elicitation and filters the corresponding `permission.requested` live events, avoiding the UI showing both an ordinary permission dialog and an inputtable dialog.

## Why the Fix

Previously, rejecting `ExitPlanMode` was wrapped as an ordinary tool failure and fed back to the model. After receiving the failure result the model could rethink and resubmit another version of the plan within the same turn, and the user saw a new confirmation dialog before typing any revision feedback. Now a feedback-less `ExitPlanMode` rejection result carries turn control, and the runtime stops the turn immediately after submitting the rejection record, avoiding a self-loop in the plan review phase.

A rejection with feedback cannot stop the turn, but the user's words also cannot be hidden inside a tool result. The reason: this content comes from the user's active input, semantically equivalent to the next query; if only written into a tool result, the UI shows no user bubble, and session resume cannot restore the review trajectory as a real user message. So this path must reuse the real user message persistence chain.
