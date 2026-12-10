# Install confirmation handoff drops the SSH password, reporting "SSH authentication failed"

Status: done

Belongs to: [01 分诊记录](01-ticket-triage.md) (01 triage record) §Authentication failures. Confirmed sample: ZCT-2113085028132474880 (with logs). Primary candidate: ZCT-2113021923315200000. Line numbers follow `v3.16.2`.

## Symptoms

A user upgraded from 3.15, logs into SSH by password, and the remote has no Source Server yet. Entering a connection from a sidebar project (or a project tab reconnect), the Host reports "install required"; the user clicks "install and continue" in the wizard, and about 0.4s later gets "SSH authentication failed: please check the username, password, or private key configuration".

## Confirmed mechanism

```text
侧栏项目「连接」→ requestRetainedRemoteProjectConnection（ui/src/project-sidebar/remote-project-connection.ts:43-122）
  sourceId = getWorkspaceSourceServerId(...)  → 迁移的 Profile 与历史都没有 sourceServerId → null（:82）
  profile = undefined（:91-92 只按 sourceServerId 找 Profile）
 └─ Host remote-projects.connectHost（desktop/src/host/index.ts:3774-3811）按自己的规则找到 Profile
     → 用已存密码认证成功 → probe 未安装 → SourceServerInstallRequiredError
 └─ UI openWizard({ preferredTarget: host.target（无 secret），无 preferredProfileId，initialFailure: install-required })（:99-101）
 └─ 向导 applyPreferredTarget（remote-connection-flow/index.ts:1498-1529，:1502 清空密码）→ setPendingInstallConfirmation
 └─ 「安装并继续」handleConfirmInstall（:1090-1101）：没有凭据门禁（对比 handleStartPendingRemoteConnection :1157-1166 有）
 └─ 连接 target 无密码、无私钥；Windows 无 SSH_AUTH_SOCK → ssh2 只试 ["none"]
     → All configured authentication methods failed → sshAuth.ts:72-80 “SSH 认证失败”
```

- Sample logs (+08:00): 09:47:57 and 09:48:02 `connectHost FAIL SourceServerInstallRequiredError` (the Host authenticated successfully twice with the stored password); 09:48:10.763 `用户确认安装` (user confirmed install); at that point the Profile had only `passwordCredentialKey`, no `sourceServerId`, `sourceServers: []`; 09:48:11.205 `remote-authentication-failed` with `confirmSourceServerInstall: true`. Same host, same password: the Host side succeeded, while the Renderer install-confirmation attempt was rejected in 0.43s.
- Probe: real UI modules from `git archive v3.16.2`. When the Profile has no sourceServerId, the SSH target that `onConnect` receives after confirming install has no password; the control group with a sourceServerId carries the stored password. The fix-line HEAD behaves the same.
- Spec violation: [项目导航](../../remote/project-first-remote-navigation-spec.md) (Project navigation) "carry the exact Profile when interaction is needed".

## Nature

An implementation bug. Behind it is design debt: Profile/credentials are resolved separately in the Renderer and the Host, with inconsistent mapping rules.

## To be confirmed

The ownership of credential resolution. Options:

1. Minimal fix: during handoff, use the `profileId` already carried by `SourceServerInstallRequiredError` to fill `preferredProfileId`, letting the wizard take the credential-reading branch; or align the UI's Profile-finding rule with the Host's `remoteProjectHostIdForProfile`.
2. `handleConfirmInstall` and `handleStartPendingRemoteConnection` use the same credential gate: when SSH has neither password nor private key, route to "supplement credentials".
3. Root direction: after install confirmation, the Host resolves credentials by profileId, and the Renderer no longer assembles secrets itself (single source of truth).

## 3.16.3 status

At triage time (2026-10-22) the fix line was unfixed: the auth-related `57b1af9e1d`, `54bfa36560`, `4d2039642d`, `1e58d74c03`, `70cb10602b` all do not cover it. It has since been fixed on this branch; see the implementation record below.

## Verification requirements

- UI unit test: a migrated password Profile without sourceServerId, entering install confirmation from the project entry; assert the connection target carries credentials or enters credential supplementation.
- Desktop E2E: a 3.15-migrated password Profile, remote without Source Server, entering from a sidebar project and installing.

## Implementation record (2026-10-22)

The minimal fix (option 1) was adopted. Option 3, "Host resolves credentials by profileId", is a bigger change, not done, and remains design debt.

- First failure point measured: the sidebar entry gets the Host's waiting-point error through the `remote-projects.connectHost` RPC, but the RPC error whitelist excludes `profileId` (`packages/rpc/src/channelServer.ts`, `channelClient.ts`), so the handoff point cannot read the actual operation line.
- Fix:
  - RPC errors pass `profileId` through (server/client whitelists and the `channels.shared.ts` types).
  - The catch branch of `requestRemoteProjectConnection`: when the Host waiting point carries `profileId` and the target is SSH, hand off `preferredProfileId`; the wizard takes the existing `handleSelectProfile`, loading that Profile's credentials before entering install confirmation. WSL/Docker targets carry no credentials and keep the original handoff.
- The `handleConfirmInstall` credential gate was not added: after the fix every entry can hand over the exact Profile, and the gate is a backstop, so it was left out.
- Verification:
  - Unit tests: `packages/rpc/test/channels.test.ts` (profileId passthrough), `packages/ui/test/remoteProjectConnectHandoff.test.ts` (a migration-shaped sidebar project handing off `preferredProfileId`), `packages/ui/test/useRemoteWorkspaceHistoryDirectoryProjection.test.ts` (tab-path handoff); all failed before the fix.
  - E2E `conversation-session-ssh-remote-legacy-install-handoff` (pending, local Docker SSH): preset a 3.15-era password with the App's own encryption, complete migration on cold start; both the sidebar (LIH-01) and the restored old tab (LIH-02) come online with the stored password after confirming install. With only this fix reverted, both report "SSH authentication failed". Runtime logs confirm the sidebar catch received `code=source-server-install-required` and `profileId`. Evidence run: see coverage matrix R3A-LEGACY-INSTALL-HANDOFF.
