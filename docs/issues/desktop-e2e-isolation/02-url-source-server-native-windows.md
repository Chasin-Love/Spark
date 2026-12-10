# 02 - VP17/VP18 run the URL Source Server natively on Windows CI, and the remote cwd becomes `C:\C:\...`

Status: needs-triage

## Symptom

Windows CI's `VP08/VP17/VP18 URL：元数据无 tab，远端任务执行、重开与 CLI 冷恢复` ("URL: metadata without tab, remote task execution, reopen and CLI cold restore") fails steadily (pipelines 333740 and 335767 both failed); the failing assertion is that the remote request should contain the extra-root skill `E2E_VP17_REMOTE_EXTRA_SKILL`.

## Evidence

Local Windows repro (2026-11-11, `desktop-e2e-20261111-101721-987`):

- The remote Source Server received `sendConversationCommandV4` with `workspacePath` as the native path `C:\...\url-server\work\repo`.
- In the remote CLI's `zcode_protocol.session_create.started` log, `workspacePath` is `/C:/.../url-server/work/repo`, and `bootstrap.app.startup.runtime_config.completed`'s `workingDirectory` is `C:\C:\...\url-server\work\repo`.
- In the captured remote model request, the skill list has only plugin skills, no project-level skills.

Cause chain: `normalizeWorkspacePathForIdentity` normalizes `C:\x` to `/C:/x` in the identity; the CLI's `resolveWorkspaceRefFromId` (`apps/spark-cli/packages/bootstrap/src/zcode-protocol/workspace.ts`) does not convert back when reading the path from the identity, and on Windows `resolve("/C:/x")` 得到 `C:\C:\x`，项目 skill 根和 cwd 都指向不存在的目录。

## Judgment

The [remote main chain entry](../../remote/README.md) states remotes only support Linux and macOS, with Windows hosts connecting via WSL. The case starts a URL Source Server natively on a Windows runner, testing an out-of-spec configuration, not a regression on a supported path.

## Open

- Option A: skip VP17/VP18's remote execution section on win32 and note it in the case catalog; VP08's controller part keeps running on Windows.
- Option B: the product supports native Windows Source Servers, adding an identity-path-to-native-path reverse conversion in shared and updating the remote spec.

2026-11-11 decision: MR !3578 does not address this; this ticket tracks it.
