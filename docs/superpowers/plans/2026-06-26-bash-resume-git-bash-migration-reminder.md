# Bash Resume Git Bash Migration Reminder Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the issue where a Windows legacy session actually runs the Bash tool with Git Bash after resume, but the model still uses historical CMD syntax and writes out a `nul` file.

**Architecture:** Keep the existing session-start shell snapshot contract unchanged: shell setting changes still only take effect for new sessions. Only when a cold resume finds the old session has no usable shell snapshot and execution is ultimately taken over by the current auto Git Bash, insert a one-time syntax-migration reminder through the existing `shell_environment_change` provider-visible attachment. The implementation is concentrated in the runtime shell owner; the executor, protocol schema, and settings UI are unchanged.

**Tech Stack:** TypeScript, Vitest, `@spark/core` runtime, existing `MessageHistory.addAttachment()`, existing `shell_environment_change` system reminder source.

## Global Constraints

- No new shell hot-update semantics; switching shell settings within the same session still does not affect the current session.
- No new protocol fields, no new setting fields, no change to the Bash executor's shell resolve order.
- No new system reminder source; reuse the existing `shell_environment_change`, avoiding extra migration surface in provider projection / hydrate / MCS classification.
- The reminder only targets takeover by a `source: "auto-detected"` and `dialect: "git-bash"` selection after a legacy/no-usable-snapshot resume.
- The reminder copy only states that future Bash commands will currently run with Git Bash; it does not teach command syntax for individual badcases.
- The reminder must be idempotent; when a `shell_environment_change` attachment already exists in the same session's history, it is not inserted again.
- Keep the existing display drift reminder capability, but change the copy from "changed by the user" to a resume-scenario-neutral description.
- Comments stay in Chinese, explaining the root cause of the production issue and why the reminder is only inserted in resume/migration scenarios.

---

## File Structure

- Modify: `apps/spark-cli/packages/core/src/runtime/methods/shell-environment.ts`
  - Responsible for the pure decision and copy construction of the shell resume notice.
  - Add `ShellEnvironmentResumeNoticeKind`, converging "display drift" and "Windows auto Git Bash migration" into one decision function.

- Modify: `apps/spark-cli/packages/core/src/runtime/methods/session-shell-environment.ts`
  - Keeps the runtime shell owner responsibility.
  - Refactor `announceSessionShellEnvironmentDriftAfterResume()` into `announceSessionShellEnvironmentNoticeAfterResume()`.
  - Call the decision and copy functions of `shell-environment.ts`, and check for an existing `shell_environment_change` attachment before inserting.

- Modify: `apps/spark-cli/packages/core/tests/runtime-persistence.test.ts`
  - Cover the legacy Windows auto Git Bash migration reminder.
  - Cover reminder idempotency.
  - Update the existing drift/stale shell snapshot test copy.

- Modify: `apps/spark-cli/packages/core/tests/runtime-trace.test.ts`
  - Update the old-copy negative assertions, ensuring a new session initializing Git Bash does not wrongly insert a migration/drift reminder.

- Modify: `docs/runtime-tools/bash-effective-shell-snapshot.md`
  - Update the resume semantics note: legacy/no usable snapshot + auto Git Bash inserts a one-time syntax-migration reminder.
  - Make clear this is not a shell hot update.

---

### Task 1: Lock in the legacy Windows auto Git Bash migration reminder with tests

**Files:**
- Modify: `apps/spark-cli/packages/core/tests/runtime-persistence.test.ts`

**Interfaces:**
- Consumes:
  - `AgentRuntime.resumeFromStore(): Promise<ResumeSessionResult>`
  - `AgentRuntime.executeTurn(input: string): Promise<unknown>`
  - `providerMessagesToText(messages: readonly ModelInputMessage[]): string`
  - existing test helpers `createRecordingSessionStore()`, `createTestSessionEventStore()`
- Produces:
  - One failing test proving that after a legacy session resumes, auto Git Bash produces a provider-visible shell reminder.
  - One failing test proving repeated resumes do not insert the same kind of reminder twice.

- [ ] **Step 1: Add a failing test near the Bash shell persistence cases in `runtime-persistence.test.ts`**

Add this test after `announces legacy cold-resume Bash shell drift when no shell snapshot exists`:

