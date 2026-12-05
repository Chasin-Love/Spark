# remote-resident-rows-range

When a phone browses a project's task list, it preloads the latest page of sessions with \`rowsRange\`'s \`residency: "resident-only"\`. This module is the Host-side execution-end capability check: it forwards only when \`runtime/capabilities\` declares \`residentRowsRange: true\`.

Invariants:

- Read-only: reads only sessions already in memory, never starting a workspace CLI, cold-restoring, or rebuilding projections.
- Old CLIs do not know \`residency\` and would strip the parameter and cold-restore; when the capability is undeclared or the query fails, it is uniformly treated as unsupported, and the Host returns \`proto.sessionNotResident\`.
- Capability results are cached per client; query failures are not cached and are re-confirmed next time.
