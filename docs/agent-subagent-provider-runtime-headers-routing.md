# Explore sub-agent provider runtime headers routing

## Background

The desktop side subscribes to dynamic session events through the parent task's sessionId. The Explore sub-agent creates its own child sessionId inside the CLI, used for child session events, persistence and trace archiving.

Start Plan / bigmodel Start Plan needs to refresh `provider-runtime-headers` before each real model request, for example the one-time header the official version needs for request security validation. This refresh is not an ordinary session event and is not mirrored back to the parent task through `mirrorSubagentToolEvent`; it is a standalone Spark Protocol request.

## The problem

Before the fix, the Explore sub-agent reused the parent runtime's `providerRuntimeHeadersPort`, but the refresh request was issued by the child runtime, so the request carried the child sessionId.

After the desktop agent service receives a `provider-runtime-headers` request, it dispatches the dynamic event by the sessionId in the request; the UI subscribes only to the parent task's sessionId and never to `sess_subagent_agent_*`. As a result, the sub-agent's runtime headers request landed on a child session channel nobody listened to: the renderer would not handle the request and would not call `respondProviderRuntimeHeaders`, so the sub-agent's model request waited forever, until the user stopped it or the request was cancelled.

## Fix principle

The Explore sub-agent's child sessionId is still kept for the CLI-internal ledger:

- Child session event persistence is still written under the child sessionId.
- Sub-agent lifecycle / tool events are still mirrored to the parent task by the existing logic.
- The trace context and the parentSessionId relationship are unchanged.

Only when the sub-agent calls `providerRuntimeHeadersPort.refreshBeforeModelRequest` outward is the request sessionId changed to the parent task's sessionId. This routes runtime headers requests to the parent task channel the desktop UI already subscribes to, matching the outward semantics of the existing `mirrorSubagentToolEvent`: a sub-agent's user-visible blocking interaction belongs to the parent task.

## Scope of impact

This fix only affects model requests that need `provider-runtime-headers`, currently mainly Start Plan / bigmodel Start Plan. It does not change the session storage primary key, and it does not write the child session's persistent data into the parent session.

If other standalone blocking protocol requests from sub-agents are added later, each must explicitly decide whether it should route to the child session or the parent task session; do not assume the eventSink mirroring covers protocol requests.

## 2026-09-08 request isolation

The desktop production consumer is now a workspace-resident controller; parent session routing is kept.
A runtime headers response returns to the sub-agent's current model call through a unique requestId, and the Host no longer rewrites the parent runtimeModel with the child model.
Each child/parent model call owns its own request-period retry budget, not shared; parent user input is not edited and completed tools are not replayed.
