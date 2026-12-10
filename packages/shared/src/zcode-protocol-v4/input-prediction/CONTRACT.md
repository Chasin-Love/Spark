# remote-input-prediction

Phone remote-control input prediction (ghost hint): the phone issues the read-only query \`v4/conversation/inputPrediction\` to the desktop per draft; the desktop Host forwards it to the CLI to call the model out of band, returning at most 3 continuation candidates. Full spec: \`docs/web-remote-control/mobile-input-prediction.md\`.

This module has four parts: this directory's \`contract.ts\` (wire format schema and pure functions), \`packages/services/src/spark-agent/inputPredictionSwitch.ts\` (Host-side switch), and the CLI's \`input-prediction-handler.ts\` (protocol handling) and \`input-prediction-sidecar.ts\` (model call).

Invariants:

- 只读：预测不写会话、不进历史、不产生任务事件。
- Silent failure: switch off, no model, timeout, or error all return \`unavailable\`, never erroring to the phone.
- hello's \`capabilities.inputPrediction\` and whether requests actually forward are decided by the same switch and must agree.
- A new request in the same session cancels the old one; \`requestId\` echoes back as-is, and the phone drops stale responses by it.
