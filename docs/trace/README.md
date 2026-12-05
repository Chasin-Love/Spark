# CLI Agent Trace

This directory defines the OpenTelemetry execution traces of the Agent inside `apps/spark-cli`. The docs split into core spec and topical reference
tiers: the core spec defines the stable design, boundaries and integration; the topical references expand the underlying concepts, full fields, and runtime and
operations details.

## Doc structure

| Tier    | Doc                                                                      | Content                                                    |
| -------- | ------------------------------------------------------------------------ | ---------------------------------------------------------- |
| Core spec | [CLI Agent Telemetry design and development spec](./cli-agent-telemetry.md) | Data model, trace topology, design principles, integration, privacy constraints and queries |
| Topical reference | [OpenTelemetry concepts and Spark trade-offs](./reference/otel-concepts.md) | Resource, Context, SpanContext, Parent, Link, Event, etc. |
| Topical reference | [Span, Attribute, Event and Metric dictionary](./reference/schema-reference.md) | Full fields, enums, missing semantics, compatibility projections, events and metrics |
| Topical reference | [Runtime, privacy, performance and ARMS reference](./reference/runtime-and-operations.md) | Runtime lifecycle, propagation, redaction, capacity, testing, queries and Dashboard |

The core spec and the topical references together describe the current implementation: design principles and business integration follow the core spec; field definitions, runtime behavior and
platform statistics follow the corresponding topical reference; method signatures and type constraints follow the TypeScript Contracts.

## Adjacent but independent local observability

- [Desktop Renderer user action Trace](./desktop-renderer-user-action-trace.md)
- [CLI local Usage Observability](../../apps/spark-cli/docs/design/v2/usage-observability.md)
- [CLI local Debug Observability](../../apps/spark-cli/docs/design/v2/debug-observability.md)

Desktop Renderer Trace records only Desktop UI semantic operations and never propagates to the CLI; the Usage and Debug docs stay inside
the CLI package, describing the local SQLite fact source and the local debugging facility respectively. They are not part of the CLI Agent ARMS Trace Schema,
and can be used for Trace reconciliation and fault diagnosis.

## Historical designs

The docs below are for archaeology only; never use them as the basis for new Spans, Attributes, Events, Metrics, queries or dashboards:

- [V1 Model API observability design](./archive/model-api-observability-v1.md)
- [V2 Turn Trace observability design](./archive/turn-trace-observability-v2.md)
- [V4 → V5 upgrade design](./archive/telemetry-v4-to-v5-upgrade-design.md)

## Doc maintenance rules

1. When the overall principles, integration interfaces or system boundaries change, update the core spec.
2. When adding or changing a Span, Attribute, Event, Metric, enum, compatibility alias, privacy rule or statistics definition, the corresponding
topical reference must be updated; the full field dictionary must be maintained in sync with code changes.
3. Once a phased review or migration plan is complete, move it into `archive/`; never keep multiple versions in the main directory.
4. Code, tests, ARMS queries and Dashboards must not depend on archived docs.
