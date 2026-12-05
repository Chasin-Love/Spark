// UPDATE 2026-12-05 (v67): Chasin authorized deleting this registry in words
// ("1. yes man", WhatsApp reply to the delete question). A hash-verified backup landed in
// the private Drive folder first (deletion archive spark-deleted-179-files-v66.tar.gz +
// per-file sha256 manifest + full-history git bundle). Every file below was deleted that
// day, EXCEPT settings/WindowsChromeImportConsentDialog.tsx: it was re-wired the same day
// as the Chrome-import consent step he asked for, so it is live code again and left the
// registry. The list below is now HISTORICAL: it records what was deleted, and the tests
// guard against silent re-introduction.
// Spark dead-modules registry (2026-12-05, expanded at v64). Third-depth audit built an
// import graph over packages/ui/src from the package entry points (package.json exports)
// plus every test file as roots, and these files came back unreachable: nothing in the app
// imports them, directly or through any chain. Spot-verified by repo-wide exact-name sweeps.
// They were deleted 2026-12-05 under his explicit yes, after a hash-verified Drive backup (see UPDATE above). This test RE-COMPUTES the graph and fails if ANY file is unreachable from the app: new dead code fails the suite (wire it in, or delete it with his explicit yes). Each entry: REPORTED 2026-12-05, DELETED the same day (v67).
//
// Deliberately NOT in this list (computed unreachable but excluded as not-code or parked):
// - *.d.ts: ambient type declarations, consumed by tsc without an import edge.
// - **/module.ts and **/contract.example.ts, plus the four unwired **/contract.ts
//   (composer-toolbar-layout, conversation-user-input-presentation, marketing-touch-contract,
//   shortcuts): architecture-governance artifacts read by scripts/architecture tooling.
// - i18n/locales/{zh-CN,ja-JP,ru-RU,ko-KR}.ts: translation tables parked on his order;
//   localeMessages.ts maps every locale to en-US and keeps the files for the repo and backups.
// - workers/diffs.worker.ts and workspace-file-search/workspaceFileSearchFilter.worker.ts:
//   loaded through `new Worker(new URL(..., import.meta.url))`, not an import edge.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const UI_ROOT = join(__dirname, "..");
const SRC = join(UI_ROOT, "src");

