# Remote Project Does Not Converge to the realpath identity After Creating a Task from a Symlink

Status: ready-for-human

## 2026-11-11: Evidence Boundary of Business Impact

The currently confirmed result is that the same physical directory forms two workspace identities / logical sessions.
Task loss, wrong config, file overwrite or wrong writes have not been proven through actual business operations, so those consequences cannot be treated as confirmed defects.
Task and workspace state are isolated by identity, so viewing existing tasks, reading config and resuming execution across the real path and the link entry
still need dedicated verification. The current R3 realpath contract for new directories stays in force, and historical task identities must not be rewritten because of it.
This round does not modify the product, nor promote this case; its business consequences are marked as pending verification.

## 2026-11-10 Promotion Re-check

`local-docker-20261110104324-f9ea62` failed again on the same identity-readiness assertion.
`source-lines.json` confirms the symlink fixture is valid, and `cd -P` resolves to the real directory;
after creating the new project the active identity/path is still the link directory. In later WebDriver snapshots, the real directory's original tab
and the link directory's active tab coexist; the identities did not converge. The second alias line and its sync assertions were not reached.

The current R3 identity spec §3.2 still lists realpath of new-directory selection as a known gap, so this is not a stale assertion to delete.
For this round the user asked not to modify the product for now and to keep pending; the expected path was not changed and the readiness condition was not weakened.

## Reproduction and Run Evidence

Business baseline `d31e735905cf744e75a0a93548a80acabe871ae5`, test build.
Batch `r3-server-20261011105317614-4a6780`, `sourcelines`.

1. On the same SSH Source, create a real directory A and a symlink pointing to A.
2. Create a remote project for A and a draft from the project, producing the canonical workspace attachment.
3. Create another project for the symlink, then a draft from that project.
4. Wait for the current execution identity to converge to A; still failing after 60 seconds.

The run log at 19:00:51 records the Host `bound remote workspace context` path as
`/home/dev/r3-workspace-link`, with sessionId `5fd8a173-9662-4a51-8970-602e7b97a241`.
Main/Renderer then used `remote:server:<same Source ID>:/home/dev/r3-workspace-link`.
In the failure snapshot the active identity/path is still the link path; the original A tab keeps
`remote:server:<same Source ID>:/home/dev/r3-workspace-a`, with sessionId
`569d26f6-a878-4c6e-998e-733fa916ce0e`。

```text
project A root = realpath → workspace A / attachment 1
project B root = symlink → workspace link / attachment 2
expected: the projects may differ, but the execution workspace converges to the same A via remote realpath
```

## Contract and Impact

The [R3 identity contract](../../architecture/r3-source-server-remote-architecture.md) §3.2 requires running realpath on the remote before
opening a workspace, avoiding two identities from a symlink alias.
The [current project contract](../../superpowers/specs/2026-10-10-session-manage-upstream-integration.md) allows multiple projects to share a directory,
so the old case's "a second project must not appear" assertion has been migrated; allowing multiple projects does not equal allowing one real directory to produce multiple execution identities.

The phenomenon is confirmed in the Host binding log and Renderer snapshots, and cannot be explained away as the old project-count assertion or a sidebar selector failure.
It affects attachment reuse of the same directory and task run-context attribution. The exact call site that skips realpath still needs locating during the business fix;
this round does not modify product code, nor change the expected path to the symlink to erase the failure.

Evidence directory: `packages/desktop/.e2e-artifacts/r3-server-20261011105317614-4a6780-sourcelines/`;
the corresponding run log is kept in the same batch's `r3-server/run-logs/`. The test helper has been given a strict readiness check for project identity;
that patch still awaits re-verification on the same baseline, and a static check does not count as an E2E pass.

## 2026-10-20 Latest staging Re-check

Baseline `52cd1bc1d3`, batch `r3-server-pending-52cd-b-pending-sourcelines` still fails.
This time the link fixture was verified first: `ln -sfn` returned 0, `test -L` succeeded, and remote `cd -P` / `pwd -P`
returned `/home/dev/r3-workspace-a`. Then the active cwd and identity from the real project-creation entry
still contained `/home/dev/r3-workspace-link`, and a separate logical session was created.
Evidence is that batch's `source-lines.json`, the Host binding log and the WebDriver failure snapshot.
The second alias line and the Provider sync assertions were not reached, so their failure is not inferred from this.

The identity-ownership boundary of the [project design](../../superpowers/specs/2026-09-09-virtual-project-design.md) must be preserved:
the cwd / identity of an existing project or historical task is provided by its owning Host, and the Renderer must not realpath again and rewrite it;
plain folder selection should still resolve the canonical path. This case creates a new project from the directory browser, not reopening a historical task.
Currently `DirectoryBrowser.navigateTo` only validates `readdir` and keeps the input path;
`projectService.readDirectory` only runs `normalize` and does not resolve symlinks either.
So the problem should keep being located in the path chain from new-directory selection to project-root persistence, and must not be fixed by rewriting
existing identities at Host binding time. The concrete business fix is still to be handled separately; this round only adds test fixture verification and run evidence.
