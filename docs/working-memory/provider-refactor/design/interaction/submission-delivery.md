# Submission Acceptance and Delivery

A CoreSubmission fixes the complete intent of one input:

```ts
interface CoreSubmission {
  prompt: string;
  modelSelection: ModelSelection;
  attachments?: readonly SubmissionAttachment[];
  mode?: AgentMode;
}
```

A special execution can carry extra execution context, but it does not change the principle that the prompt, attachments, mode and the single
ModelSelection must be accepted atomically. An idle-time task's Request Auth, Ticket, attribution info and Subagent override
are defined by the execution design; they do not form a second Selection, and a Submission does not carry a full ProviderConfig or
ModelConfig。

## Start now

When Core is idle, a Submission directly starts a new Agent Loop:

```text
Submission B accepted
        |
        +-- Session Selection = B
        +-- Registry creates Model B
        `-- start Agent Loop B
```

If the Model cannot be created, the Submission does not only update the Session Selection. The corresponding state change is committed only after creation and startup succeed.

### Special start-now: idle-time tasks

An idle-time Submission also carries a standard ModelSelection, but its execution context marks it as applying only to the current Loop:

```text
Idle Submission accepted while Core is idle
        |
        +-- App Recent: unchanged
        +-- Session Selection: unchanged
        +-- Registry creates the idle-time Model
        +-- Request Auth injected for the request duration
        `-- start the idle-time Agent Loop
```

This is not a temporary Provider, nor a second ModelFactory. When Core is busy an idle-time Submission is rejected outright, without entering the plain
Queue; and after it ends there is no Session Selection to "restore", because that state was never rewritten before execution.

## Queue

### Todo151: Submission Field Fidelity

The CLI's `TurnInputIntentMetadata -> QueueItem -> TurnInputIntentMetadata` must preserve the model selection, permissions,
attachments/shared context and source association. A QueueItem is a protocol projection also read by the steer-execution path, so missing fields cannot be treated
as a pure display problem. In-place edits only change the body; reordering changes no content; automatic/manual steer keeps the original sourceCommandId.
For compatibility with old events, an item's existing fields may be kept, but the current Composer or mutable Session must not be read to fill in a new selection.
The new Plan state travels the same path, and false differs from missing. No Host queue or new scheduling/replay semantics is introduced.

When Core is busy, the Queue item stores the complete Submission:

```text
Queued Submission
├─ prompt
├─ attachments
├─ mode
└─ ModelSelection
```

On entering the Queue, the App may update App Recent; Session Selection and Active Model keep the current execution values. Only when the Queue item actually dequeues and starts a new Loop are Session Selection updated and the Model created.

Queue reordering does not change any Submission content. If the product later allows editing a queued item's model, the operation must directly modify that Queue item's ModelSelection and form a traceable explicit event.

## Guide and "Immediate"

Guide is the Core semantics of entering the current Agent Loop "immediately":

```text
Active Loop
├─ Session Selection A
└─ Active Model A
          +
Guide Submission B
          |
          | create Model B and complete admission
          v
Active Loop
├─ Context gains the Guide input
├─ Session Selection A -> B
└─ Active Model A -> B
```

Context injection, Session Selection update and Active Model switch form one acceptance result. When Model creation, Context injection or admission fails, no partial part is committed; the complete Submission moves to the plain Queue.

Already issued model requests continue to be completed by Model A, with Usage attributed to A. The switch happens at a Model Step boundary; later Steps and later automatic Compact use Model B.

"Immediate" can come from the current Composer or from an existing Queue item. Both cases use the Selection already stored in the target Submission, never reading the Composer's current selection at click time.

## App Recent and Session Selection

```text
App accepts a Submission
├─ start-now -> update App Recent
├─ queue     -> update App Recent
└─ Guide     -> update App Recent

Core starts executing a Submission
├─ start new Loop -> update Session Selection
└─ accept Guide   -> update Session Selection
```

These two moments solve different problems: App Recent serves the next new App Session; Session Selection serves the current Session's continued execution. A queued but not yet executed Submission does not change Session Selection early.

## Edit and Retry

Edit and Retry take an existing Submission as their source:

```text
Source Submission
├─ prompt X
└─ ModelSelection A
        |
        ├─ Edit  -> prompt Y + ModelSelection A
        └─ Retry -> prompt X + ModelSelection A
```

By default they inherit the source Selection, keeping the operation unaffected by the current Composer state. If the product adds a "retry with current selection", that command should explicitly provide a new ModelSelection and generate a new complete Submission.

## Acceptance Constraints

- A Submission's Selection is fixed when submitted at the Entry.
- start-now, Queue and Guide share the same Submission type.
- An App Recent update does not mean the Submission has started executing.
- Session Selection updates must stay consistent with execution acceptance.
- An Active Model switch does not modify the old Model, nor re-attribute already issued requests.
- On delivery failure the complete Submission is kept, leaving no intermediate result with partially updated state.
- The idle-time special start-now writes neither App Recent nor Session Selection, and does not enter the plain Queue.