```ts
  it("announces Windows Git Bash syntax migration for legacy cold-resume sessions", async () => {
    const sessionId = createSessionId("runtime-persistence-windows-git-bash-migration");
    const store = createRecordingSessionStore();
    const workingDirectory = "/tmp/zcode-runtime-windows-git-bash-migration";
    const firstRuntime = new AgentRuntime(
      sessionId,
      {
        currentDate: "2026-06-26",
        envInfo: {
          cwd: workingDirectory,
          platform: "win32",
          shell: "CMD",
          osVersion: "Windows 11",
          nodeVersion: "v24.14.0",
        },
        workingDirectory,
      },
      {
        eventStore: createTestSessionEventStore(),
        modelAdapter: {
          async generateText() {
            return {
              text: "first answer",
              finishReason: "stop",
              usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
            };
          },
        } as never,
        sessionStore: store,
      },
    );
    await firstRuntime.executeTurn("persisted prompt");

    let resumedMessages: ModelInputMessage[] = [];
    const resumedRuntime = new AgentRuntime(
      sessionId,
      {
        bashShellSelection: {
          dialect: "git-bash",
          display: { name: "Git Bash" },
          id: "auto:git-bash",
          label: "Git Bash",
          path: "C:\\Program Files\\Git\\bin\\bash.exe",
          source: "auto-detected",
        },
        currentDate: "2026-06-26",
        workingDirectory,
      },
      {
        eventStore: createTestSessionEventStore(),
        modelAdapter: {
          async generateText(request) {
            resumedMessages = request.messages;
            return {
              text: "resumed answer",
              finishReason: "stop",
              usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
            };
          },
        } as never,
        sessionStore: store,
      },
    );

    await resumedRuntime.resumeFromStore();
    await resumedRuntime.executeTurn("resumed prompt");

    const providerText = providerMessagesToText(resumedMessages);
    expect(providerText).toContain("- Shell: CMD");
    expect(providerText).toContain(
      "The Bash tool shell is Git Bash.",
    );
  });
```

- [ ] **Step 2: Run the new test and verify it fails**

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/runtime-persistence.test.ts -t "Windows Git Bash syntax migration"
```

Expected: FAIL because provider text does not contain the new Git Bash migration reminder.

- [ ] **Step 3: Add the idempotence failing test**

Add this test after the migration test:

```ts
  it("does not duplicate the Windows Git Bash migration reminder after repeated resume", async () => {
    const sessionId = createSessionId("runtime-persistence-windows-git-bash-migration-once");
    const store = createRecordingSessionStore();
    const workingDirectory = "/tmp/zcode-runtime-windows-git-bash-migration-once";
    const firstRuntime = new AgentRuntime(
      sessionId,
      {
        currentDate: "2026-06-26",
        envInfo: {
          cwd: workingDirectory,
          platform: "win32",
          shell: "CMD",
          osVersion: "Windows 11",
          nodeVersion: "v24.14.0",
        },
        workingDirectory,
      },
      {
        eventStore: createTestSessionEventStore(),
        modelAdapter: {
          async generateText() {
            return {
              text: "first answer",
              finishReason: "stop",
              usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
            };
          },
        } as never,
        sessionStore: store,
      },
    );
    await firstRuntime.executeTurn("persisted prompt");

    const createResumedRuntime = (capture: (messages: ModelInputMessage[]) => void) =>
      new AgentRuntime(
        sessionId,
        {
          bashShellSelection: {
            dialect: "git-bash",
            display: { name: "Git Bash" },
            id: "auto:git-bash",
            label: "Git Bash",
            path: "C:\\Program Files\\Git\\bin\\bash.exe",
            source: "auto-detected",
          },
          currentDate: "2026-06-26",
          workingDirectory,
        },
        {
          eventStore: createTestSessionEventStore(),
          modelAdapter: {
            async generateText(request) {
              capture(request.messages);
              return {
                text: "resumed answer",
                finishReason: "stop",
                usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
              };
            },
          } as never,
          sessionStore: store,
        },
      );

    let firstResumeMessages: ModelInputMessage[] = [];
    const firstResume = createResumedRuntime((messages) => {
      firstResumeMessages = messages;
    });
    await firstResume.resumeFromStore();
    await firstResume.executeTurn("first resumed prompt");

    let secondResumeMessages: ModelInputMessage[] = [];
    const secondResume = createResumedRuntime((messages) => {
      secondResumeMessages = messages;
    });
    await secondResume.resumeFromStore();
    await secondResume.executeTurn("second resumed prompt");

    const firstProviderText = providerMessagesToText(firstResumeMessages);
    const secondProviderText = providerMessagesToText(secondResumeMessages);
    const reminder =
      "The Bash tool shell is Git Bash.";
    expect(firstProviderText.match(new RegExp(escapeRegExp(reminder), "g")) ?? []).toHaveLength(1);
    expect(secondProviderText.match(new RegExp(escapeRegExp(reminder), "g")) ?? []).toHaveLength(1);
  });
