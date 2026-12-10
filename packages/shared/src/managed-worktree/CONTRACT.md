# managed-worktree-shared

Shared rules for managed worktrees, used by both Host (services) and CLI; spec: \`docs/git/worktree.md\` §5.3 and \`docs/specs/workspace-hook-trust.md\` D23.

- \`layout\`: pure path computation of the managed root \`<dataBaseDir>/.spark/worktrees/<bucket>/<name>\`, no IO.
- \`resolveWorkspaceHookTrustIdentity\`: the only implementation of Hook Trust identity. A remote identity keeps the host namespace, with the path taken from \`workspacePath\` (reusing shared's \`remoteWorkspaceTrustIdentity\`), and does not enter local or worktree branches; a local managed worktree is mapped to the corresponding source-repo path after validation via the \`.git\` file, gitdir back-link, commondir, source repo \`.git\`, and realpath; any failed step returns its own path (no inheritance).
- File reads go only through the caller-injected \`WorkspaceHookTrustIdentityFs\` port; this module does not touch the filesystem directly.
