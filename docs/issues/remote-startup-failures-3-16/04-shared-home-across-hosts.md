# Ingress token gets overwritten when multiple hosts share one home

Status: needs-info

Belongs to: [01 triage record](01-source-server-startup-failure-triage.md) class E.

## Symptom

ZCT-2112747431410888704, ZCT-2112410572815409152: after `Source Server registered with the remote OS user service manager`, it reports `Server info response is invalid`.

## Confirmed parts

- Failure shape: the `run/ingress-token` Desktop reads does not match the running Core; Core returns 200 with an anonymous body for `/api/server-info`, and
  Desktop validation fails.
- Repro: two containers mount the same home volume with separate PID namespaces; the second Supervisor judges the first's lock stale and takes over, and its Core overwrites the `ingress-token`.
  Under docker's shared kernel, unix sockets connect across containers, which differs from real cross-host; part of the `serve --daemon` return value was inferred from the code.

## High probability but unproven

ZCT-2112747431410888704's log shows the same user using the same workspace path on two cluster nodes: one succeeded first then kept failing minutes later, the other kept reporting a class F error.
No direct evidence that the two nodes share a home directory was obtained. ZCT-2112410572815409152 has no desktop log.

## Current design

- server root is designed for single-machine use: the lock does not record the host (`packages/spark-server-cli/src/runtime/lock.ts`), every Core startup overwrites the same `run/ingress-token`, and
  `status.json` and `control.sock` also live under the shared `run/`. The spec has no shared-home convention.
- This branch's lock process identity (boot_id + starttime) is also judged stale across hosts, behaving the same as before the fix.

## Decisions and material needed

- Product: whether to support multiple hosts sharing one home (for example per-host run directories or server roots).
- User: confirm whether the two hosts share a home directory (`df -h ~`, `mount | grep " $HOME "`).

## Comments

- 2026-10-26: the fix for a replaced server root ([06 orphan Supervisor](../remote-tickets-3-16-2-1022/06-orphan-supervisor-after-server-root-replaced.md)) makes the Supervisor stop Core and exit after its lock is taken over. With a shared home, both hosts judge the other's live lock stale; the taken-over side used to exit with 1, and both sides' `Restart=on-failure` restarted in turn and took each other over, stopping Core every 10-20 seconds (reproduced with a second user service in the same container using a separate PID namespace). Now when the lock changes owner it exits with 0, no more automatic cycling, and only the last starter remains. The two hosts still take each other over on connect or login; whether to support shared home is still a pending product decision. E2E: `conversation-session-remote-shared-root-peer-host-ssh` (`--systemd`).
