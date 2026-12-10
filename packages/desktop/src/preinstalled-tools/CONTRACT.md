# Local preinstalled-tools process

- Main only reads and assembles the catalog, manages the utilityProcess lifecycle and message forwarding, and keeps no tool state.
- Host computes the fixed \`bin/\` from the release identity and injects AVAILABLE; it does not receive the catalog and does not wait for preparation.
- \`process.ts\` validates initialization and commands; \`coordinator.ts\` owns the global auto-preinstall setting, the owner table, and the single serial preparation queue.
- \`installation.ts\` has one owner per tool, owning that tool's record, state, and prepare/delete ownership. Directories live at \`tools/<toolId>/\`.

```text
Command {type, toolId} -> coordinator -> owner[toolId] accept/join existing operation
                                 └-> serial queue -> install transaction -> atomic publish of install record -> derived entries
Full owner projection -> coordinator {autoInstallEnabled, tools[]} -> Main -> preload -> UI
```

- Initialization has each owner revoke its tool entry, clean old versions and rebuild valid record entries on success; on failure the directory is kept and marked entryOutOfSync. The coordinator only cleans ownerless files, and reclaims directories removed from the catalog only after completion; without a valid record no entry is kept. When the manifest is unavailable (\`tools\` is null) the coordinator has no owners and does not clean ownerless files or reclaim directories.
- catalog order decides both status/cards and auto-preparation order. The five built-in tools have 15 resources, chosen per the platform declared by each resource; platforms without a provided resource have no target. The default download base is \`https://cdn-forge.z.ai/forge/preinstalled-tools\`, and the override variable still supports ordered candidates.
- The queue runs one install transaction at a time and only runs the next after cleanup finishes. Queued items show \`queued\`; duplicate requests join the same flight.
- Canceling a queued item removes only that item; canceling an active item aborts only that item. Turning off auto-preinstall does not cancel the queue.
- Delete first accepts ownership of the tool and waits for that tool's accepted preparations to finish; revoke entry, check occupancy, delete the record, delete all versions. On occupancy or uncertainty the entry is restored.
- Settings reuse the settings-service write queue and push only after success; no optimistic-accept state is kept. Command receipts must not overwrite the UI snapshot.
- Each preparation builds a fresh network policy snapshot and connection pool, candidates share that snapshot, and the next retry re-reads proxy/noProxy/CA. Each candidate downloads from zero, checksum > interrupted > network; ENOSPC always takes priority.
- Streaming tar.gz extraction rejects out-of-bounds paths/links and unsupported entries, preserving execute permission and legal links. Only files required by the catalog are checked; archive identity files move to the packaging check.
- The install transaction first moves into the final version directory, then generates private check entries per entries, merging stdout/stderr to validate all runtimeChecks. Check temp directories are not exposed in the public bin. POSIX checks run in a separate process group, ending the whole group on timeout or cancel; Windows ends only the shim. The check directory is cleaned only after stdio closes.
- Optional rewrite runs after required-file checks and before moving into the final directory: \`staging -> text/binary prefix rewrite -> re-sign only rewritten Mach-O -> final-directory run check -> atomic publish\`. The original binary is zero-padded at the end of NUL strings, preserving path suffixes and total byte count; over-long paths are judged by UTF-8 bytes and reported unsupported. Each file's IO and re-signing obey the cancel signal of the same flight.
- The atomic rename of the install record is the only publish point. There is no await between the final cancel check and publish admission; an admitted publish settles first. A cleanup failure after publish does not revoke a valid record.
- Progress from an old flight does not overwrite the new operation; the retryable state is pushed only after cleanup and ownership release.
- Directory/settings failures at initialization stay in the worker as retryable failures and do not form a restart loop. Only an unexpected exit after the worker reports initialized triggers a re-pull, which clears staging and checks records but does not auto-download; an exit before initialized is a startup failure with no re-pull, and queries and commands end in error.

- 04: each owner derives installed from valid install records; a target change only queues preparation of new resources, and entries keep pointing at the old version until atomic publish. Only a real App launch reclaims non-record versions and tools removed from the catalog by occupancy check; a worker restart only rebuilds entries and clears staging.

- The per-tool enable switch is serially saved by the coordinator as a disabled ID list; owner publish, delete, and switching share the entry write queue, and downloads do not take that queue. A settings save failure does not change entries or push switch values.

- The saved disabled ID set is the only truth for the switch; owner snapshots read it directly and do not cache a second agentEnabled. Initialize, publish, switch, and retry share the per-tool align function, which sets/clears entryOutOfSync independently; failures do not roll back records or settings. sync-entries does not download or change settings, and a delete entry-revocation failure aborts immediately.
- binary-dir-prefix is chosen explicitly per file by the recipe; the installer calls the shared pure-byte algorithm, filling the directory prefix slot with / and keeping suffix offsets. It shares the original binary's over-long logging, unsupported errors, and post-rewrite Mach-O re-sign transaction, and does not branch on tool identity.
