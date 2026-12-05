# Provider regression

A standalone development tool that reads the explicit Provider config and manifest through the run interface of contract.ts, runs the applicable cases under the three-level limits of Provider / Model / Case, and keeps saving redacted snapshots. The only source of detailed behavior is docs/builtin-provider-maintenance/regression-testing.md.

The input config is validated by a Schema; sessions, attachments and tools reuse the public Spark App; dedicated calls reuse the product's processing functions and Model Adapter. Temporary sessions are cleaned up after closing, and cancellation is passed to in-flight requests. Product retry is kept, no everyday user config is read, and no product config is modified. Side effects are limited to calls to the specified vendor, standalone temporary sessions and writes to the report directory.

The executor owns its state, and results are written to a queue that saves immutable snapshots serially. The first plan and the start / end of each item must be persisted; a write failure stops requests. outputDir is the report root, defaulting to the reports next to the Provider config when omitted, and each round creates its own runId subdirectory. The HTML conversion entry only reads results and neither loads credentials nor requests the network.
