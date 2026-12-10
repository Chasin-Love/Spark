# Workflow tool entry

Registers the existing tool entries of `AmendWorkflow`, `ListModels` and `FillWorkflowHole`. The handler files and the public import path are kept, and the original ToolEntry is still registered in the same registry.

- All three entries keep the deferred classification; whether to expose, wrapper admission and permission are still decided by the existing common tool chain.
- `ListModels` only reads the current host catalog and does not switch the session model; without a catalog port it returns the existing capability-missing result.
- `AmendWorkflow` keeps the predecessor parsing, skill check and approval chain; execution goes only through the existing workflow port and creates no second runtime state.
- `FillWorkflowHole` keeps the hole parsing, skill check, approval and fill port; it starts no separate workflow and does not change the session ownership of the call.
- The input/output schema, timeout, cancellation and result budget still come from the original entry; the contract does not copy these settings or execute the handler directly.
- The shared workflow helper functions and the executor still belong to the existing CLI module, and this registration does not change their ownership.

The policy covers exactly the three handler files, this contract directory and the contract-test directory, and does not put the whole handlers directory into this module.
