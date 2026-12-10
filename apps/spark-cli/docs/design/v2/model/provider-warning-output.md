# Provider warning output policy

## Background

The stdout of headless `--prompt` is the model answer consumed by the user or a script, and stderr should carry only errors that Spark itself can explain and act on. Compatibility warnings from the Node runtime, provider SDK and AI SDK are dependency-layer diagnostics: they can go into controlled debug logs or test assertions, but should not directly pollute ordinary `--prompt` output.

## Output contract

- When `--prompt` succeeds normally, stdout outputs only the final answer or the `--json` payload.
- Ordinary stderr keeps Spark-formatted local errors, provider business errors, cancellation, permission denials and verbose stack information.
- Known, non-actionable dependency-layer warnings are filtered uniformly at the CLI entry, including Node TLS environment warnings, known Node/loader warnings, and the AI SDK Anthropic-compatible thinking budget warning.
- Filtering must be an exact or narrow match, and must not swallow unknown stderr, provider error bodies, permission prompts or user command output.
- A model/provider option that can avoid a warning at the source should be filled in first in the capability policy. For example, Anthropic-compatible thinking mode must explicitly declare `budgetTokens`, so the AI SDK does not use an implicit default.

## Test coverage

- The CLI warning interceptor covers the Node TLS warning and the AI SDK Anthropic thinking budget warning, and proves that unknown stderr is kept as is.
- The capability/default policy of the Anthropic-compatible thinking toggle covers `budgetTokens`, ensuring GLM/DeepSeek Anthropic-compatible mode does not depend on the implicit default budget of the AI SDK.
