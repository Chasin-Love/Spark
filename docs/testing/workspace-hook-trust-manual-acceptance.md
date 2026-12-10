# Workspace Hook Trust — Manual Acceptance

> Current scope: Workspace Hooks have only two authorization outcomes: "untrusted / persistently trusted". The standard tool permission
> `Allow once` is unrelated to this feature.

## 1. Acceptance Goals

- Untrusted workspace Hooks do not execute by default, and do not block normal chat.
- In `「设置 → 钩子 → 工作区」 (Settings, Hooks, Workspace)`, an untrusted row shows only one "Trust" button to the left of the rightmost config toggle.
- After a successful click the button disappears; no status badges like "Config enabled / Trusted / Needs review / Will run" are shown.
- The config toggle only controls enablement; the Trust button only establishes exact persistent Trust.
- A skipped SessionStart is not re-run on the current task's next message.
- Closing settings, timeout or disconnect establishes no Trust; after the declaration digest changes, "Trust" is shown again.

## 2. Preparation and Startup

Use Node 24 in the repo root:

```bash
nvm use 24
pnpm --dir apps/spark-cli/packages/cli build:desktop-agent
node scripts/create-workspace-hook-trust-uat-fixture.mjs
```

The last command outputs a new temporary workspace, e.g.:

```text
/private/tmp/forge-workspace-hook-trust-uat-XXXXXX
```

Record that path, and start Desktop:

```bash
pnpm dev:desktop:test
```

The fixture contains two SessionStart Hooks and one UserPromptSubmit Hook. Real execution only appends JSON to the
files below, performing no dangerous operations:

```text
<workspace>/.workspace-hook-trust-uat/executions.jsonl
```

Before each round you can verify the fixture has not drifted:

```bash
node scripts/create-workspace-hook-trust-uat-fixture.mjs --verify "<workspace>"
```

## 3. UAT-01: Default Deny and Inline Entry

1. Add this workspace in Desktop, create a new task, send `reply with ok`.
2. Confirm the conversation completes normally; a Hook icon with an unread dot appears to the right of the composer permission selector, and the banner above is no longer shown.
3. Click the icon, confirm the unread dot disappears, and the overlay shows the original explanation plus "Go Review" and "Ignore"; Esc / outside click closes it, the icon reopens it. Clicking "Go Review" enters `「设置 → 钩子 → 工作区」 (Settings, Hooks, Workspace)`.
4. Check each untrusted Hook.

Expected:

- The execution marker does not exist, or has no record of this Hook.
- Each untrusted row's rightmost order is `「信任」 (Trust)` → `「配置开关」 (config toggle)`.
- The page has no standalone review panel, and no batch Trust/Allow once/Keep blocked operations.
- The page has no badges like "Config enabled / Trusted / Needs review / Will run".

## 4. UAT-02: Trust Also Works While Off

1. Turn off the config toggle of one of the Hooks.
2. Confirm the row still shows "Trust".
3. Click "Trust".

Expected:

- After success, the row's "Trust" button disappears.
- The config toggle stays off; the trust action does not enable the Hook along the way.
- Other untrusted rows still show their own "Trust" buttons.

## 5. UAT-03: Per-Row Trust and Future Events

1. Click "Trust" on a SessionStart Hook.
2. Stay in the current task and send another prompt.
3. Click "Trust" on the UserPromptSubmit Hook, then send another prompt.
4. Create a new task, letting a new natural SessionStart happen.

Check execution evidence:

```bash
test -f "<workspace>/.workspace-hook-trust-uat/executions.jsonl" \
  && tail -n 20 "<workspace>/.workspace-hook-trust-uat/executions.jsonl"
```

Expected:

- The SessionStart previously skipped in the current task is not re-run because of trust.
- The trusted UserPromptSubmit can run on the next natural prompt submission.
- The trusted and enabled SessionStart can run on a new task/session's natural SessionStart.
- Each inline trust only affects that row; other untrusted buttons do not disappear together.

## 6. UAT-04: Persistence and Digest Changes

1. Close and restart Desktop, then open the same workspace.
2. Confirm unchanged declarations still do not show "Trust", and enabled Hooks can run on natural events.
3. Modify one Hook's command arguments or matcher, save the config and re-enter the current workspace.

Expected:

- Restart does not clear persistent Trust.
- A semantically changed declaration generates a new digest, shows "Trust" again and stays fail closed.
- Unchanged declarations keep hitting the original Trust.

## 7. UAT-05: Exiting with No Decision

1. Use a new fixture to trigger the pending-review state.
2. Open settings, then directly close the settings page without clicking "Trust".
3. Optional: wait for the review binding to time out, or disconnect and reconnect from phone Web.
4. Re-enter the Hooks settings.

Expected:

- Closing, timeout and disconnect all produce no Trust record.
- Untrusted rows still show "Trust", and Hooks still do not run.
- Mobile replayable recovery only restores the current authoritative state, creating no temporary authorization.

## 8. Failure Feedback

Record the following:

- This branch's commit SHA, OS, Desktop/Web entry;
- The workspace path and the specific Hook row;
- Actual button/toggle states;
- `executions.jsonl` contents;
- The corresponding session's log snippet in `~/.spark/cli/log` (do not attach sensitive command contents).

For the automated verification scope see
[`workspace-hook-trust-persistent-only.md`](../specs/workspace-hook-trust-persistent-only.md)。