```

Also add this helper near `providerMessagesToText()`:

```ts
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
```

- [ ] **Step 4: Run the two new tests and verify they fail**

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/runtime-persistence.test.ts -t "Git Bash migration"
```

Expected: FAIL because implementation does not yet insert the migration reminder and does not yet have idempotence logic.

---

### Task 2: Refactor the shell resume reminder decision and copy

**Files:**
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/shell-environment.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/session-shell-environment.ts`

**Interfaces:**
- Consumes:
  - `BashShellSnapshotRestore["status"]`
  - `ExecutionShellSelection`
  - `runtime.messageHistory.toRuntimeEntries()`
  - `runtime.messageHistory.addAttachment("shell_environment_change", body)`
- Produces:
  - `getShellEnvironmentResumeNoticeKind(options): ShellEnvironmentResumeNoticeKind | undefined`
  - `buildShellEnvironmentResumeNotice(kind, selection): string`
  - `announceSessionShellEnvironmentNoticeAfterResume(runtime, options): void`

- [ ] **Step 1: Replace shell reminder helpers in `shell-environment.ts`**

Change `apps/spark-cli/packages/core/src/runtime/methods/shell-environment.ts` to this shape:

```ts
import type { ExecutionShellSelection } from "../deps.js";
import type { BashShellSnapshotRestore } from "./bash-shell-snapshot.js";

export type ShellEnvironmentResumeNoticeKind =
  | "display_change"
  | "windows_git_bash_auto_migration";

export function getShellEnvironmentResumeNoticeKind(options: {
  persistedShell: string | undefined;
  restoreStatus: BashShellSnapshotRestore["status"];
  selection: ExecutionShellSelection | undefined;
}): ShellEnvironmentResumeNoticeKind | undefined {
  if (!options.selection || options.restoreStatus === "restored") {
    return undefined;
  }

  if (isWindowsGitBashAutoMigration(options.selection)) {
    return "windows_git_bash_auto_migration";
  }

  return hasShellDisplayChanged(options.persistedShell, options.selection)
    ? "display_change"
    : undefined;
}

export function buildShellEnvironmentResumeNotice(
  kind: ShellEnvironmentResumeNoticeKind,
  selection: ExecutionShellSelection,
): string {
  if (kind === "windows_git_bash_auto_migration") {
    return "The Bash tool shell is Git Bash.";
  }

  return `The Bash tool shell is ${selection.display.name}.`;
}

export function hasShellDisplayChanged(
  previousShell: string | undefined,
  selection: ExecutionShellSelection | undefined,
): selection is ExecutionShellSelection {
  const previousDisplayName = normalizeShellDisplayName(previousShell);
  const nextDisplayName = normalizeShellDisplayName(selection?.display.name);
  return previousDisplayName !== undefined && nextDisplayName !== undefined
    ? previousDisplayName !== nextDisplayName
    : false;
}

function isWindowsGitBashAutoMigration(selection: ExecutionShellSelection): boolean {
  return selection.dialect === "git-bash" && selection.source === "auto-detected";
}

function normalizeShellDisplayName(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}
```

- [ ] **Step 2: Refactor `session-shell-environment.ts` announce function**

Update imports:

```ts
import {
  buildShellEnvironmentResumeNotice,
  getShellEnvironmentResumeNoticeKind,
} from "./shell-environment.js";
```

Replace `announceSessionShellEnvironmentDriftAfterResume()` with:

```ts
export function announceSessionShellEnvironmentNoticeAfterResume(
  runtime: AgentRuntimeInternal,
  options: {
    persistedEnvInfo: EnvInfo | undefined;
    restore: BashShellSnapshotRestore;
  },
): void {
  const selection = getSessionShellSelection(runtime);
  const noticeKind = getShellEnvironmentResumeNoticeKind({
    persistedShell: options.persistedEnvInfo?.shell,
    restoreStatus: options.restore.status,
    selection,
  });
  if (!selection || !noticeKind || hasShellEnvironmentChangeAttachment(runtime)) {
    return;
  }

  // 修复原因：旧 Windows 会话没有可用 shell snapshot 时，升级后可能由 auto Git Bash
  // 接管 Bash 执行。历史上下文仍可能让模型继续沿用旧 shell 习惯，因此必须在
  // resume 后补一个 provider-visible shell 提醒；可用 snapshot 恢复时不插，避免
  // 破坏“shell 设置变更只对新 session 生效”的契约。
  runtime.messageHistory.addAttachment(
    "shell_environment_change",
    buildShellEnvironmentResumeNotice(noticeKind, selection),
  );
}

