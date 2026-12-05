# local-ttft-contract

The shared contract of the protocol and the local async log queue. No file or network I/O; writes are injected by the adapter. Correlation, capacity, and clock skew are all bounded; localOnly is frozen at send start.

Full timing, fields, and validation criteria: \`docs/monitoring/ttft-stage-telemetry.md\`.
