# Plugin Creation Entry and Plugin Creator

## Product Contract

2026-09-16: The plugin marketplace and plugin management User views share one "Add" menu with only two items, "Create Plugin" and "Add Plugin Marketplace"; no skill recording offered. The Workspace config view shows no marketplace write entry, and the empty-state "Browse Plugins" keeps its original behavior.

Creating a plugin only opens a new task draft, prefilled with the official `plugin-creator@zcode-plugins-official`-provided `plugin-creator` Skill canonical reference and one trailing space. No auto-send, no model switch, no plugin install or enable. Uses the standard Root new-task orchestration and its draft persistence.

```text
Click create -> resolve Root new-task goal -> this workspace's skillsService.list
                                      |
                        verify goal/attachment unchanged
                                      |
                  exact-match official skill + enabled + valid path
                                      |
                  Root verifies expectedWorkspaceKey -> startDraft
                                      |
                  initialPrompt + initialPromptMention -> Composer
```

Repeated creation is disabled while a request is in flight; when workspace identity, remote attachment, service instance change or the entry unmounts, stale results are not committed. Missing/disabled skill, disconnect and load failure all give clear prompts and keep the current task. Identity is `workspaceIdentity?.trim() || workspacePath`, paths always come from the target host; phones only use the visible workspace, desktop follows the focused pane. Does not modify continuous/replayable, runtime or the accepted queue.

Adding a plugin marketplace reuses the existing store dialog and store mutation. The management page opens the marketplace and dialog via the optional navigation `intent: "add-marketplace"`; success switches to the personal segment, failure keeps input and error.

### Non-Official Marketplace Risk Confirmation

Manually added marketplaces are personal sources. The dialog clearly warns: non-official marketplaces may contain malicious plugins that harm your device; you must verify the source and take precautions before adding. The English risk consequence uses "harm your device". Both the prompt and the confirmation provide Chinese and English copy, reusing theme semantic colors and Checkbox.

Each time the dialog opens, the confirmation box is unchecked by default. Adding is allowed only when the source is non-empty and the user has checked "I understand the risks, have verified the source, and have taken precautions". Button click and input Enter share this restriction; IME candidate confirmation still does not submit. Repeat adds are blocked while submitting; failure keeps the source and this confirmation; closing or success clears the confirmation, not persisted.

```text
Open dialog → unconfirmed → checked and source non-empty → submit allowed
                                      ↓
                              submitting → failure: keep input and confirmation
                                      → success: close and clear confirmation
Any close → clear confirmation → re-confirm on next open
```

The confirmation state belongs only to the add dialog. Desktop manual input, directory picker, drag-drop and Web manual input all share the submit entry; it does not change official marketplace initialization, plugin install, service protocol or marketplace storage.

## Plugin Search

The marketplace page and management page share matching rules: current-language name/summary, original name, full ID and marketplace name still support text search; the original name and all display names in the listing support toneless full pinyin and first-letter substrings, ignoring case and spaces in pinyin. An English UI can also find the Chinese-named 「飞书」 (Feishu) via `feishu`, `fei shu`, `fs`. Keep full-ID association of same-name entries across marketplaces; no alias table, typo tolerance or ordering changes; the chat input's skill search unchanged.

## Skill Content and Distribution

A standalone built-in content plugin `plugin-creator`, version 0.1.1, enabled by default, Chinese name 「插件创建器」 (Plugin Creator). Distributed with Desktop, CLI/SEA, server/remote Agent assets; all scripts/references must exist.

The Skill is organized as scaffold -> optional components -> validate -> install/update; the body routes to scripts and references. The scaffold uses the Node standard library with async IO, defaults to `<cwd>/plugins/<slug>`, normalizes names to lowercase hyphenated, and keeps directory name consistent with the manifest. Existing files refuse overwrite by default; explicit force updates selected files; marketplace-unrelated fields and entry order are preserved. Components only declare actually generated paths.

Generates Spark `.zcode-plugin/plugin.json`; the marketplace listing carries display name and i18n. 2026-09-17 convergence: by default deliver source code, a test marketplace manifest and manual add/install/update/try guidance, with the user completing marketplace and install operations in the UI. Ordinary desktop users do not need to install CLI or Node; those with an existing dev runtime may use the helper scripts, without one they use file tools to prepare source and JSON. Check structure, asset paths and placeholders; only when a usable dev CLI already exists, additionally run `zcode plugins validate`, and when it was not run, do not claim protocol validation passed.

## Local Dev Marketplace Loop

The current stage's delivery is: source implementation → runnable checks and capability smoke → dev manifest → user manually adds the marketplace, installs/updates and tries in a new task. Sending only the skill reference still requires clarifying purpose first; when the user explicitly wants only source, no marketplace is generated. The Skill does not auto-register, install, update or enable plugins, does not require the user to run CLI commands, and introduces no new internal tools or runtime entries.