function hasShellEnvironmentChangeAttachment(runtime: AgentRuntimeInternal): boolean {
  return runtime.messageHistory
    .toRuntimeEntries()
    .some((entry) => entry.metadata?.source === "shell_environment_change");
}
```

- [ ] **Step 3: Update the resume caller**

In `apps/spark-cli/packages/core/src/runtime/methods/resume.ts`, replace the import and call:

```ts
import {
  announceSessionShellEnvironmentNoticeAfterResume,
  getSessionShellSelection,
  restoreSessionShellEnvironmentSelectionForResume,
} from "./session-shell-environment.js";
```

And:

```ts
  announceSessionShellEnvironmentNoticeAfterResume(this, {
    persistedEnvInfo,
    restore: shellRestore,
  });
```

- [ ] **Step 4: Run the new tests**

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/runtime-persistence.test.ts -t "Git Bash migration"
```

Expected: PASS for the two migration tests.

---

### Task 3: Update existing shell drift tests, keeping the old capability with neutral copy

**Files:**
- Modify: `apps/spark-cli/packages/core/tests/runtime-persistence.test.ts`
- Modify: `apps/spark-cli/packages/core/tests/runtime-trace.test.ts`

**Interfaces:**
- Consumes:
  - new `buildShellEnvironmentResumeNotice("display_change", selection)` text:
    `The Bash tool shell is ${selection.display.name}.`
- Produces:
  - Existing legacy display drift behavior remains covered.
  - Existing new-session Git Bash initialization does not accidentally emit a resume reminder.

- [ ] **Step 1: Update missing snapshot drift expectation**

In `runtime-persistence.test.ts`, update:

```ts
expect(providerText).toContain(
  "The Bash tool shell was changed by the user. Future Bash commands will run using CMD.",
);
```

to:

```ts
expect(providerText).toContain(
  "The Bash tool shell is CMD.",
);
```

- [ ] **Step 2: Update stale snapshot drift expectation**

In `runtime-persistence.test.ts`, update:

```ts
expect(providerText).toContain(
  "The Bash tool shell was changed by the user. Future Bash commands will run using zsh.",
);
```

to:

```ts
expect(providerText).toContain(
  "The Bash tool shell is zsh.",
);
```

- [ ] **Step 3: Update runtime trace negative assertion**

In `runtime-trace.test.ts`, replace the old negative assertion:

```ts
expect(requestText).not.toContain(
  "The Bash tool shell was changed by the user. Future Bash commands will run using Git Bash.",
);
```

with:

```ts
expect(requestText).not.toContain(
  "The Bash tool shell is Git Bash.",
);
expect(requestText).not.toContain(
  "The Bash tool shell is Git Bash.",
);
```

