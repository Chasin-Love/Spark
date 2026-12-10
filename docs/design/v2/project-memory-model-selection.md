# Project Memory Model Ownership and Single-Turn Extraction Control

## Conclusion

Project Memory model selection follows causal ownership, instead of re-reading the mutable
Session Selection：

```text
The Active Model of the current Turn
        |
        +--> Semantic Recall (feature still off)
        |
        `--> Extraction scheduled after the Turn completes

Dream
`--> No product entry at present; not adjusted this round; decided separately in a later overall refactor
```

- Semantic Recall serves the current Turn, so it uses the Active Model already created for the current Turn.
- Extraction is produced by a successful Turn, so the Snapshot saves that Turn's Active Model.
- Neither chain may re-read Session Selection or the mutable Registry at an async boundary to select a model.
- The Model's identity, Provider, Properties, and access bindings stay frozen; a single Memory request can still override
  call options such as `maxOutputTokens` and reasoning via `ModelRequest.options`.

## Semantic Recall

Semantic Recall stays off for now. This round only lands the low-cost model-ownership fix, clearing the
Session Selection re-read for a later launch:

```text
Turn admission
      |
      v
Create this round's Active Model
      |
      +--> Main Loop
      `--> Recall Selector
             ├─ Inherit the total output budget already assembled on the Active Model
             └─ Use the lowest public reasoning tier for the single call (when the model declares that Option)
```

The Selector relies on strict JSON Schema output. When the Active Model does not declare that capability, it must not automatically look for
another model in the Registry. The full `MEMORY.md` default-index fallback must land before Semantic Recall officially opens;
no second Context assembly branch is added for it while the feature stays off.

Recall expresses low-cost reasoning through a request-specific Option:

```ts
model.generateText({
  // ...
  options: {
    reasoningLevel: model.optionSpecs.reasoningLevel?.values[0],
  },
});
```

`reasoningLevel.values` are ordered from low to high strength; Recall uses the first item directly in the current `ModelRequest` and continues through the normal
Option Spec Map/Adapter chain. The lowest tier does not require the model to support turning Reasoning off.
Recall does not guess the Provider thinking budget in Core; the total output budget inherits from the Active Model, and reasoning and
max-output are projected separately through the same Option Map chain. Strict JSON Schema keeps constraining the response shape.

## Extraction

The Extraction Scheduler keeps its existing bounded semantics: at most one running Snapshot and one latest pending
Snapshot. The current implementation already holds a Model created at scheduling time in the Snapshot; saving the
Turn Active Model that produced the work instead does not increase the number of retained Models and adds no resource lifecycle.

```text
Successful Turn
   |
   | Active Model + message boundary + tool/read state
   v
Extraction Snapshot
   |
   +--> running (at most one)
   `--> latest pending (at most one, overwrites earlier pending)
```

Extraction continues to attach its own telemetry, `skipTranscript`, and Memory tool permissions to its model request,
but these belong to the Invocation Context and must not be used to re-create or re-select a model.

## Skipping Extraction for a Single Turn

CLI/Core adds an optional parameter to the existing single `modelExecution`:

```ts
modelExecution: {
  // ...existing execution-scoped Selection constraints
  memoryExtraction?: "skip";
}
```

It has the following boundaries:

- Only affects successful Turns carrying this parameter.
- Does not modify the Session's `memory.extractionEnabled`.
- Does not write Session Selection, message history, or persistent config.
- Does not affect Recall, foreground Memory tool calls, or Dream.
- Ordinary Turns omit it by default and keep following the Session-level Extraction switch.
- Off-Peak dispatch explicitly passes `"skip"`, definitely not running automatic Memory Extraction, so one-shot execution
  credentials are not used again by background work after the main Turn ends.

Protocol and call chain:

```text
Host Off-Peak dispatch
        |
        | sendText.modelExecution.memoryExtraction = "skip"
        v
Protocol V4 admission
        |
        v
SubmitPromptOptions / ExecuteTurnOptions
        |
        v
Turn succeeds
        |
        +-- skip --> do not schedule Extraction
        `-- absent -> schedule per the Session-level switch
```

This field shares the existing
`modelExecution` single-Turn boundary with execution-scoped Selection, request-time access materials, and sub-Agent constraints; it does not enter the queueable ordinary Submission Intent. The only current caller is the Off-Peak dispatch that requires
idle start-now, so it cannot be lost in the CommandInbox.
