# File Tools Atomic Write E2E

This harness covers the real handler of the CLI file tools down to the real `NodeFileSystemAdapter` path, does not depend on a model, does not access the network, and needs no provider fixture.

Cases:

- `write-preserves-executable-mode`: After `Write` overwrites an existing `0755` script, the execute bit is kept.
- `edit-preserves-executable-mode`: After `Edit` modifies an existing `0755` script, the execute bit is kept.
- `write-rejects-symlink-target`: When `Write` writes to a symlink path, it refuses to pass through the symlink, and the real target content is unchanged.

First build the dependent dist from the repo root:

```bash
pnpm --filter @spark/contracts build
pnpm --filter @spark/shared-types build
pnpm --filter @spark/adapters build
pnpm --filter @spark/core build
```

Then run:

```bash
node apps/spark-cli/e2e/file-tools-atomic-write/run.mjs
```

Windows returns skipped, because this case verifies the POSIX `0755` mode semantics.
