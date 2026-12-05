# CLI Memory Diagnostics and Crash Evidence

After the app-server is ready, call startCliMemoryDiagnostics, and call stop on exit.
This module exclusively owns the inspector and the diagnostic files; it only reads counters provided by the caller, and holds no sessions or body text.
No source map, script source, debug port, forced GC or full heap snapshot.

Sampling and writing to disk are single in-flight, and samples are dropped when busy. The allocation window, node count, projection stack and file size all have caps.
Across processes, one file budget is maintained only through the existing directory lock; lock contention does not queue, and failure does not propagate to the task.
The feedback archive re-does a safe projection per the sanitizeCliMemoryDiagnostic contract of shared.
Synchronous work time is measured at the adapter operation boundary, and business scheduling time before an asynchronous resume is not counted in the budget.
The first degradation reason, time and duration are kept with the bounded record; the old format stays compatible, and no exit sampling or flush barrier is added.

Host stderr evidence and the feedback archive are maintained jointly by this module: `createAgentStderrTail` only keeps redacted bounded text,
and a continuous stack cannot push out the fatal header; the stream listening and the drain contract of `AgentStderrCollector` stay unchanged.
Does not take over the exit, restart, process tree cleanup or task state of the ProcessManager.

For the full parameters and acceptance see docs/monitoring/memory-diagnostics-log.md.
