# Request security edition

The release policy offers request security validation, consumed by callers through the existing public entry.

- Interaction judgment is a side-effect-free policy: it reads no config and holds no pending or second cache.
- The Host holds request and cancel identities; account credentials are still resolved by the account service; the interaction responder cannot override account identity.
- Release replacement stays contract-compatible, with concrete capabilities free to differ; module registration does not change existing runtime wiring.
