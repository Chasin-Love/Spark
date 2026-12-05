# Monitoring Documentation Index

This directory holds App/RUM, Conversation business events, resource monitoring, product-specific instrumentation and test monitoring.
The CLI Agent OpenTelemetry execution chain has moved to
[`docs/trace/`](../trace/README.md) and is no longer mixed with the other monitoring docs.

## App, Renderer and Processes

- [Performance monitoring](./performance-monitoring.md)
- [Performance telemetry event catalog](./performance-telemetry-catalog.md)
- [ARMS Electron monitoring](./arms-browser-monitoring.md)
- [Agent process crash ARMS reporting](./agent-process-crash-arms.md)
- [All-process CPU / memory monitoring telemetry](./process-resource-telemetry.md)
- [All-process resource dashboard and queries](./dashboards/process-resource-dashboard.md)
- [MCP process lifecycle ARMS reporting](./mcp-process-arms-telemetry.md)
- [Process memory local diagnostics log](./memory-diagnostics-log.md)

## Conversation and Business Events

- [V4 conversation telemetry compatibility spec](./conversation-telemetry-v4.md)
- [Business quality monitoring](./business-monitoring.md)
- [Agent step real model and token attribution](./agent-step-model-token-attribution.md)

## Product-Specific

- [Plan Usage ARMS custom events](./plan-usage-arms-telemetry.md)
- [Remote scenario usage telemetry V1](./remote-usage-telemetry-v1.md)
- [Remote workspace connection ARMS custom events](./remote-usage-arms-telemetry.md)
- [Off-Peak Task telemetry V1](./off-peak-task-telemetry-v1.md)
- [Session first-open ARMS telemetry](./session-open-telemetry.md)
- [Scheduled task / idle task message telemetry](./automation-message-telemetry.md)

## Engineering Quality

- [E2E Metrics Bitable Dashboard](./e2e-metrics-bitable-dashboard.md)

The docs in this directory only cover their own monitoring channel or product feature, and must not redefine the CLI Agent Trace Span,
Attribute, Event, Metric, privacy and statistical basis. Related changes are updated uniformly in
[`docs/trace/cli-agent-telemetry.md`](../trace/cli-agent-telemetry.md)。
