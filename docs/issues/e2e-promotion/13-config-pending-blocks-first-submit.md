# Pending Config Request Blocks Ordinary Chat First Send

Status: needs-triage

Recorded during the 2026-10-17 batch E2E promotion. This round only fixed E2E; business code unchanged.

- Regression: [SCB01/02](../../../packages/desktop/test/e2e/conversation-session/runtime/manual-review/pending/conversation-session-config-independent-startup.test.ts). The config gateway stays pending while the custom Provider responds normally; an ordinary first send should complete independently, not wait for the config request to time out.
- Run evidence: `packages/desktop/.e2e-artifacts/pending-promotion-repair-closeout-final-1-3-20261016-02001f1247/`. Enter to session binding took 14,703 ms, to user message visible 15,419 ms, to real model request 16,070 ms; config response count stayed 0.
- Same-round Host logs: `getDynamicWorkflowClientConfig` returned after 15,030.8 ms; `readWorkspacePresentation` 15,152.4 ms; the first `sendConversationCommandV4` 15,364.0 ms. This dependency cannot be masked by raising the 15-second assertion threshold.
- Static path: [sparkAgentService](../../../packages/services/src/spark-agent/forgeAgentService.ts)'s session init waits on `resolveDynamicWorkflowSessionFlags`, which waits on `resolveDynamicWorkflowGate` reading the server config. That path matches the runtime wait; whether it should become non-blocking init needs a business decision。

```mermaid
sequenceDiagram
    participant UI as Composer
    participant Host as Host session init
    participant Config as Config gateway
    participant Model as Model Provider
    UI->>Host: First send
    Host->>Config: Wait for Dynamic Workflow config
    Note over Host,Config: Config pending, times out after ~15 seconds
    Config-->>Host: Return after timeout
    Host-->>UI: Bind session
    Host->>Model: Issue model request
```

Acceptance: while config is still pending, ordinary first sends, continue sends and post-restart recovery sends all complete; config tool visibility keeps its existing contract. The original time threshold and zero-config-response assertions are kept.

## 2026-10-20 Continuation Evidence (staging 52cd1bc1d3)

`pending-resume-52cd-extra-a-906-pending-20261019`'s first send took 15,825 ms, exceeding the original 15,000 ms assertion. In Host logs, `getDynamicWorkflowClientConfig` took 15,032.0 ms, `readWorkspacePresentation` 14,903.3 ms, `sendConversationCommandV4` 15,088.9 ms.配置响应仍未到达，与既有等待链一致，未增大超时阈值。
