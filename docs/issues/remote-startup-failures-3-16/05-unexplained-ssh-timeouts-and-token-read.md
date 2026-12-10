# Unexplained SSH startup timeouts and ingress-token read failures

Status: needs-info

Belongs to: [01 triage record](01-source-server-startup-failure-triage.md) class A (7 SSH cases) and class G.

## Class A: 7 SSH timeouts

Tickets: ZCT-2112917698278555648, ZCT-2112435343789551616 (same user, same device, lasting over 1 day), ZCT-2112851845933568000, ZCT-2112848580579258368,
ZCT-2112590910155751424、ZCT-2112431540050116608、ZCT-2112389768754774016。

- Facts: none have log attachments; from `Starting Source Server` to timeout is 11-14s, equal to 3.16.2's 10s wait plus upfront overhead. The no-passwd fix does not apply to SSH (sshd login needs passwd/NSS).
- Candidates and coverage:
  - Slow machine cold start: a measured 0.3-core SSH container took 19.2s for Supervisor to be ready, and 3.16.2 reported a timeout. Covered by `46b6a998f2`.
  - A stale lock causing every startup to hit the lock: covered by `e9c1bc2e8b` (leftover old-format locks, see [06](06-legacy-lock-pid-reuse-after-upgrade.md)).
  - Core startup crash: cause unknown. After this fix, connection errors carry Core's fatal reason.
  - First startup migrating old data too slowly (Core runs `migrateApplicationStorage` before ready): no real 3.15 remote data set available, unverified.
- Why they cannot be told apart: 3.16.2's error carries no Core state, and the remote has no logs.
- Next step: ask the user to upgrade to a version with this fix and retry, or send back `cat ~/.spark/server/run/status.json` and `journalctl --user -u 'com.zhipu.forge.server.*' -n 50`.

## Class G: ingress-token read failure

Ticket: ZCT-2112503947329736704. After registration succeeded and status was ready, `ensureDaemon` read `~/.spark/server/run/ingress-token`
(`packages/server/src/source-server/transportAdapter.ts:418`) and reported `Command failed (code 1): cat: [redacted-path]`.

- Ruled out: shell startup output polluting `$HOME` resolution. The upload on the same connection used the same cached `$HOME` to resolve `~`, and both upload and unpack succeeded.
- Facts: the token is written atomically by Core (temp file + rename), and ready is only reported after the write; no code in the connection chain deletes it.
- Gap: client-side redaction wiped `cat`'s errno along with it, so "file missing" cannot be told apart from "no permission".
- Next step: ask the user to send back `ls -la ~/.spark/server/run` and `id`.

## Comments

- 2026-10-22: class A gained a sample with app logs, ZCT-2112975518018420736. The shape is "after two remote TCP unreachables (presumed whole-machine restarts), persistent timeouts of about 14-15s each"; slow machine ruled out; candidates narrowed to post-restart lock PID reuse and Core crash-loop. See [2026-10-22 batch triage](../remote-tickets-3-16-2-1022/01-ticket-triage.md) §A new sample.
- 2026-10-22: class G's second sample, ZCT-2112854001415753728. The mechanism is reproduced in a real systemd environment: the server root was deleted or replaced while the daemon ran, the old Supervisor wrote ready by path, and the token disappeared with the old directory. See [06 orphan Supervisor](../remote-tickets-3-16-2-1022/06-orphan-supervisor-after-server-root-replaced.md).
