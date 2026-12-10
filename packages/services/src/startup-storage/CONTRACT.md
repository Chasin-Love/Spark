# Startup storage barrier

main only schedules the startup; this adapter calls the CLI located by the existing resolver to run \`storage-migrate\`. Database paths and migration SQL belong to the CLI; this module does not open databases, nor start app-server, model, MCP, or session.

Keeps the executable/runtime prefix arguments (bundle paths with spaces), removes app-server/agent-server and their run arguments, executes with an argument array, and forbids shell concatenation. The environment is injected by the startup entry and resolver, preserving a custom dataBaseDir. Commands not matching the original Agent conventions are rejected; wrapper behavior is not guessed.

Success requires a zero child-process exit and versioned strict JSON back; after shared schema validation the migration result is returned. Non-zero exits or parse failures propagate to main's existing retry/backup/exit interaction. No timeout restart or retry queue; the SQL runner handles idempotency, locking, and rollback itself. Output caps prevent runaway output; no execution deadline is set by database size.

Order: app migration -> CLI storage-migrate -> both succeed -> scheduler/Host/window. The two stores do not claim a cross-process atomic transaction; retries rely on each store's ledger, and unknown future ids and checksum rules are still enforced by the shared runner.
