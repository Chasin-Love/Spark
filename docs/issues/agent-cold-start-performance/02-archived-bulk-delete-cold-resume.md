# Archive page "删除全部" ("Delete all") cold-resumes a session per item

Status: needs-triage

## Symptom

Deleting 25 archived tasks in Settings > Archive management takes about 50-75 seconds.

## Evidence

E2E TSL39 runtime log: `window-controller.mutateTask` is called item by item, 1.5-10 seconds each. Before each delete, the agent log shows a full `bootstrap.app.startup` (resolving plugins, connecting 7 MCPs), closed again after the delete.

## Root Cause

- `useArchiveManagement` calls `mutateProjectTask({ kind: "delete" })` serially per task.
- Host deletes via the `deleteSession` command; for an unloaded session, v4-gateway first runs `ensureColdReadyPublisher` cold restore, then the CLI writes the persistent deletion fact.
- Host also has the batch endpoint `deleteArchivedTasks`, but internally it walks `deleteSession` item by item too, taking the same time.

## What Was Done

TSL39's delete-completion wait was relaxed to 120 seconds, verifying behavior against the current real duration.

## To Decide

Whether `deleteSession` can skip cold restore for an unloaded session and write the persistent deletion fact directly. This changes the CLI command's execution semantics, so the spec must be updated first.
