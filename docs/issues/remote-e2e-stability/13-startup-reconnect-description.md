# Auto-reconnect Setting Still Describes the Canceled 7-Day Filter

Status: ready-for-human

Product baseline `d31e735905cf744e75a0a93548a80acabe871ae5`.
Batch `r3-server-20261011105317614-4a6780`'s `version-optional` run log actually read this settings page note:
"启动时静默重连最近 7 天内在线过的设备" ("Silently reconnect devices that were online in the last 7 days at startup"). This is visible settings copy, not an expected string in a test fixture.

The [current recovery contract](../../remote/desktop-remote-session-renderer-reattach.md) states: all saved connections are sorted by last online time,
each tried once, with no more 7-day filter; the global off switch and the requirement of silently obtainable credentials remain.
The settings note would therefore make users think devices older than 7 days will not auto-connect.

The note should describe the current scope and ordering rule, with both Chinese and English checked. Earlier R3 main specs and the case catalog still have 7-day entries;
they should sync to the current recovery contract above, rather than reverting product logic to the old filter. This round only records; no product copy or logic changed.

This item is an independent copy inconsistency; `version-optional`'s actual failure is the update prompt not appearing on first read,
and this record cannot substitute for continued triage and re-verification of that failure.

Supplementary live evidence: batch `r3-server-20261011125749338-152f05`'s `recov/recovery-guards.json`
records Source.lastOnlineAt set about 8 days back, and the cold start got a new remoteSessionId, hostCount=1,
dialogShown=false, proving the connection was not actually excluded by 7 days. That case's later manual restore failed;
this record cites only the reached cold-start stage and does not mark the whole case PASS.
