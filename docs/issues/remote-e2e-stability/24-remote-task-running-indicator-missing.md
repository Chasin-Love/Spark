# Remote session is generating, but the sidebar task row has no running indicator

Status: ready-for-human

Business baseline `d31e735905cf744e75a0a93548a80acabe871ae5`, patch 08.
Batch `r3-server-20261011143037600-31012b`'s `p0-main` failed at 150.8 seconds.

The original replay used a fixed 1200ms response, which could miss the running state. This time it changed to an explicit gate: after B's first reply segment outputs,
the end frame waits for the sidebar assertion to complete before releasing. During the 30-second wait, the task row state stayed
`exists=true, inProject=true, active=true, error=false, running=false`。
In the failure recording, the main area shows "working 31 seconds", the generating indicator and the stop button, yet row B has no running indicator.
So this run rules out early response completion, a missing task row, or wrong attribution.

```text
B first segment output → replay gate blocks ending → main area keeps working
  → B sidebar row active, no error → no running icon within 30 seconds
```

The current row uses `deriveTaskLeadingIndicator` to decide the loading icon. The projection of remote TaskActivity to the project row needs checking;
the single root cause is not yet pinned to a specific subscription or cache. Business code unchanged.
The test keeps the final failure, but defers this non-routing-precondition display difference to the end summary, so A/B four-round history isolation and telemetry keep being verified;
row attribution, active or error-state anomalies still stop immediately. The current batch's second half has not arrived yet; follow-up re-verification is listed separately.

Patch 09, batch `r3-server-20261011150809016-2aeaba`, finished the four rounds and telemetry, ultimately FAILing because two B rows' running indicators
were missing (209.1 seconds). A/B each had 2 agent_step and 2 message_completion entries; remote attribution and
their history isolation assertions all passed; B's first-run and continue-run observations were both active=true, running=false.

Evidence: the above batch's `p0-main` run logs and failure recording; the focused tests of the four real HTTP replay gates passed.
