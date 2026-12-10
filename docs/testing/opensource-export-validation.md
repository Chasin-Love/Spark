# Open-source export integrity

## Scope

On a pinned commit of the designated sync source, fix the export tooling, placeholder types, docs, and test metadata on a standalone preparation branch.
Published release branches and tags stay frozen, with generic fixes going to staging separately; version-specific exclusions are re-verified with the baseline.
App runtime logic, protocol values, request timing, UI behavior, and test assertions stay unchanged.

## Contract

1. The Computer Use placeholder package provides public build and typecheck entries, with log callback types matching the real producer;
   the build only verifies the declarations shipped with the package and produces no native capability; the root CUA test project entry is kept and the placeholder behavior is verified.
2. Orphan-test identification matches by full filename or path; shared tests must not be deleted over an identical filename substring.
3. The public case catalog, coverage matrix, account-fixture tests, and the design-plugin form-validation guide keep being exported; generic human-verification accessibility suggestions are not official-version-specific implementation. Official-version-specific content goes into the existing topic files.
4. Docs and comments use this project's own behavior descriptions, with personal paths, accounts, and product comparisons removed; protocol, provider, and compatibility import names are kept.
5. The competitor gate recognizes full names, allowing explicit pagination terms and protocol keys; a name fragment coincidentally spliced inside an ordinary identifier is not a product name, while a descriptive product mention on the same line is still blocked.
6. The E2E manifest's providerFixtures point at existing upstream fixtures; candidate specs are not moved and their promotion status is unchanged.
7. License-identifier fixes bind to exact package versions and the publisher's original text; material gaps must not be hidden with broad whitelists or updated hashes.
8. The open-source README's latest version matches the source version.
9. The HTTP cancellation regression uses runtime-generated temporary TLS certificates and keys, keeps the real HTTPS proxy and custom CA verification, and stores no usable private keys in source.
10. Internal-doc resource tokens and online monitoring resource IDs are cleaned in the source docs, keeping feature names, design versions, and deployment placeholder values. The gate blocks bare tokens and monitoring dashboard IDs even in doc context, not only full links; public form links, placeholder values, and ordinary component names stay.
11. After internal-link redaction, Markdown link text must not keep resource tokens either. Design-file/node identifiers, real online request IDs, acceptance-bot names, and session IDs are replaced with semantic descriptions, keeping design status, repro conditions, and verification results; public OAuth client IDs and third-party copyright notices stay.

### Sync boundary

- The trajectory recording tool only consumes its own recorded JSONL, fixtures, and model-io inputs, and never accepts or copies comparison requests from external products; generic recording, inference, and protocol-format conversion are kept.
- The dev-mode Agent source entry tries `SPARK_AGENT_WORKDIR` first, then searches sibling `forge-cli` / `glm` directories; other directory names are only reachable through existing explicit config, with no historical R&D directory candidates kept. Release-resource resolution order is unchanged.
- BG24 names background Agents by long-run and short-run duties; the tool IDs, prompts, and matchers in specs, case manifests, and upstream fixtures are updated in sync, with original assertions and timing unchanged.
- The README keeps both the exported historical version records and this source-version record.
- After export, close out the engineering test manifest and the exact paths of architecture exceptions by actual file existence; keep replacement implementations and globs that still exist instead of deleting entries by sensitive words. Exceptions whose paths are all gone are deleted as whole items.
- The public service only validates the response envelope and calls the shared request-validation contract; exclusive config-field validity checks are replaced with the whole `request-security-edition/` directory, keeping the original validation result closed-source and returning an empty config in open source.
- The CUA placeholder package's execution result keeps the MCP `CallToolResult` type, and the public broker and helperConstants entries provide the same Helper param constants; these contracts only let public callers compile and do not enable real Computer Use.
- Production E2E environment filtering only reads the public remote-target path manifest. The internal queue remains the declaration source: `node harness/remote/sync-target-specs.mjs` generates the manifest and engineering checks prevent drift. The standalone `check:e2e-remote-targets` pre-push gate compares the queue with the JSON directly, without relying on the Vitest module graph for test selection; an open-source tree without the private harness directory skips that private consistency check, and with a queue present a missing or drifted manifest fails; open-source config loading does not depend on the internal harness.
- Acceptance covers the trajectory entry rejecting removed params, dev-entry resolution in a temp directory, BG24 fixture validation, desktop replay, and the full engineering/CUA/CLI checks on the final open-source tree.

### Legacy admission for standalone Git history

Post-export lint and architecture checks must not depend on unpublished Git objects. The exporter first verifies the existing admission commit belongs to the designated source ref,
then generates a pinned manifest of Git blobs and file modes for source code still identical to the admitted version after export, while keeping the public upstream-added paths.
The open-source policy uses this manifest and closed source keeps using the original commit admission; the two sources cannot be enabled at the same time.

The manifest only describes the files published this time, does not expose excluded paths, and does not automatically admit rewritten files.
New paths are filtered by the rule effective dates of the designated source ref; the export commit's date must not pull legacy paths that were never retroactive back into the admission scope.
Old paths entering public history for the first time are stored separately with pinned content and modes, only restoring the date attribution the source history already had; they do not join the lint line-count admission.
The checker compares both the staging area and the worktree; post-commit edits, post-staging restores, renames, mode changes, and untracked files cannot inherit the exemption.
Legacy admission only carries over the original max-lines and unmanaged-new-file rules and exempts no other lint or module-structure errors.

```text
designated source ref + merged admission commit → exporter → pinned content and mode manifest of public files
                                           ↓
staging area + worktree in the standalone open-source history → compared as-is → original lint / architecture rules
```

The regression must run in a brand-new Git repository, proving checks work without closed-source commit objects, and must cover exiting admission after a modification.
The placeholder package's `vitest.config.ts` assembles only the unit-test project. Another precisely registered path, `packages/spark-cua/broker-in-process.js`, corresponds to the public placeholder entry generated at export, which reports the feature as unavailable when called. The real producer implementation and other new root files are still checked under the original module rules.

## Acceptance

- First reproduce the placeholder-package build/type, orphan-test mis-deletion, and term false positives, then verify the fixes.
- Re-export with zero hard-gate hits; public docs and tests exist, and the patch stack is empty.
- In the standalone open-source tree, do a frozen install and run the build entry, root and CLI typechecks, lint, the kept engineering/CUA-placeholder/CLI tests, and the coverage-manifest audit.
- Closed-source runs architecture checks, affected tests, typecheck, and lint. Fixture checks cover every modified manifest.
- The base license check and the strict material check report separately; existing material gaps do not count as fixed.

