# Local Precondition for Real Team Model Validation Not Ready

Status: needs-info

## Current Record

- Product baseline `a13999a28927f629d0c64080a5096cf8b4f23bae`, production build.
- Case `conversation-session-r3-live-bigmodel-team.test.ts`, batch
  `r3-server-20261009234650716-227ddc`，任务 `live-team`。
- Real login material and the Team connection choice were imported into the isolated HOME; the current OAuth contract does not copy the old account API Key.
- Before connecting SSH, verify the local model menu first; the model this case selects did not appear,
  `account:bigmodel-team-coding-plan / GLM-5.3-Flash`。
  so the case explicitly returned `BLOCKED_ACCOUNT 本机真实账号的 Team 模型未就绪` ("the local real account's Team model is not ready").
- `localAccountModelUnavailable=true` in `live-team.json` records this control-group failure.
  This round completed no real Team model request; it cannot be attributed to an SSH regression, and replay cannot substitute for it.

## Precondition To Fill

Verify the current real account/project model availability and whether the specified model still applies, then rerun the same real-request case.
The real API Key representative `live-zapi` passed this round; Personal model sync, defaults and offline backfill have their own passing evidence.