const REGISTRY: string[] = [
  "ConversationShareLinkRow.tsx",
  "DeleteAllArchivedTasksButton.tsx",
  "MessageChangeSummaryPanel.tsx",
  "ModelTrajectoryAssistantDetailCard.tsx",
  "SidebarShortcutHint.tsx",
  "TaskSearchDialog.tsx",
  "TodoPanel.tsx",
  "WindowsCaptionMenuButton.tsx",
  "WorkspaceSidebar/RemoteProjectDetailsPopover.tsx",
  "app-shell/useWorkspaceShellZCodeState.ts",
  "chat-input-toolbar/ChatModeSwitchControl.tsx",
  "components/ai-elements/agent.tsx",
  "components/ai-elements/artifact.tsx",
  "components/ai-elements/audio-player.tsx",
  "components/ai-elements/canvas.tsx",
  "components/ai-elements/chain-of-thought.tsx",
  "components/ai-elements/checkpoint.tsx",
  "components/ai-elements/commit.tsx",
  "components/ai-elements/confirmation.tsx",
  "components/ai-elements/connection.tsx",
  "components/ai-elements/controls.tsx",
  "components/ai-elements/conversation.tsx",
  "components/ai-elements/edge.tsx",
  "components/ai-elements/environment-variables.tsx",
  "components/ai-elements/file-tree.tsx",
  "components/ai-elements/image.tsx",
  "components/ai-elements/inline-citation.tsx",
  "components/ai-elements/jsx-preview.tsx",
  "components/ai-elements/mic-selector.tsx",
  "components/ai-elements/model-selector.tsx",
  "components/ai-elements/node.tsx",
  "components/ai-elements/open-in-chat.tsx",
  "components/ai-elements/package-info.tsx",
  "components/ai-elements/panel.tsx",
  "components/ai-elements/plan.tsx",
  "components/ai-elements/prompt-input-actions.tsx",
  "components/ai-elements/prompt-input-buttons.tsx",
  "components/ai-elements/prompt-input-primitives.tsx",
  "components/ai-elements/prompt-input-textarea.tsx",
  "components/ai-elements/prompt-input.tsx",
  "components/ai-elements/queue.tsx",
  "components/ai-elements/sandbox.tsx",
  "components/ai-elements/schema-display.tsx",
  "components/ai-elements/shimmer.tsx",
  "components/ai-elements/snippet.tsx",
  "components/ai-elements/sources.tsx",
  "components/ai-elements/speech-input.tsx",
  "components/ai-elements/stack-trace.tsx",
  "components/ai-elements/suggestion.tsx",
  "components/ai-elements/task.tsx",
  "components/ai-elements/terminal.tsx",
  "components/ai-elements/test-results.tsx",
  "components/ai-elements/toolbar.tsx",
  "components/ai-elements/transcription.tsx",
  "components/ai-elements/voice-selector.tsx",
  "components/ai-elements/web-preview.tsx",
  "components/manual-claim-plan/manualClaimFailureMessage.ts",
  "components/manual-claim-plan/manualClaimPlanStartUsing.ts",
  "components/mobile-ui/ZCodeAppLogo.tsx",
  "components/mobile-ui/index.ts",
  "components/ui/ZCodeAboutLogo.tsx",
  "components/ui/accordion.tsx",
  "components/ui/carousel.tsx",
  "components/ui/radio-group.tsx",
  "components/ui/smooth-metric-value.tsx",
  "conversation-share-interaction/index.ts",
  "feedback/FeedbackProcessView.tsx",
  "feedback/FeedbackSupplementComposer.tsx",
  "feedback/TicketDetail.tsx",
  "feedback/feedbackFramework.ts",
  "feedback/feedbackProgress.tsx",
  "feedback/feedbackScreenshotDraft.ts",
  "feedback/feedbackTimeline.tsx",
  "feedback/feedbackTimelineSummary.ts",
  "git-action-menu/commitConversationContext.ts",
  "hooks/useBuiltinAgentCli.ts",
  "hooks/useRemoteConnectionProfileEditor.ts",
  "hooks/useZCodeAgentService.ts",
  "hooks/useZCodeConfig.ts",
  "hooks/useZCodeSessionService.ts",
  "hooks/useZCodeTaskService.ts",
  "lib/archivedTaskDeletion.ts",
  "lib/browserTabRestoreScopeRegistry.ts",
  "lib/builtinAgentCli.ts",
  "lib/contextCompactionRuntime.ts",
  "lib/conversationTelemetryLegacyParityE2E.ts",
  "lib/localConversationCommands.ts",
  "lib/mcpStatusProbe.ts",
  "lib/modeConfigUpdateGuard.ts",
  "lib/modelStateUpdateGuard.ts",
  "lib/patchDiffOptions.ts",
  "lib/planModeTool.ts",
  "lib/providerApiKeyPersistence.ts",
  "lib/remoteConnectionEntryBehavior.ts",
  "lib/remoteWorkspaceSessionRuntime.ts",
  "lib/rendererZCodeEndpoint.ts",
  "lib/slashCommands.ts",
  "lib/sparkSessionEventOrder.ts",
  "lib/sparkSessionRestore.ts",
  "lib/taskMainActivity.ts",
  "lib/taskOrderPreference.ts",
  "lib/taskRestoreRuntime.ts",
  "lib/workspacePrepareReason.ts",
  "lib/workspacePrepareRetry.ts",
  "lib/zcodeConfigOptionSelection.ts",
  "lib/zcodeCustomModelValue.ts",
  "lib/zcodeDraftSkillInvalidation.ts",
  "lib/zcodeModePreference.ts",
  "lib/zcodeProviderPreference.ts",
  "lib/zcodeProviders.ts",
  "lib/zcodeSessionEventOrder.ts",
  "lib/zcodeSessionProjection.ts",
  "lib/zcodeSessionRestore.ts",
  "lib/zcodeTaskMetaMerge.ts",
  "lib/zcodeTaskUsageFallback.ts",
  "lib/zcodeTimelineIdentity.ts",
  "lib/zcodeTimelineRuntime.ts",
  "lib/zcodeToolCallDisplayIdentity.ts",
  "project-sidebar/OfflineRemoteProjectRows.tsx",
  "project-sidebar/RemoteProjectMenu.tsx",
  "project-sidebar/WorkspaceDragOverlay.tsx",
  "quickpick/QuickPickCommandDialog.tsx",
  "quickpick/taskFindSearch.ts",
  "root/PostUpdateReleaseNotesDialog.tsx",
  "settings/EnabledStatusFilterSelect.tsx",
  "settings/SettingsBackButton.tsx",
  "settings/commandsSettingsShared.ts",
  "store/zcodeSessionStore.ts",
  "store/zcodeSessionStoreNavigation.ts",
  "store/zcodeSessionStoreSelectors.ts",
  "store/zcodeSessionStoreTaskSlice.ts",
  "store/zcodeSessionStoreTypes.ts",
  "store/zcodeSessionStoreWorkspaceSlice.ts",
  "v4/ConversationBackgroundWorks.tsx",
  "v4/ConversationGoalBanner.tsx",
  "v4/OffPeakNewTaskEntry.tsx",
  "v4/SubagentDrilldown.tsx",
  "v4/assistantPreviewCards.ts",
  "v4/composer/onlineModelFallback.ts",
  "v4/index.ts",
  "v4/officeSuggestedPrompts.ts",
  "v4/useSessionsIndex.ts",
  "workspace-file-search/workspaceFileEntriesCodec.ts"
];