- Source stays by default in the current workspace's `plugins/<slug>/`. The dev manifest defaults to the sibling `plugins/marketplace.json`; explicit directory/marketplace choices win.
- With Node available, the existing helper is optional; the marketplace name is `dev-<parent workspace name>-<first 8 chars of the normalized marketplace root SHA256>`. Without Node, generate the manifest with file tools per the reference spec, choosing an explicit `dev-`-prefixed name saved in the manifest, reused by later updates. Prefer reusing an existing manifest; if switching to the helper later, pass that marketplace file explicitly. On a same-name different-source case, report the conflict without implicitly taking over or removing a marketplace.
- The manifest only updates the corresponding listing, not regenerating plugin source; sync the manifest name, version and summary, provide an accurate display name and Chinese metadata, keep unrelated entries, fields and order. The existing helper's atomic write, lock and path protection stay unchanged.
- Manual add path: `插件市场 → 添加 → 添加插件市场` (Plugin Marketplace, Add, Add Plugin Marketplace), paste the absolute path of the marketplace root (the default workspace's `plugins/`, not a single plugin subdirectory), read the risk warning and check the confirmation, then click add; after success find the actual marketplace name and plugin under the `「个人」 (Personal)` segment, then click install.
- Marketplace operations are executed by the existing UI and plugin service; the registry and install records remain Host user-level inventory. Phone/remote scenarios use paths on the target Host, not unrelated directories on the phone or current local machine. Does not edit known/installed/cache internal files.
- To modify an existing plugin, first bump the semantic version and sync the listing, then guide the user from the marketplace page gear into `「市场源」 (Marketplace Sources)`, click the corresponding marketplace's `「刷新该市场」 (Refresh This Marketplace)`, then open the plugin details and click `「更新」 (Update)`, and try it in a new task. Keep existing explicit disable choices; the installed copy is not the source, no hot-reload claimed.
- The completion reply lists the absolute paths of source, marketplace root and manifest, the actual marketplace name/full pluginId/source version, manual operation steps and expected results. Before operations, explicitly write "marketplace pending manual add, plugin pending install, try pending verification"; if already installed but not verified this round, write status unverified.
- The new-task try prompt only uses discoverable plugin/skill selection methods; when not installed, do not fabricate install paths or installed skill references. On add failure keep the source and ask for the UI error to continue diagnosis; cancellation or no user feedback does not count as complete.

```text
Source directory (user-maintained)
  → manifest / capability validation
  → dev marketplace.json (file tools or available helper)
  → deliver exact paths and operation guidance
  → user adds/refreshes the marketplace in the UI → installs/updates the plugin
  → verify in personal marketplace/management page → user tries it in a new task
```

Acceptance of the current instructions: without a global CLI/Node it can deliver source, manifest and UI steps; first-time add and existing-plugin update paths are clear; cancel/failure/not-yet-tried keep truthful states. The existing isolated CLI integration tests only prove the helper scripts and install mechanism, not that ordinary users completed the manual flow. This round adds no UI/backend protocol.

## Acceptance and Impact

| Case                   | State/action                                   | Assertion                                                                                                  |
| ---------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| PLM-LC-018             | Chinese/English management list and search     | Full ID associates listing, name/summary/feedback consistent, original name and Chinese searchable, untranslated keeps original text |
| PLM-LC-019             | Two add menus/create                           | Two menu items; real skill chip and trailing space; not sent; remount restores the same draft |
| PLM-LC-020             | Add source success/failure/cancel              | One navigation consumed; unchecked means button and Enter both do not submit; re-confirm after close; success personal segment; failure keeps input and confirmation; cancel writes nothing |
| creator-boundary       | Repeated clicks, identity/attachment switch, disabled/missing | Only the current goal commits once, errors have no prefill/enable side effects |
| creator-assets         | Node/SEA/Desktop/remote                        | manifest, skill, scripts, references complete and discoverable                                             |
| creator-scaffold       | Minimal, skill, MCP, hook, marketplace, update | Spark validation passes; illegal input, escapes, duplicate/overwrite, TODO rejected                        |
| creator-dev-market     | Create/update dev listing, same-name workspace and write races | Stable ID, unrelated data and source kept; source conflicts, duplicates, escapes, lock-occupation rejected; exclusive temp file failure does not delete existing files |
| creator-dev-workflow   | Actual CLI create, register, install, version update | available/installed ID and version consistent; install directory separated from source; content updates take effect and explicit disables kept |
| creator-manual-handoff | No CLI/Node, first add, existing plugin update, cancel/failure | Real directories and UI steps given; no auto register/install; no fabricated install references; incomplete states explicit |

UI/draft owners: management and store components own display/entry, Root owns the new task, the Composer draft store owns prefill facts; Skill/Plugin content follows target host discovery. The shared menu, prefill builder and both searches are must-inspect, runtime is invariant-only. Codegraph was used for old-workspace locating; the implementation workspace has no index, read current source per the located files. The architecture gate's ui/zcode-cli is currently unmanaged, so gate passing cannot substitute semantic checks.

The corresponding E2E stays in plugins/manual-review/pending, to be graduated separately after manual review; desktop wide Chinese light and narrow English dark cover display, remote-control identity covered by targeted unit tests; when real phone/SSH was not run it must be listed as pending verification.

## Local Verification (2026-09-16)

The following are verification records of the earlier helper/CLI and UI implementation; the current manual delivery rules are above; these records do not mean the user has executed add, install or try.

- UI targeted unit tests 66, bootstrap 54, distribution assets 92, Node scaffold/SEA 6 passed; all five scaffolds (minimal, Skills, MCP, hooks, combined) passed validation by the actually built Spark CLI.
- Electron E2E `plugin-localization-creator.test.ts` passed: both menus, real reference and trailing space/focus, not sent, draft restore after return, Chinese and pinyin search, add source success/failure keeping input/cancel; covers 1440px Chinese light and 480px English dark. 480px is Electron's minimum window width, entering the shared UI phone breakpoint; it does not substitute real phone remote-control verification.
- The current baseline's WDIO-injected custom agent command does not support storage startup. This round used a temporary WDIO config clearing `SPARK_AGENT_SERVER_COMMAND` and `SPARK_AGENT_SERVER_ARGS_JSON` (including worker runnerEnv), reusing the original hooks and built bundle, restoring built-in Agent startup; no production runtime or repo E2E config modified.
- Root typecheck, CLI typecheck, root lint (first verification: 47 pre-existing warnings, 0 errors), architecture check passed. The first full CLI lint did not pass: the 103 reported files were content-identical to the initial staging baseline `94cc393296`; this change's CLI scripts and definitions lint standalone at 0 warnings, 0 errors.
- The feature graph keeps 4 pre-existing dangling edges, no new dangling edges, all new code seeds exist; this worktree has no Codegraph index. No formal installer built, no real SSH/phone connected; distribution asset manifests and packaging fixtures verified, remote identity/attachment switching covered by targeted unit tests.
- The extended gate added the remote deployment fixture's creator manifest, old create-button assertions and E2E isolation paths; the corresponding regression passed. After merging staging `c32957bdad`, 92 UI/navigation targeted tests, root typecheck, lint (51 warnings, 0 errors) and architecture checks passed; the Electron E2E run record is `desktop-e2e-20260916-110001-302`. When starting the MR helper locally via uv, ensure its child process PATH prefers Node 24.14.0, avoiding Homebrew Node 26 overriding the repo runtime.
- Dev loop increment: 8 Node helper unit tests, 24 bootstrap distribution/install state tests, 2 SEA asset tests passed; the actually built CLI completed register, install 0.1.0, disable, refresh and update 0.1.1 in isolated storage, checking source/install copy separation and install content changes. Root and CLI typecheck, root lint, architecture checks passed; full CLI lint still has pre-existing failures, changed files lint standalone at 1 pre-existing warning, 0 errors.
- Skill boundary static re-review: bare references clarify purpose first; source-only/register-only follows the user's choice; normal development completes local register and install; updates do not re-scaffold, do not change cache, do not restore explicit disables; conflicts stop and keep source. No model-driven new-task acceptance was run; CLI integration tests do not equal the model successfully using the new capability.
- On MR update, merged staging `2772217134`; the SEA manifest keeps both Guide 0.2.0 and Creator 0.1.1, with content plugin fixtures completed. After the merge, 51 Node/SEA packaging, 24 bootstrap, 65 UI targeted tests passed; the rebuilt CLI dev loop, root and CLI typecheck, root lint (52 warnings, 0 errors), architecture checks passed.

## Manual Delivery Instruction Verification (2026-09-17)

- This round only modified 5 Markdown files; no new tools, runtime, UI or protocol. Checked the add dialog's directory input, personal segment, marketplace source refresh and plugin details update entry.
- Skill metadata, 4 local doc links, 5 JSON examples checked; the user install reference doc contains no CLI commands. First creation, missing CLI/Node, existing plugin update, cancel/failure, install references and pending-verification states each statically re-reviewed.
- 2 existing creator distribution tests, root typecheck and root lint (52 warnings, 0 errors) passed; no APP E2E added or rerun, no claim that the model completed the user manual flow per the new instructions.

## Plugin Creator Icon

The official `plugin-creator@zcode-plugins-official` uses the local `packages/ui/src/assets/plugin-icons/plugin-creator.png` on store cards, installed strips, details and management lists: a blue gradient rounded building block with a white plus sign, transparent background, continuing the existing document plugin icon style. Old images in existing caches are overridden by this official identity's local icon; same-named plugins from other marketplaces keep their own listing icons.
