# Read File State Resume

## Background

In user feedback `ZCT-202606-B2299F52`, when editing an existing HTML file on Win11 the user was repeatedly blocked by
`File has not been read yet. Read it first before writing to it.`. The logs show that in the same
session the model did `Read limit` several times and `Write` still failed, and it succeeded only after a complete `Read`.

The root cause is a flaw in the semantics of two layers:

- Spark's `readFileState` exists only inside the current `ToolExecutor` runtime, and `resume` restores only the
  provider-visible message history, without rebuilding the read-state from the historical tool transcript.
- Spark treats an `offset` / `limit` read as `isPartialView`, and `Write` accepts only a strict
  full read; the correct same-runtime guard is to reject a file that was never read or is `isPartialView`, and `offset`
  / `limit` by themselves are not `isPartialView`.

2026-10 revision: resume no longer skips a range `Read`. Cold restore and same-runtime use the same rule: for each file only the
most recent read or write record is kept. For records left by `Read`, `Write`, `Edit` and workflow drafts, the Read dedup and
check-before-write results for the same stretch of history are the same before and after a restart; records backfilled by Bash and injected by Recall are not persisted, and are absent after resume. Exceptions:

- A full view is restored without keeping `offset` (both `0` and `1` are recorded as unspecified), so a full Read with an explicit `offset: 0` does not hit the dedup after a restart.
- Records written when compaction adds files back exist only in the live table and are not persisted; they are absent after a restart or rewind (see "After compaction" below).

## Resume contract

An ordinary `resume` adds no independent persistence table, and does not write read-state into the provider-visible history.
It rebuilds the runtime-local `readFileState` from the current active transcript. A live record contains what the model saw:
`content`, `offset`, `limit`, `isPartialView` and the timestamp used for the stale guard; the persisted snapshot does not store the body,
and stores only the body's `contentSha256` (see "Snapshots do not store the body" below). The recovery source may only use the structured read-state persisted in the completed tool part
metadata, in which the timestamp uses `mtimeMs`, and the file system adapter's
`revisionId` is kept at the same time:

- Scan only the messages that are still active after compact / rewind.
- Every successful `Read` is restored, including a range `Read` with an explicit `offset` / `limit`; each file keeps only the most recent one.
  "Most recent" follows the order in which live read state is written: between different assistant messages, in history order; for the
  tools within one assistant message (possibly parallel), replayed by the snapshot's `snapshotIndex`. A part is persisted in declaration order before the tool starts, and on completion it is updated in place
  with its position unchanged, so part order is not write order; nor is the order in which tool results return (after the handler writes there are still asynchronous steps such as serialization,
  the PostToolUse hook and result events). The executor takes a number when the tool records the snapshot, and this step is in the same
  synchronous step as writing the live state, so the sequence number is the live write order. A Read that returns `file_unchanged` writes no live state and records no snapshot;
  cold restore skips such results (including those whose snapshot was already stored in old data), and restores the same view and time from the real read before it. When that earlier
  read is not in the active history (for example it was already compacted into a summary), this file is not restored. The model-visible history goes by `blockIndex`
  (old data by `declarationIndex`) and is not affected (see
  [tool history order repair](../../../../../../docs/design/v2/tool/tool-history-order-repair-proposal.md),
  [Assistant content block order](../model/assistant-block-order.md)).
  When the snapshots in one message all carry `snapshotIndex` they are sorted by it, otherwise (old data) the part's original order is kept. One that the token cap
  truncated, a `Read`, is restored as `isPartialView: true`.
- A successful `Write` / `Edit` is restored as the current file state from the full-view snapshot persisted in the completed tool part metadata.
  Resume does not read the current disk to fill in: an external manual save must not be treated as read by the model.
- The recovery process only affects this runtime's file mutation guard, and produces no new model messages, stream events or
  app protocol fields.
- Records written by cold restore carry the in-process marker `restoredFromSession` (not put into the tool part metadata), which compaction
  uses when choosing files to add back to tell the ordering basis apart (see below). Records rebuilt by rewind in the same process do not carry this marker, and like live
  records are sorted by `mtimeMs`.

Same-runtime read semantics:

- `readFileState` has one entry per file path (paths are compared by the existing normalization, with Windows drive letter case not distinguished). Each
  `Read`, `Write`, `Edit` and workflow drafts all overwrite the record of the same file; Bash backfill and Recall injection add one only when this file
  has no record yet. Lookup takes only this one record.
- `isPartialView` means the content the model saw is incomplete or was truncated by a tool, for example truncated by the token cap.
- An explicit `offset` / `limit` is a range view, and is not automatically equivalent to `isPartialView`.
- Before modifying an existing file, `Write` / `Edit` must find the latest read-state of the same file, and reject
  `isPartialView`。
- For the stale fallback, only a strict full read may be let through when mtime advanced but the content is the same; a range
  read must require a re-read when mtime advanced. A record with a body compares the body directly; a record rebuilt from a new snapshot by cold restore or rewind
  has no body, and compares the sha256 of the current content with `contentSha256`, with a result the same as comparing the body.

