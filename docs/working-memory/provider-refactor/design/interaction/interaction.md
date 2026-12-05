# How Model Selection Enters an Execution

The model selection in the input box expresses the user intent for the next submission. After the message is submitted, this selection is fixed with the Submission; when the Submission starts executing, the Session records the Selection that later continuation uses, and the Agent Loop creates and holds the Model that actually sends requests.

```text
Composer Selection
        |
        | submit
        v
Submission ModelSelection
        |
        | start Agent Loop
        v
Session Selection
        |
        | ModelFactory（Registry lookup / validate）
        v
Active Model
```

This chain separates "what to use next" from "what is running now". The model selector always serves the next submission, and the running model is expressed by independent execution state.

## The Normal Path of a Message

Suppose the Session last used model A, the user selects model B in the input box, and sends a message:

```text
Session Selection = A
Active Model = A

user selects B in the Composer
        |
        v
submit prompt + ModelSelection B
        |
        v
Core receives the complete Submission
        |
        v
start a new Agent Loop
├─ Session Selection: A -> B
├─ Registry creates Model B from B
└─ Active Model = B
        |
        v
model requests of this Loop use Model B
```

Provider Config or Registry changing while the Loop runs does not modify the already created Model. The next Model creation re-reads the current Registry, so the new config takes effect from the next execution segment.

## Three Core States

| State              | What it expresses              | Owner             | Lifecycle                           |
| ------------------ | ---------------------------- | ----------------- | ------------------------------------- |
| Composer Selection | which model the next submission wants to use | the Composer of the Entry | editable before submission |
| Session Selection  | which model the Session continues with | Session Store     | updated when a submission starts executing or a Guide is received |
| Active Model       | the model the current Loop actually calls | Agent Loop        | held inside the Loop; Guide may switch at a Step boundary |

Draft is the persistence carrier of Composer state. Workspace App Recent and Host `preferredSelection` only provide the
initial Selection for the Composer and take no part in the current model request; `preferredSelection` already contains the atomic resolution of Configured Default and
Fallback Policy by the Host.

```text
Draft / workspace Recent / Host preferred
                 |
                 | initialize
                 v
        Composer Selection
                 |
                 | submit
                 v
       Submission Selection
                 |
                 | accepted for execution
                 v
         Session Selection
                 |
                 | create
                 v
            Active Model
```

For the persistence scope of each state and the App, TUI, Prompt CLI initialization rules, see [`selection-state.md`](./selection-state.md).

## The Receive Method Decides the Update Time

The same Submission can start immediately, enter the Queue, or enter the current Loop as a Guide. The Selection always belongs to the Submission; the receive method only changes when it becomes Session and execution state.

```text
CoreSubmission B
├─ start now
│  └─ start Loop B; Session Selection and Active Model update to B
│
├─ queue
│  └─ save B completely; Session and Model update when it actually dequeues and starts
│
└─ Guide / immediate
   └─ after the current Loop receives it, Session updates to B, and later Model Steps use Model B
```

The diagram above describes an ordinary user Submission. An off-peak task is a special `start-now`: the Submission still carries a standard
`ModelSelection`, but the execution context makes clear it only acts on this Loop. Core uses the same Registry and ModelFactory
to create the off-peak Model, without writing App Recent, changing Session Selection or entering the ordinary Queue; when Core is busy it rejects directly.

Taking the App as an example, the state changes:

| Event | App Recent | Session Selection | Active Model |
| --------------------------------------- | ---------- | ----------------- | -------------------------------------- |
| Loop A is executing, user selects B in the Composer | A          | A                 | A                                      |
| Submission B is received and enters the Queue | B          | A                 | A                                      |
| B in the Queue starts executing | B          | B                 | B                                      |
| Guide C is received by the current Loop | C          | C                 | the current request keeps the original Model, later Steps use C |

App Recent updates when the App confirms the Submission is received as start-now, queue or Guide. Session Selection updates when the Submission actually starts a Loop or is received by the current Loop as a Guide. Prompt CLI and TUI do not read or write App Recent.

For the complete timing of Queue, Guide and derived submissions, see [`submission-delivery.md`](./submission-delivery.md).

## Initial Selection of the Composer

When a Composer is created or restored, the Entry takes the initial value from the state it is entitled to use:

| Scenario | Initialization order |
| ----------------------- | ----------------------------------------------------------------------- |
| App new Session          | Draft → workspace App Recent still selectable in the current Host View → Host preferred |
| TUI new Session          | Draft → domain preferred                                                |
| App / TUI restored Session  | Draft → Session Selection                                            |
| Prompt CLI new Session   | explicit model parameter → domain preferred                          |
| Prompt CLI restored Session | explicit model parameter → Session Selection                        |

Initialization only happens when a Composer is created or restored. While the Composer lives, the in-memory state being edited is authoritative; a Provider Registry update may mark the current selection unavailable, but never silently replaces an unsubmitted user selection.

## Queue and Guide

A Queue item saves the complete Submission, including the ModelSelection already fixed at that time. Reordering the Queue does not change the Selection; clicking "now" also uses the own Selection of the Queue item, never reading the value in the Composer at that moment.

Guide and the product "now" share the same Core semantics. After a Guide is received, Context injection, Session Selection update and Active Model switch form one atomic change. Requests already sent keep completing on the old Model; from the next Model Step on, the new Model is used. When creating the new Model or the injection fails, the complete Submission stays as an ordinary Queue item.

## Edit, Retry and Runtime Display

Edit and Retry derive from an existing Submission and inherit the ModelSelection of the source Submission by default. They never read the current Composer Selection; if the product later supports "retry with the current model", the new Submission must explicitly carry the new Selection.

The model selector keeps showing the Selection of the next submission. The current execution model, off-peak task model and Guide switch results belong to runtime state and may be shown in execution details or a dedicated banner, never written back into the model selector to simulate runtime state.

## Stable Constraints

- prompt, attachments, mode and ModelSelection are received as one Submission.
- Queue and Guide use the Selection already fixed in the Submission.
- The Session only persists ModelSelection, not the Model.
- Usage, Trace and error attribution read the Model that actually sent the request.
- Composer Selection, Session Selection and Active Model each have independent write events and never act as projections of each other.
- An off-peak task still carries only one standard ModelSelection; Request Auth, Ticket, attribution info and Subagent override
  belong to the execution context, see [`../execution/execution.md`](../execution/execution.md). They do not form a second
  Execution Model, Selection or temporary Provider static config.

## Sub-documents

- [`selection-state.md`](./selection-state.md) explains the ownership, memory and persistence carriers of Selection state, and the initialization rules of each Entry.
- [`submission-delivery.md`](./submission-delivery.md) explains the receive and state-update timing of CoreSubmission, start-now, Queue, Guide, Edit and Retry.
