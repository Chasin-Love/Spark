# Todo 39: Settle the Strict JSON Schema Output Capability Naming

> Status: covered by Todo 74 (superseded)

> Status: draft, pending discussion
>
> Date: 2026-08-28
>
> Source: Project Memory Model Selection Review

## Background

Model Properties currently uses `supportsStructuredOutput` to describe an output capability. The name is easily read as "can output JSON",
"supports JSON mode" or generalized structured text output, but its actual semantics in the existing runtime chain are narrower: the model and the target API Schema can accept
a caller-provided JSON Schema and apply strict Schema constraints to the response.

The field is currently used both as a static fact of Model Config and by the Runtime, before sending `responseJsonSchema`, to judge whether the current Active Model has
the capability. A name whose semantics are broader than the fact makes config authors, runtime callers and the settings UI confuse "plain JSON output", "strict Schema-constrained output" and
"tool calls", and can cause wrong declarations in Built-in Model Config.

## Goal

- Establish an accurate, unique capability name for "strictly constraining model responses by a caller-provided JSON Schema";
- Make Config, Effective Model Config, Active Model, Runtime, Adapter, Protocol, UI and tests use the same semantics;
- Clearly distinguish strict JSON Schema output, plain JSON mode, prompt-requested JSON text and Tool Calls;
- Keep capability judgment sourced from the current Active Model's frozen Properties, never inferred at runtime from Model ID, Provider or API Type;
- Let Built-in and Personal Model Config authors declare the capability accurately against a clear contract;
- Clear the ambiguity and compatibility leftovers of the old name, keeping one authoritative field in the end.
