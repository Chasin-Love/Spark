# On a slow remote, the first Provider Provisioning barrier has no deadline and the remote project stays unopenable for a long time

Status: ready-for-human

Belongs to: [01 triage record](01-ticket-triage.md). Ticket: ZCT-2112962014687047680. Line numbers follow `v3.16.2`.

## Symptom

After a macOS user auto-updated from 3.15.3 to 3.16.2, the SSH remote project "would not open". The logs show: the first install reported `Timed out waiting for Server ready` after 13 minutes; the following first Provisionings took 171s and 80s, one failed at 95s when the connection closed mid-sync, and the last ran past 250s unfinished; meanwhile 32 opens were immediately rejected by Main ("no available renderer attachment for the remote workspace route").

## Confirmed: immediate rejection (bug, fixed in 3.16.3)

```text
First request: route register → provisioning register → initialSync.then(attachRendererPort)
         (main/desktopRemoteSessions.ts:572-581; the coordinator has no deadline, the first failure throws)
Later joins: waitForJoinedRouteReady → waitForRendererAttachmentReady (:399)
         neither pending nor attachment → :406-410 immediate reject   ← first error point
```

- Logs: the attachment became ready 34-59ms after sync completion; every rejection happened before the corresponding first sync completed.
- Probe: the fix-line unit tests pass as-is; swapping only the Main file back to the v3.16.2 version fails 2 cases, with errors matching the user logs.
- Fix: `f47988d70e` (join now waits on the same first-connect result, succeeding and failing with the initiator).

## Design questions (need a product decision)

The first sync is a release barrier with no deadline and no progress, and a failure tears down the whole session. The [Provisioning](../../remote/provider-provisioning.md) spec explicitly says "no retry, no timeout release". On this remote, even the fixed join still waits 80-250s+, and one connection drop still fails everything together. To decide:

1. Whether the first Provisioning gets a deadline and retries.
2. Whether to show sync progress.
3. Whether a mid-way disconnect should fail all concurrent opens.

## Insufficient evidence: why the remote is extremely slow

- The remote home sits on a network mount path (`/media/<fs>/<user>`, inferred to be a network filesystem); remote `readTree` p50 is 16-19s (about 0.1s for a LAN user), `prepareSession` 7-32s; a batch of RPCs returns together, consistent with the remote event loop being occupied by synchronous work.
- Amplification paths: `project/index.ts:281-306` calls `resolveWorkspace` once per path for N paths after every read; `host/index.ts:3880-3916` builds a new resolver every time; the remote workspace alias repo opens synchronous SQLite every time. `a13711c127` (register identity only once per connection) can lower the load but is unverified on a slow filesystem.
- Candidates: network filesystem × synchronous SQLite × continuous sidebar refresh; restricted remote egress; low container CPU/IO quota.

## Risks

`9c555e6784` / `b7d49b4904` / `617231508b` added a 30s deadline to directory opening. This remote's RPCs often take 15-38s, so "slow" may be misreported as "directory unresponsive". Needs verification on a slow-filesystem harness.

## To collect

Remote `df -hT ~; findmnt -T ~`, `nproc; uptime; cat /sys/fs/cgroup/cpu.max`, a metadata-latency loop test, the time for the remote to reach the Spark service domain (`time curl -sS -o /dev/null <service address>`); how the `localhost` port forward is established; the connection panel install logs and screenshots.

## Diagnostic suggestions

Remote RPC timing and per-stage Provisioning timing go into the feedback bundle; the install record logs per-stage timing; renderer navigation failures get logged through `logger.ts` (this time the renderer recorded no navigation failure).