const IMPORT_RE =
  /(?:import|export)\s+(?:[^"'()]*?\s+from\s+)?["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']\s*\)|import\s+["']([^"']+)["']/g;

function collectSourceFiles(): Set<string> {
  const files = new Set<string>();
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
      } else if (/\.(ts|tsx|mts|cts)$/.test(entry)) {
        files.add(full);
      }
    }
  };
  walk(SRC);
  return files;
}

function resolveSpecifier(spec: string, fromFile: string, fileSet: Set<string>): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = join(SRC, spec.slice(2));
  else if (spec.startsWith(".")) base = resolve(dirname(fromFile), spec);
  else return null;
  const stripped = base.replace(/\.(js|jsx|ts|tsx|mts|cts)$/, "");
  for (const candidate of [
    base,
    `${stripped}.ts`,
    `${stripped}.tsx`,
    `${stripped}.mts`,
    `${stripped}.cts`,
    `${stripped}.js`,
    `${stripped}.jsx`,
    join(stripped, "index.ts"),
    join(stripped, "index.tsx"),
  ]) {
    if (fileSet.has(candidate)) return candidate;
  }
  return null;
}

function depsOf(file: string, fileSet: Set<string>): string[] {
  const text = readFileSync(file, "utf8");
  const out = new Set<string>();
  IMPORT_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = IMPORT_RE.exec(text))) {
    const spec = match[1] ?? match[2] ?? match[3];
    if (!spec) continue;
    const resolved = resolveSpecifier(spec, file, fileSet);
    if (resolved) out.add(resolved);
  }
  return [...out];
}

function computeUnreachable(): string[] {
  const fileSet = collectSourceFiles();
  const entries = new Set<string>();
  const pkg = JSON.parse(readFileSync(join(UI_ROOT, "package.json"), "utf8")) as {
    exports?: Record<string, string>;
  };
  for (const value of Object.values(pkg.exports ?? {})) {
    if (/\.(ts|tsx)$/.test(value)) {
      const full = join(UI_ROOT, value);
      if (fileSet.has(full)) entries.add(full);
    }
  }
  // Test files are roots too: a module kept only for its own test is still referenced.
  const testDir = join(UI_ROOT, "test");
  for (const entry of readdirSync(testDir)) {
    if (/\.test\.(ts|tsx)$/.test(entry)) entries.add(join(testDir, entry));
  }
  const reachable = new Set<string>();
  const stack = [...entries];
  while (stack.length > 0) {
    const file = stack.pop()!;
    if (reachable.has(file)) continue;
    reachable.add(file);
    for (const dep of depsOf(file, fileSet)) {
      if (!reachable.has(dep)) stack.push(dep);
    }
  }
  // The graph walks both src and test files; report only src-relative dead files,
  // minus the documented exclusion classes (see the header comment).
  const isExcluded = (rel: string): boolean =>
    rel.endsWith(".d.ts") ||
    rel.endsWith("/module.ts") ||
    rel.endsWith("contract.example.ts") ||
    rel.endsWith("/contract.ts") ||
    rel.startsWith("i18n/locales/") ||
    rel === "workers/diffs.worker.ts" ||
    rel === "workspace-file-search/workspaceFileSearchFilter.worker.ts";
  return [...fileSet]
    .map((file) => relative(SRC, file).replace(/\\/g, "/"))
    .filter((rel) => !reachable.has(join(SRC, rel)) && !isExcluded(rel))
    .sort();
}

describe("ui dead-modules registry (DELETED 2026-12-05 under his explicit yes)", () => {
  it("every registered dead module stays deleted (guard against silent re-introduction)", () => {
    const back = REGISTRY.filter((rel) => existsSync(join(SRC, rel)));
    expect(back).toEqual([]);
  });

  it("the import graph's unreachable set is now empty (no dead code left, none newly introduced)", () => {
    expect(computeUnreachable()).toEqual([]);
  });
});
