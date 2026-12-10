# protocol-session-data

The payload schemas of \`v4/storage/sessionData/measure\` and \`v4/storage/sessionData/purge\`: for the Host's "Settings -> Projects" thorough data deletion, measuring and deleting sessions and directory memory via the CLI. Spec: the "thorough data deletion" section of \`docs/superpowers/specs/2026-10-24-project-management.md\`.

Invariants:

- The CLI is project-agnostic: payloads carry only the session root ID and directory (\`workspacePath\` + optional \`workspaceIdentity\`). Descendant sessions are found by the CLI via \`parent_id\`'s own types and \`session_task_link\`; fork does not count as a descendant.
- Size counts only files truly deleted from disk; database row deletions do not count (the store file does not shrink).
- purge is idempotent: an already-absent session succeeds as 0 bytes deleted. A running session is kept whole and returned as \`kept\` (\`reason: "running"\`); a session whose attachments are still referenced by sessions not deleted this run is kept whole (\`reason: "referenced"\`); a session whose files cannot be deleted keeps its row and returns \`failed\` with an error code for retry.
- Method names are frozen in \`transport.ts\`'s \`V4_METHODS\`; old CLIs return method-not-found, and the Host hides the option accordingly.
- Archive permanent deletion additionally has \`deletionPreview\` / \`deletionPreviewBatch\` / \`deletionExecute\`. The batch precheck input is \`{ items }\` (1-100 items), and results are \`{ preview }\` or \`{ error: { code } }\` in order, matching per-item precheck results; spec: the "batch precheck in one scan" section of \`docs/superpowers/specs/2026-09-11-archive-management.md\`.
