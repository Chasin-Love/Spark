# Follow-up Task: Host tasks-index Initialization Observability

> Latest scope: merged into [Todo 145: prepare the database uniformly before entering Spark](./todo-145-global-database-startup-loading.md), no longer deferred separately. The following is the previous round's scope record; the timing of Repo construction versus actual open/migration must be re-checked against the new TODO.

Status: pending its own design; not part of Todo 144's session-store hotfix.

2026-09-14: after discussing the change size, the user confirmed completing the session-store scope first.
Host-side Repos synchronously open or migrate tasks-index.sqlite before services are published, when the session-store status service is not yet available.
The status provider, database execution thread, admission order of dependent services, background scheduler/bot startup and failure-retry boundaries must all be designed before implementation.

- [ ] Map out the initialization and migration timing of AutomationRepo, OffPeakTaskRepo and TaskIndexRepo.
- [ ] Decide between a migration Worker and delayed service initialization; Main keeps its scheduling/passthrough role.
- [ ] SQLite stays the sole migration coordinator for a given physical database; do not add another Host migration lock.
- [ ] The pre-publish phase must be observable; Repo-dependent business can only open after the transaction commits.
- [ ] Verify multi-window, remote Host, mobile shared-host, crash/reconnect and failure recovery.

The session store and the task index are different files; their locks and completion states must not be mixed.
