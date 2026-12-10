# File mention stability and Host search

> 2026-09-16: Composer `@` queries file candidates through the Host and no longer downloads the full file index.

## Scope and contract

- Only the query and index ownership of `@` file candidates migrates; the file tree and command center keep using the original chunked list interface.
- Reuse the current `.forgeignore`, directory filtering, hidden-file and symlink rules, and the existing fuzzy matching/ranking. The pure matching algorithm lives in shared, and old UI entries keep reusing the same algorithm.
- Add `IFileService.searchWorkspaceFiles({ rootPath, workspaceIdentity?, query, limit?, refresh? })`, returning `WorkspaceFileEntry[]`. Default/max 1000 entries; an empty query still follows the existing file priority order, and Composer keeps its current preview count.
- The interface goes only through the existing file RPC; public RPC, attachment, Agent protocol, and continuous/replayable restore semantics are unchanged.

## State, cache, and timing

```text
Renderer (keyword, current query result, error state)
    -> file.searchWorkspaceFiles(query, limit, workspaceIdentity)
    -> the workspace's Host (sole owner of file scan/index)
       -> .forgeignore + 60s index cache + bounded candidate matching
    <- at most limit candidates

query / workspace / service / enabled change
    -> stale query results invalidated -> only the latest query may update the panel

loaded + non-empty query with no hits
    -> at most one refresh:true per query -> Host rescans bypassing the cache
error -> stop automatic requests -> only close-reopen / switching workspace or service recovers
```

- The cache belongs to the file service instance, isolated by `workspaceIdentity?.trim() || rootPath`, and validates the rootPath and `.forgeignore` fingerprints. The index's short 60s TTL matches the existing Host policy; scans of the same key are deduplicated; the cache is size-capped and expired entries are removed.
- After a rule change, the next query runs under the new rules; a refresh must not be swallowed by the old cache, and an old scan's completion must not overwrite a later scan.
- Closing the panel clears the Renderer query/error state; reopening requests the Host. The UI no longer holds the full candidate array or a file-search Worker.
- The Host builds candidates and matches in batches, yielding the event loop between batches; query results are size-capped, and the input side does not carry the transfer/decoding of a full index.
- Local and remote both use the file service of the current workspace; same path with different identity, or different services, share no cache or in-flight query. Phone reuses the same hook and RPC and builds no separate Host.

## Impact brief

| Item              | Conclusion                                                                                                                                   |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Capability/layer  | Composer file references; option-source and cache owner migration                                                                                      |
| UI Surface Matrix | desktop/phone Composer `@` -> MentionPlugin -> useFileMentionProvider -> file service; input/display belong to the UI, the index to the Host, and post-selection Markdown is unchanged |
| Shared vs. diff   | `.forgeignore` and the matching algorithm are shared; the file tree/command center keep the full packed+Worker data path                                                          |
| must-inspect      | file service interface, index owner, provider latest result/error state, cross-workspace isolation                                                             |
| invariant-only    | RPC protocol, other mention groups, file tree/command center, desktop continuous / phone replayable                                                          |
| State and commit  | Host in-memory index; bounded UI results; post-selection canonical mention and send behavior unchanged, no new persistence                                                    |
| Codegraph         | useFileMentionProvider -> MentionPlugin -> LexicalChatInput (depth 2); the service list interface code follows the fast-forwarded disk, the index is rebuilding                |
| Graph drift/update | the existing @ surface lacks a file index owner; add the Host search service node and options-from relation                                                     |
| Open questions    | none; this session confirmed only @ search changes, public RPC unchanged                                                                                           |

## Acceptance and test plan

| Case  | Setup and action                                      | Assertion/evidence                                                             |
| ----- | ----------------------------------------------------- | --------------------------------------------------------------------- |
| MFH01 | open @, search, and select in a large workspace; desktop width and phone width | the search interface returns bounded results without length/range calls; files are selectable and input responsive; UI E2E |
| MFH02 | query the same index with empty string/name/path/CJK/case/no-hit | consistent with the existing fuzzy ranking; service + algorithm unit tests                                  |
| MFH03 | create a file externally after a miss, then re-query/rescan | refresh bypasses the cache; service and hook unit tests                                    |
| MFH04 | change keyword, identity, or service during a delayed response, or close the panel | stale results must not overwrite; hook unit tests                                             |
| MFH05 | type more after a query error                        | no retry loop; close/reopen recovers; hook unit tests                                   |
| MFH06 | change .forgeignore, two services/identities on the same path | new rules take effect, isolation holds; service unit tests                                        |
| MFH07 | file tree and command center original interfaces     | chunked returns and shared matching stay compatible; existing unit tests                                  |

Confirmed boundaries: keep empty query, count, ranking, failure terminal state, and miss-refresh; no new persistent index, file-watching system, or search UI. Theme and language do not change semantics; use the same interface and canonical mention, focusing verification on the query contract and desktop/phone interaction. New E2E cases stay in manual-review/pending; promotion/CI admission follows the existing process and is not auto-promoted this round.
