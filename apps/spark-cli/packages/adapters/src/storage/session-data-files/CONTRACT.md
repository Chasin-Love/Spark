# cli-session-data-files

An adapter under the CLI storage root that locates, measures and deletes data files by session and directory, used by `v4/storage/sessionData/*`. For the spec see "Permanently delete data" in `docs/superpowers/specs/2026-10-24-project-management.md`.

Invariants:

- Session file locations: `cli/{artifacts,exec,agents,sessions}/<sid>` and `cli/{debug,rollout}/model-io-<sid>.jsonl`. A session ID accepts only `[A-Za-z0-9_-]`, and anything else is rejected (`session-data.invalid-session-id`), so an ID cannot be used to escape the storage root.
- The memory directory is located by the `memoryRoot` injected by the caller (the same function as the CLI memory resolution), and its parent directory is deleted; the parent directory must be a direct child of `memories/projects`, otherwise it is rejected (`session-data.memory-outside-storage`).
- Measurement uses lstat, counts only regular files, and does not follow symlinks; a path that does not exist counts as 0. remove measures first and then deletes, and returns the size before deletion, so repeated deletion is idempotent.