- [ ] **Step 4: Run focused shell persistence and trace tests**

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/runtime-persistence.test.ts -t "shell"
pnpm --filter @spark/core exec vitest run tests/runtime-trace.test.ts -t "Shell"
```

Expected: PASS. If `runtime-trace.test.ts -t "Shell"` matches no tests because test names changed, run the whole file:

```bash
pnpm --filter @spark/core exec vitest run tests/runtime-trace.test.ts
```

Expected: PASS.

---

### Task 4: Update docs, making clear the legacy Windows Git Bash migration is not a shell hot update

**Files:**
- Modify: `docs/runtime-tools/bash-effective-shell-snapshot.md`

**Interfaces:**
- Consumes:
  - Existing document sections `核心契约`, `Prompt 与缓存`, `非目标`
- Produces:
  - Updated runtime contract docs that explain the new reminder trigger and non-trigger cases.

- [ ] **Step 1: Update `核心契约` legacy resume bullet**

Replace:

```md
- legacy session 如果没有持久化 selection，或持久化 selection 已失效，只能按当前自动解析逻辑 best-effort 恢复；当历史 `# Environment` 的 Shell 与当前执行 shell 不一致时，必须通过 `shell_environment_change` attachment 告知模型。
```

with:

```md
- legacy session 如果没有持久化 selection，或持久化 selection 已失效，只能按当前自动解析逻辑 best-effort 恢复；当历史 `# Environment` 的 Shell 与当前执行 shell 不一致时，必须通过 `shell_environment_change` attachment 告知模型。Windows legacy session 被当前 auto Git Bash 接管时，即使历史 `# Environment` 没有可靠 Shell 字段，也会插入一次 Git Bash shell 提醒，避免模型继续沿用旧 shell 习惯。
```

- [ ] **Step 2: Update `Prompt 与缓存`**

After:

```md
切换 shell 不会向已有 session 追加 `shell_environment_change` attachment。因为 Bash 执行仍然使用 session-start selection，模型看到的初始 `# Environment` 和真实 Bash 执行环境保持一致。
```

Add:

```md
例外是 legacy/no-usable snapshot 的 cold resume：这类会话没有稳定的 session-start shell selection 可恢复，runtime 只能用当前解析出的 selection 继续执行。若 Windows 上最终由 auto Git Bash 接管，会通过 `shell_environment_change` 插入一次短提醒，告诉模型后续 Bash command 当前使用 Git Bash 执行。这不是同 session 内 shell hot update，也不会读取用户最新设置覆盖已有可用 snapshot。
```

- [ ] **Step 3: Run documentation diff review**

Run:

```bash
git diff -- docs/runtime-tools/bash-effective-shell-snapshot.md
```

Expected: Diff only documents legacy/no-usable snapshot resume reminder behavior and does not claim existing sessions hot update shell.

---

### Task 5: Final verification

**Files:**
- Verify only; no additional modifications expected.

**Interfaces:**
- Consumes:
  - All changes from Tasks 1-4
- Produces:
  - Evidence that runtime behavior, provider-visible reminder projection, and docs are coherent.

- [ ] **Step 1: Run focused tests**

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/runtime-persistence.test.ts -t "shell"
pnpm --filter @spark/core exec vitest run tests/runtime-trace.test.ts
```

Expected: PASS.

- [ ] **Step 2: Run system reminder source tests**

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/system-reminder-source.test.ts
```

Expected: PASS. This verifies reusing `shell_environment_change` did not break descriptor assumptions.

- [ ] **Step 3: Run package typecheck**

Run:

```bash
pnpm --filter @spark/core typecheck
```

Expected: PASS.

- [ ] **Step 4: Run repo-required checks before commit**

Run:

```bash
pnpm typecheck
pnpm lint
```

Expected: PASS. If these are too slow or blocked by unrelated existing workspace changes, capture the exact failure and do not claim full verification.

- [ ] **Step 5: Inspect staged diff**

Run:

```bash
git diff -- apps/spark-cli/packages/core/src/runtime/methods/shell-environment.ts \
  apps/spark-cli/packages/core/src/runtime/methods/session-shell-environment.ts \
  apps/spark-cli/packages/core/src/runtime/methods/resume.ts \
  apps/spark-cli/packages/core/tests/runtime-persistence.test.ts \
  apps/spark-cli/packages/core/tests/runtime-trace.test.ts \
  docs/runtime-tools/bash-effective-shell-snapshot.md
```

Expected:

- No changes to executor shell resolve order.
- No new protocol/settings fields.
- No new system reminder source.
- Only one resume announcement path exists in `session-shell-environment.ts`.
- Git Bash migration reminder text is limited to legacy/no usable snapshot resume paths.

- [ ] **Step 6: Commit**

Run:

```bash
git add apps/spark-cli/packages/core/src/runtime/methods/shell-environment.ts \
  apps/spark-cli/packages/core/src/runtime/methods/session-shell-environment.ts \
  apps/spark-cli/packages/core/src/runtime/methods/resume.ts \
  apps/spark-cli/packages/core/tests/runtime-persistence.test.ts \
  apps/spark-cli/packages/core/tests/runtime-trace.test.ts \
  docs/runtime-tools/bash-effective-shell-snapshot.md
git commit -m "fix(cli): remind legacy windows sessions about git bash syntax"
```

Expected: Commit succeeds with only the planned files.

---

## Self-Review

- Spec coverage: The plan covers legacy/no-usable snapshot resume, Windows auto Git Bash migration, idempotence, existing display drift preservation, docs, and verification.
- Placeholder scan: No placeholder markers or open-ended “handle edge cases” steps remain.
- Type consistency: The plan reuses existing `ExecutionShellSelection`, `BashShellSnapshotRestore`, `MessageHistory.addAttachment()`, and existing `shell_environment_change` source. It does not introduce protocol/settings/schema fields.
- Complexity check: The plan intentionally avoids new persistent session entries and avoids adding a second reminder source. Repeated `if` logic is centralized in `getShellEnvironmentResumeNoticeKind()`, leaving `session-shell-environment.ts` as the single runtime owner that decides whether to attach a resume notice.
