# CUA authority verdict dedup audit

Status: implementation contract

## Goal

Audit the whole official CUA verdict chain, from producer identity/foreground verification to consumer media projection;
remove duplicate state that would let a weaker mirror override an authoritative result, downgrade a concrete conflict into a success, or has no reader at all;
while keeping the TOCTOU re-checks across async boundaries and the independent invariants each layer owns.

## Verdict principles

```text
same fact, same point in time
  authoritative source has already concluded
    └─ cache / mirror / weaker source must not re-deny or re-allow

across await / native dispatch / hook / provider projection
  system state may already have changed
    └─ the new-point-in-time re-check stays (TOCTOU gate)

different invariants
  identity / focus / raster bytes / adjacency / budget
    └─ each is kept; they must not be merged just because all are "check failures"
```

This round's concrete authority map:

```text
producer direct applicationInfo(pid)
  ├─ exact result ───────────────> PID identity authority
  ├─ absent/error ───────────────> exact listApplications(pid) availability fallback
  └─ concrete conflicting PID ──> fail closed (never whitewashed by a list)

producer activateAppFrameSurface
  ├─ LiveFrontmostPid + exact focus ──> activation transaction authority
  └─ later captureApp exact surface ──> later TOCTOU identity/focus check (kept)

consumer official MCP authority
  └─ modelContentProtection=official_cua_frame_v1 ──> the sole Host protection switch

consumer provider projection
  image immediately followed by image_ref ──> one deliverable coordinate pair
  orphan image_ref / unrelated image ───────> whole result unavailable
```

## Accepted cases and pruning

| Case         | Input                                                                               | Expected                                                  | Evidence                   |
| ------------ | ----------------------------------------------------------------------------------- | --------------------------------------------------------- | -------------------------- |
| CUA-AUTH-01  | direct PID lookup returns a concrete different PID while the list contains the requested PID | reject immediately; no launch, no activate     | producer unit              |
| CUA-AUTH-02  | direct PID lookup missing or temporarily throwing, with a unique requested PID in the list | allow the exact PID fallback                | producer unit              |
| CUA-AUTH-03  | native surface activation has proven WindowServer foreground, but the later app-list active mirror lags behind | never override the native success | producer unit + live macOS |
| CUA-AUTH-04  | native success missing/mismatching the foreground PID                               | fail closed                                               | producer unit              |
| CUA-AUTH-05  | the exact surface is replaced or unfocused after activation                         | later TOCTOU gate fail closed                             | producer unit              |
| CUA-MEDIA-01 | deliverable image directly adjacent to image_ref                                    | keep the atomic pair and its order                        | adapter unit               |
| CUA-MEDIA-02 | blank/arbitrary block between image and image_ref                                   | make the whole result an error, never exposing frame_id   | adapter unit               |
| CUA-MEDIA-03 | a deliverable unrelated image in the result plus an orphan image_ref                | the unrelated image cannot authorize the orphan; make the whole result an error | adapter unit |
| CUA-HOST-01  | authority-verified official CUA registration                                        | only set `modelContentProtection`; no parallel preserve flag exists | core unit + typecheck |

Pruning conclusions:

- No new conversation session state combinations; the change does not touch desktop continuous, mobile
  replayable, owner/lease, queue, or workspace identity.
- The Windows/Linux activation live postcondition is an independent fact per platform, not derived from macOS
  native surface authority; this round only runs static/unit regressions and does not claim live platform passes.
- The executor's final attestation after the hook, the frontmost re-check before global keyboard dispatch / between stepped dispatches,
  and the exact surface capture after activation all cross mutable points in time and are explicitly kept.
- The media bridge's inbound integrity and the adapter's provider deliverability are different invariants and are explicitly kept;
  the adapter only tightens "every reference must be directly adjacent to its own raster" and never guesses authority from tool names.

## Acceptance

- First make the negative cases above fail on the old implementation, then do the minimal fix;
- targeted producer/consumer tests all green;
- full producer tests, consumer typecheck, lint, and affected unit tests all green;
- the macOS real model covers at least one observe, file panel activation/upload, and follow-up input;
- the MR stays Draft until the audit completes, then review/gate rerun before returning to Ready.
