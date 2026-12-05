# Agent process exit diagnostics contract

A pure-function module: input is the Agent runtime's exit code, signal, and stderr tail; output is the redacted
`errorName / errorCode / errorMessage / errorStack / errorFingerprint / diagnosticClass`，
and the exit reason derivable from the exit code (currently only Windows \`0xE0000008\` -> \`native_out_of_memory\`).
No IO, no state. The current caller is desktop stability reporting (\`desktopStabilityTelemetry.ts\`);
the later Host-side runtime unexpected-exit notice (\`fix/runtime-exit-notice\`) also calls here; rules are not maintained separately.
\`redactAgentDiagnosticSecrets\` is the credential-masking rule for stderr / error text, shared before services collect stderr and
desktop main reports; idempotent on already-processed text.

Rules and fields: [Agent process crash ARMS reporting](../../../../docs/monitoring/agent-process-crash-arms.md).