## After compaction

When compaction adds files back ("File recovery" of `rewind-compact.md`) it re-reads the current content on disk, and then arranges the read state by the result:

- After persistence succeeds, the live table is cleared in place, and then the added-back records are written from old to new, with the newest file last (consistent with other writers).
  The table is the same Map shared by the executor, and no new object is swapped in.
- Files added back successfully: a full-view record (`sourceTool: "Read"`, without `offset` / `limit`), after which a Read of the same view
  returns `file_unchanged`, and Edit / Write can modify directly.
- Files over the single-file token limit, with only a reference hint placed: a record with `isPartialView: true`, after which Read returns the body,
  and Edit / Write require a full read first.
- Files over Read's file size limit, with only a reference hint placed: no content was read, and no record is written.
- Files dropped because of the total limit, failed to read or skipped: no record is written.
- These records are not persisted: the added-back attachments have no snapshot, and the hydrator scans only tool results. After a restart or rewind these records are absent, Read
  returns the body, and Edit / Write require a read first.
- `MEMORY.md`: at the end of compaction the index is re-read, and after the live table has been filled with the added-back records, one more
  `seededFromContext` record generated from the re-read content is written (same rules as at session start). When the index does not exist or is unreadable nothing is written.

## Spark implementation boundary

`AgentRuntime` holds one `ReadFileStateMap` shared within a session lifecycle, and the same map is passed in when constructing the
`ToolExecutor`. `resumeFromStore` clears and rebuilds this map at the same stage as restoring the provider-visible history,
so that the recovery boundary is consistent with the message history hydration.

At session start the `MEMORY.md` index is loaded by context, and a record with `seededFromContext` is written at the same time
(an in-process field, not put into the tool part metadata). Rewind rebuild keeps this record and rebuilds only the other records by the active history;
resume clears everything, and the context initialization writes it again. If the rolled-back part read or wrote
`MEMORY.md`, this record has already been overwritten by a tool record, and is cleared together with the rollback.

The read-state hydrator must be independent of the UI, the desktop service and the remote-control replayable stream. It reads only the tool parts returned by
`SessionStorePort.messages()` and the current `FileSystemPort`, adds no
`@spark/protocol` field, and does not change the message flow of desktop continuous or web remote replayable.

A successful `Read`, `Write`, `Edit` and an inline draft additionally save a versioned snapshot in the completed tool part metadata:
`readFileState` snapshot：

- `tool`, records the tool name of the snapshot; on recovery it must match the tool name of the tool part, to avoid other tool metadata being misused.
- `schemaVersion`, for later compatible evolution.
- `path`、`contentSha256`、`offset`、`limit`、`isPartialView`、`mtimeMs`、`sizeBytes`、
  `revisionId`, corresponding to the recoverable fields of the runtime `ReadFileStateEntry`; `mtimeMs`,
  `sizeBytes` and `revisionId` must all be present, otherwise this metadata does not take part in recovery.
- `contentSha256`: the sha256 of the live record body, computed over UTF-16LE encoding (the code units of the JS string take part in the hash as they are), lowercase hex.
  The snapshot does not store the body itself.
- `readAtMs`, uses the tool completed time as the watermark time after recovery; it is only a time, and does not take part in recovery ordering.
- `snapshotIndex` (optional), the sequence number the executor takes when the tool records the snapshot, one counter per runtime, only increasing;
  it is compared only within the same assistant, and its absolute value has no meaning. Old versions read metadata by field name, and ignore this field.

Resume recovery priority:

1. When `metadata.readFileState` exists, the schema matches and the freshness metadata is complete, the
   structured snapshot is restored directly. A new snapshot with `contentSha256` is restored as a record with only the hash; one without `contentSha256` is
   an old snapshot written before the upgrade, carries the body `content`, and is restored as is as a record with a body. When neither field exists it is not restored.
2. When `metadata.readFileState` is missing or lacks `mtimeMs` / `revisionId` / `sizeBytes`, that
   historical `Read` is skipped, and the cat-n text is not parsed from the `state.output` string.
3. A successful `Write` / `Edit` is restored from the full-view snapshot persisted in the completed tool part metadata,
   with the same schema and freshness requirements as item 1; the tool input is not taken, and the disk at resume time is not read (an external
   manual save must not be treated as read by the model). A historical `Write` / `Edit` without this metadata is not restored.

### Snapshots do not store the body (2026-11-11)

Background: snapshots used to save the complete body of the live record. Each successful `Edit` stored a whole modified file, with no size limit;
editing the same large file N times left N full copies in the history. When opening a long session, or updating the list index after a task ends, the CLI reads out and
parses all parts, and the JS heap was filled by these snapshots (in a user's long session, 704 MiB of a 745 MiB part total was tool metadata; the local database's
6,195 Edit snapshots total 561 MiB, the largest single one 23 MB). The body of a `Read` snapshot duplicates `state.output`, and the body of a `Write`
snapshot duplicates the tool input.

