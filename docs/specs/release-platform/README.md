# Release Platform Contract

This is the v1 contract entry between z-code and the standalone packaging platform.

| File | Purpose |
| --- | --- |
| [`release-candidate.v1.schema.json`](./release-candidate.v1.schema.json) | Machine-validation schema for candidate versions and platform artifacts |
| [`release-platform.v1.openapi.yaml`](./release-platform.v1.openapi.yaml) | OpenAPI 3.1 description of the control plane REST API |
| [`release-platform-api-v1.md`](./release-platform-api-v1.md) | State machine, validation rules, errors, events, security and migration constraints |
| [`docs/adr/0004-release-packaging-platform-contract.md`](../../adr/0004-release-packaging-platform-contract.md) | Why the platform hosts candidate state and formal releases |

## Required Before v1 Implementation

1. Bring `release-candidate.v1.schema.json` into the platform server and worker contract tests.
2. Unify the notes revision as `sha256:<hex>` + RFC 8785 JCS computation.
3. Adapt the current runner shared directory into an object-storage candidate prefix; the shared directory must not enter the platform API.
4. The platform server must re-read objects and validate size, SHA-256, SHA-512 and the base update YAML.
5. The publish endpoint must implement idempotency, auditing and `publish_failed_retryable` retry.

The current `release:approve` and runner shared directory in z-code are migration-period compatibility paths, not the platform v1 final source of state; the repo no longer generates an extra `candidate-manifest.json`.
