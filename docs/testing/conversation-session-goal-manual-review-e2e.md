# Conversation Session Goal Manual Review E2E

## Background

This is a group of manual-judgment E2E cases from a special period. The goal is not to immediately fix product expectations into strict assertions, but to first run the goal-related paths automatically, producing screenshots, UI state, queue state, compact markers, tool-call blocks and DeepSeek packet captures, so a human can review whether the behavior matches expectations.

These cases cannot replace formal regression tests. After manual confirmation, stable paths need to be distilled into ordinary E2E with UI, protocol, log, file and network-layer assertions added.

## How to Run

The default full desktop E2E does not run the manual review specs. Enable them explicitly:

```bash
SPARK_E2E_MANUAL_REVIEW=1 \
E2E_PROVIDER_API_KEY=<real-provider-key> \
pnpm exec wdio run wdio.conf.ts \
  --spec ./test/e2e/conversation-session/goals/conversation-session-goal-run-cases.test.ts
```

manual review mode forces the real DeepSeek v4 flash capture chain and does not use the replay fixture. After a run, the artifacts are at:

```text
packages/desktop/.e2e-artifacts/<run-id>/manual-review/goal-run-cases/
```

Each case produces:

- `steps.ndjson`: a structured record of each step.
- `summary.md`: the manual review summary.
- `*.png`: screenshots of key steps.
- The top-level DeepSeek capture file: the network capture `E2E_PROVIDER_CAPTURE_PATH` points to.

The capture proxy places the CA and capture files under `packages/desktop/.e2e-network-capture/` by default. This directory must not be put inside `.e2e-home`, because WDIO clears `.e2e-home` before every session start to guarantee test isolation; if the CA is deleted by that reset, the agent subprocess reading `httpProxyCaCertPath` reports `ENOENT` directly.

capture mode only needs to capture real DeepSeek provider requests. The default `NO_PROXY` bypasses `localhost`, `js.stripe.com`, `forge.z.ai` and `cdn.forge-ai.com`, avoiding unrelated certificate warnings when app-startup telemetry/CDN requests enter the MITM proxy.

## Preset Startup State

manual review cases should not spend time on repeated login and model setup. WDIO `beforeSession` resets `.e2e-home` and then presets:

- `setting.json`: writes `providerFamilyDomain=zai`, `providerFamilyDomainMigrated=true` and `modelProviderFamilyModes.zai=apiKey`, so the welcome page does not ask for login again.
- `credentials.json`: writes an e2e-only placeholder token, only used to pass the local startup guard.
- `model-providers.json` and the CLI `config.json`: write `e2e-upstream/deepseek-v4-flash`.
- `httpProxy` and `httpProxyCaCertPath` in capture mode: injected into the agent subprocess through the settings page's proxy semantics, ensuring real DeepSeek requests enter the capture proxy.

`prepareConversationE2E()` first tries entering the default workspace directly; it falls back to UI API Key login only when the preset is missing. When the DeepSeek helper detects the preset provider is already usable, it also skips the settings page, doing one UI correction only if the toolbar's current model differs.

## Read-Only Tool-Call Requirements

The goal prompt must ask the agent to use read-only tools, avoiding pure-text replies. The current manual review prompt requires trying at least:

- `Glob`: find project files.
- `Grep`: search goal / conversation-session related content.
- `Read`: read matching files.

The prompt also explicitly forbids side-effect operations like `Edit`, `Write`, delete, move, install and commit. The test does not hard-assert "tool call content is exactly right", but records the tool call blocks appearing in the UI for human judgment.

## Currently Covered Run Paths

- completed + no goal + `/goal`
- completed + existing goal + `/goal`
- running + no goal + `/goal`
- running + existing goal + `/goal`
- goal running + stop
- interrupted held queue + `/goal`
- goal edit, delete and reorder in the held queue
- manual compacting + `/goal`
- auto compact before queued goal
- session switch + goal

The manual compact scenario only requires observable evidence of marker / streaming / queue after the `/compact` operation; it does not assert at the manual review stage that compaction must succeed. With real DeepSeek + a very small context window, manual compact may interleave with auto compact, and the marker may be `started`, `failed` or taken over by auto compact - all left to human review for now.

## Prompts Pending Manual Reproduction

These prompts are first captured as manual-reproduction inputs; they do not enter automated verification statistics and do not mean WDIO assertions already exist. After the observation points and product expectations are confirmed, decide whether to turn them into stable E2E.

### MR-GOAL-PROMPT-01: Timeline Recovery After Long-Goal Auto-Continuation

Goal: reproduce the scene where, after a goal auto-continues for many rounds, the UI back-renders the historical `goalVerificationTimeline` in one shot on foreground resume/refresh, visually looking like multiple verifiers stacked together.

Input:

```text
/goal 帮我写一个10万字论文，解释AI存在的意义，直接开始输出，不用写到文件里 (verbatim test prompt: help me write a 100,000-character paper explaining the meaning of AI's existence, start outputting directly, no need to write it to a file)
```

Manual steps:

1. Create a new local desktop task.
2. Send the `/goal` prompt above.
3. Wait until it runs past rounds 2 and 3; do not stop it.
4. When an assistant body finishes and a verifier is about to start, switch the UI away: to another task, to another workspace, or close and reopen the window.
5. Wait about 60 seconds, letting the background finish a few more `turn -> verifier -> continuation` rounds.
6. Return to the original task and observe whether the goal verifier timeline shows the rounds, order and time relationships clearly.

Optional log observation:

```bash
tail -f ~/.spark/cli/log/forge-$(date +%F).jsonl | rg "target\\.continuation|target\\.completion_verification|turn\\.started|turn\\.completed"
```

Manual observation points:

- Whether the CLI layer is still serial `turn -> verifier -> continuation`, rather than multiple verifiers starting concurrently.
- Whether the verifier returns `passed:false` and continues to the next round - this is normal behavior of the current goal logic.
- After foreground resume, whether the UI back-fills historical synthetic dividers into the message stream in a batch.
- Whether the iteration numbers in the timeline copy repeat, skip or appear out of order, e.g. two identical `Iteration 6` entries.
- If it visually looks like "verifications are pushed together", distinguish a real runtime concurrency from a resume-display issue in snapshot/live merging.

## Notes

- These cases hit the real DeepSeek; upstream rate limits, balance, network and certificates all affect the result.
- Screenshots are manual evidence only, not the basis for automated judgment.
- For review convenience, the cases proactively stop some long-running goals to keep real model calls under control.
