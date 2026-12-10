# Subagents from Additional Directories Do Not Enter the Model Request

Status: needs-triage

Recorded during the 2026-10-17 batch E2E promotion. This round did not change business logic, and did not rename same-named test data to dodge the scope issue.

- Spec: [virtual project 4.3](../../superpowers/specs/2026-09-09-virtual-project-design.md#43-与-cli-的接口b14-增量) explicitly requires Skills and Subagents from additional directories to be loaded; same-named Subagents coexist through qualifiedName.
- Regression: [VP16](../../../packages/desktop/test/e2e/conversation-session/projects/manual-review/pending/conversation-session-virtual-project-cold-roots.test.ts). The project has main directory A and additional directory B, each with a same-named review agent and a different description marker.
- Runtime evidence: `packages/desktop/.e2e-artifacts/pending-promotion-repair-closeout-final-1-6-20261016-02001f1247/network-capture/upstream-provider.json`. The first real model request correctly includes additional directory B, Skill A/B and the main directory AGENTS marker; Subagents only have A, missing B.
- Static clue: the [Host Subagent cache](../../../packages/services/src/subagents/subagentRuntimeConfig.ts) prepares the project scope by workspace cwd; `readRuntimeConfig`'s workspace parameter does not include additional directories. The composition boundary between the Host config snapshot and CLI additional-directory discovery needs checking.
- This run stopped at the creation phase; the follow-up steps of the running instance keeping B and cold rebuild switching to C are not yet verified, so it cannot count as passed.

Acceptance: the real request contains distinguishable Subagents from both A and B; after changing the project directory the running instance is unchanged, and after rebuild it uses A/C, with the working directory and config chain still only from A.

## 2026-10-20 Rerun Evidence (staging 52cd1bc1d3)

The first model request in `pending-resume-52cd-extra-a-916-pending-20261019/VP16-network.json` again includes Skill A/B and Subagent A, missing `E2E_VP16_SUBAGENT_B`. The creation phase failed; the follow-up running-instance retention and cold-rebuild directory switch have not run.
