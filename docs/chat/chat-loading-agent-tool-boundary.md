# ChatLoading Running Turn Boundary

## Background

`ChatLoading` expresses that the main conversation's current turn is still executing. The assistant having already output body text, reasoning, plain tool, or Agent/SubAgent cards does not mean the turn has ended. As long as the last main turn is still running with no user-waiting or maintenance-state blocker, it shows immediately; new projection events only update this turn's content, never resetting or delaying the loading.

## State and timing

```text
latest main turn enters running
              |
              v
       blocker currently active?
              |
              +---- yes: AskUserQuestion / permission / compact / goalVerifier
              |                         |
              |                         +---- hide ChatLoading
              |                                      |
              |                                      +---- blocker resolved
              |                                                   |
              |                                                   +---- show immediately if still running
              |
              +---- no
                                        |
                                        +---- show ChatLoading immediately
              |
              v
 success / failure / cancelled / stopped
              |
              v
         hide ChatLoading
```

## Rules

- Only the last render turn is judged; leftover running rows in historical turns do not show `ChatLoading`.
- When a turn has a `turnHeader`, `turnHeader.state` is the authoritative running/terminal fact; an already-terminal header cannot be pushed back to running by leftover or late-running work rows in the same turn.
- Only for legacy projections missing `turnHeader` may running be derived from work rows as a fallback; tools/subagents with `backgrounded=true` are background-only work and do not join that fallback.
- `ChatLoading` visually renders only the loading animation, with no "thinking" or other visible copy; its accessibility name uses the generic "loading" semantics.
- When the last main turn is `running` with no blocker, `ChatLoading` shows immediately, without waiting out a quiet window.
- assistant text, reasoning, plain tools, Explore, Agent/SubAgent, and their descendant tools all do not end the loading; a new projection revision keeps the current loading visibility.
- `ChatLoading` hides while the current snapshot has a plain permission pending interaction, or a userInput pending interaction with `toolName="AskUserQuestion"`. The permission dialog/QA box already expresses "waiting for the user" and should not coexist with "thinking".
- `toolCall.status="pendingApproval"` is the row-level fallback for the window where the interaction projection is temporarily missing, recovering, or out of order; it also hides `ChatLoading`.
- After the interaction resolves, if the last main turn is still `running`, `ChatLoading` resumes immediately.
- `ChatLoading` hides whenever `control.activeWorks` contains `compact` or `goalVerifier`; both already have their own timeline/status feedback.
- `primaryTurn`, `foregroundSubagent`, `goalContinuation`, and `turnSteer` are not active-work blockers; when running, show immediately.
- `ChatLoading` hides after the main turn enters a terminal state: success, failure, cancel, or stop.
- `ChatLoading` does not show while a background task still runs but the main turn is already idle. Background tasks are expressed by the background control UI and must not hold the main chat area in loading forever.
- Plain assistant turns and structured background-result turns use the same running lifecycle rules.

## Layout and scroll timing

The running last turn can no longer host `ChatLoading` as an absolutely-positioned virtual row. Historical turns stay virtualized, and the last running turn renders as a live tail in the normal document flow:

```text
timeline scroll viewport
├─ virtual history spacer
│  └─ completed / historical turn（absolute + measured）
├─ running live tail（normal flow）
│  ├─ streaming assistant / tool rows
│  └─ ChatLoading reserved slot
└─ sticky composer dock
```

- When a projection revision arrives, the timeline's layout effect first performs one synchronous stick-to-bottom; but subtrees like Markdown and code blocks may finish their real measurement after the parent effect, so do not assume the revision commit already includes the final height.
- The live tail's `ResizeObserver` is the final anchor for real height changes: its callback both caches the height needed for the terminal switch and, while still `following=true`, sticks to the bottom synchronously again before paint. When the user has scrolled up, or an upward scroll has not yet been booked by a scroll event, it only caches the height without grabbing scroll control back.
- During eligible running, the reserved slot and the loading animation are visible in sync; a projection revision neither grows nor shrinks the slot height.
- After running ends, the turn returns to the historical virtual list; terminal states do not show `ChatLoading`.

## Decisions and pruning

| Candidate state                                                    | Decision                   | Rationale                                                  |
| ------------------------------------------------------------------ | -------------------------- | ---------------------------------------------------------- |
| running + primary/foreground subagent/goal continuation/turn steer | accepted (show immediately) | The current main turn is still advancing; loading follows the running fact directly |
| any projection revision arriving during running                    | accepted (keep current visibility) | A projection content update does not change the main turn's running fact |
| permission / AskUserQuestion / pendingApproval                     | pruned                     | The UI is waiting for user action, not expressing "thinking" |
| active work contains compact / goalVerifier                        | pruned                     | Dedicated maintenance/verification status feedback already exists |
| terminal turn or background-only work                              | pruned                     | The main turn has ended; background facts cannot sustain chat loading |
| desktop continuous / web remote replayable                         | accepted (same UI rule)    | Both consume the same V4 snapshot after their own delivery chain converges, without changing the recovery protocol |

## Multi-end boundary

This rule only changes the UI's display projection of a V4 turn's `isRunning`; it modifies no Spark Protocol, snapshot, stream mirror, queue, owner, or runtime state:

- Desktop still uses `desktop-continuous` direct realtime.
- Mobile remote still uses `web-remote-replayable` snapshot / gap recovery.
- Both ends consume the same turn running/terminal, `control.activeWorks`, and `pendingInteractions` projections, deciding whether to show `ChatLoading` directly from the current main-turn state and blockers after recovery.
- Background tools/subagents may keep updating via the background control UI, status panels, and standalone result turns; these updates must neither resurrect an already-terminal main turn to running nor restore the bottom `ChatLoading` because of them.
