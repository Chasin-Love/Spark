// The implementation has moved up to @spark/shared/workspaceFileEntriesCodec (services/Host side also has to use it,
// and by layering it can no longer stay in the ui package). This file is kept as a forwarding export: the historical import paths of workspaceFileSearchFilterBackend
// and the worker continue to work, and it also avoids git diff presenting "deleted code files"
// that trigger the full fallback of pre-push affected.
export * from "@spark/shared/workspaceFileEntriesCodec";
