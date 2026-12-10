# Config directory table

The project service owns roots; the Catalog only reads projects and still-kept remote entries, deduping by workspace identity/path, never deriving directory membership from tabs or old settings sets. It reads no tasks, creates no projects/Agents/connections, and a root with no open tab is configurable.

Host membership and entry IDs are validated before and after requests, dropping late remote results after delete/re-add. The UI only holds read results and loading state; state:projects notifications trigger rereads. A read failure does not reuse another Host's config target.

\`useConfigWorkspaceTargets\` returns \`{ targets, loaded }\`; loaded belongs only to the current services. Before the directory returns, empty targets must not be treated as project-deleted and the navigation intent dropped; fallback is decided by the current result only after success or failure completes.

Desktop remote config reuses the existing Source settings attachment; it is requested only when a remote is selected and no logical attachment exists. Phones keep using the trusted shared-host workspace attachment and must not use this to request Source settings or start a standalone Host. Config hooks are separate from conversation hooks; the latter cannot get the config-only service set.

The module depends on existing UI tab types, workspace hooks, the config attachment store, and the logger; these are adaptation entries, adding no directory fact source.