After recovery, the body is used for only one thing: for a strict full read record, to judge whether the content is the same when mtime advanced. Read dedup looks only at
mtime and size, compaction add-back re-reads the disk, and the Bash post-write hint looks only at mtime. Judging "is it the same" needs only the body hash,
so the snapshot stores only `contentSha256`:

```text
live record (in-process): content full text ──write snapshot──▶ metadata: contentSha256 = sha256(content)
cold restore / same-process rewind rebuild: metadata ──▶ the record has only contentSha256, no body
pre-write stale check: compare the body when there is one; compare sha256(current content) when there is only the hash
```

- The hash is computed over the same string used when comparing live records, in UTF-16LE encoding, so equal hashes are equivalent to equal strings, and the judgment result
  is the same as comparing the body originally. UTF-8 is not used: UTF-8 encoding replaces every lone surrogate with U+FFFD, and two
  bodies that differ only by a lone surrogate would get the same hash. No extra "different byte count means stale" shortcut is added, to avoid changing the result when the on-disk byte count and the
  decoded body disagree.
- `schemaVersion` is not bumped, and old and new snapshots are told apart by whether `contentSha256` exists. Old snapshots in existing sessions are not migrated or rewritten,
  and after cold restore or rewind rebuild they continue to be compared with the body, and die out naturally with the session.
- When an old-version CLI recovers, it requires `content` to exist, and on reading a new hash-only snapshot it skips the recovery, and before `Edit` / `Write` requires
  a fresh `Read`; the downgrade is safe.
- Fork and selection side chat still copy the parent session's parts as before; once snapshots are smaller the copies get smaller too.
- In-process live records still keep the body; keeping only the hash for large files in memory is a separate later step.
- `readFileState` is used only inside the CLI, and removed before protocol projection (`message-mapper.ts`), so the App and remote control are not affected.

A recovered record additionally carries the original spelling of `file_path` in the tool input (the `requestedPath` of the read state, present only when it differs from `path`),
taken from the `input` of the same tool part, the same as the value the tool recorded when live. Read permission rules match against the original string, and compaction add-back uses it and
`path` to judge deny once each ([rewind-compact.md](../rewind-compact.md) file recovery). The original spelling is not written into the metadata snapshot.
Fix reason (2026-10-27): the original spelling used to be persisted with the snapshot; records written before this field appeared (including released versions) do not have it, and after an upgrade cold restore,
the add-back judged only by the normalized path, so a deny rule written in a relative form could not block it; the tool part's input has always been stored, so both old and new records can get it.

The code comments need to explain this easily misjudged point:

- `isPartialView` has the semantics "the model view is incomplete", and is not an alias of `offset` / `limit`.

## Verification requirements

- After resume following a full `Read`, the next `Write` to an existing file no longer reports unread.
- After resume of a history with only a range `Read`, `Write` passes the unread guard when the file is unchanged, the same as
  same-runtime.
- After resume of a history with a full `Read` followed by a range `Read`, what is restored is the range `Read`; a further full `Read`
  returns the body, the same as same-runtime.
- After resume of a history with a full `Read` followed by a token-truncated full `Read`, the latter is restored as
  `isPartialView` and overwrites the old full `Read`.
- After a same-runtime range `Read`, `Write` can pass the unread guard when the file is unchanged.
- An `isPartialView` read-state is still rejected by `Write` and `Edit`.
- After compact / rewind, only the tool results in active messages restore read-state.
- A Read that returns `file_unchanged` records no snapshot; the snapshot of such a Read in old data is skipped at cold restore, and the view and time of the earlier
  read are restored.
- After compact, files added back successfully are in the live table: Read returns `file_unchanged`, and Edit does not report unread; a file over the single-file limit
  is a partial view; a file that was dropped or failed to read has no record. After a restart or rewind none of these records exist.
- After rewind the context record of `MEMORY.md` is still there, and `Write` to `MEMORY.md` does not report unread; after resume it is written again by
  the context initialization.
- Multiple reads of the same file keep only one record, and lookup does not traverse the whole table.
- Windows drive-letter path normalization keeps the existing behavior.
- Snapshots newly written by `Read`, `Write`, `Edit` and inline drafts carry `contentSha256`, and do not carry `content`.
- After cold restore or rewind rebuild of a record with only `contentSha256`: when the file is only touched (mtime advanced, content unchanged),
  `Edit` / `Write` are let through; when the content changed, stale is reported.
- After cold restore or rewind rebuild of an old snapshot with a body and without `contentSha256`, the judgment result is the same as before the upgrade.
- For two bodies that differ only by a lone surrogate, a record with only the hash is also judged different, the same as comparing the body.
- The cold restore E2E with a real CLI and real SQLite covers the three items above: the `e2e/compact-microcompact`
  `read-state-hash-resume` case. Same-process rewind rebuild is covered by core unit tests
  （`read-file-state-content-hash.test.ts`）。
