# Todo129 implementation boundaries and acceptance

The old-version reference is pinned at `790884b1ce`; this round starts from `b2e2b31ea3`.

## Verified old conventions

- Old modelSelectionGroups / providerFamilyRuntimeModel: a Team connection uses the same vendor's `builtin:*-coding-plan` model identity, and the connection key is not used as model_provider. Personal and team restore the same old statistics bucket.
- legacyPersonalProviderConfigImporter writes the old `builtin:zai/bigmodel` as fixed `zai-api/bigmodel-api` instances; it only maps those two exact IDs and does not bucket UUID instances by templateId.
- The old offPeakTelemetry pins `offpeak-idle-plan`; both vendors' new off-peak identities restore that value.
- Kept event encoding: send uses the custom encoding, real requests generally use provider/model, and automation and off-peak use the bare model ID.

## Impact

Uses feature-boundary-planner; Codegraph is unavailable, so this uses the telemetry / off-peak / purchase-funnel nodes from its graph, exact reference searches and old-code comparison. Changes display grouping, home page gating and event construction; does not change fact production, sync or persistence.

```text
Registry Settings View → plan grouping → home off-peak entry / purchase funnel
Actual submissions / request facts → event field construction → old statistics IDs → original reporting channel
                          ↑
                pure mapping, no account queries or modifications
```

The pure mapping is reused by event construction and is not put in the global transport; facts remain the real IDs. Step/Completion maps final attribution (including subtasks and seed) without changing lifecycle, usage or dedup. Web platform no-op, desktop continuous and phone replayable are all unchanged. Reports are captured by the test platform and are not sent to the production collection endpoint.

## Acceptance matrix

| Group | Must hold                                                                                        |
| ---- | ------------------------------------------------------------------------------------------------- |
| Identity | personal/Team/Start/off-peak symmetric across both vendors; old values unchanged; no guessing UUID/unknown; model slash/colon/percent unchanged |
| Events | send, request step/completion, subtask, compression, automation, off-peak actual builder/report payloads match old values; other fields unchanged |
| Plan | Team-only entitled=true counts as Coding Plan; false does not; Start is separate; empty view is unknown; a switch is not an unsubscribe |
| Funnel | BigModel Team is MaaS / bigmodel, Z.ai is Z_AI / z.ai; context freeze and upgrade single-report unchanged |
| Home | Team-only can enter creation; gray release off, dismiss, explicitly no Coding Plan still block; no bypassing form eligibility |

Does not test real purchase charges and does not change reports or historical statistics. Real Electron batched verification is recorded separately in the ledger; component tests do not masquerade as whole-machine verification.
