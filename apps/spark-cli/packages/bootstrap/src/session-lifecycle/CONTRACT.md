# Session Lifecycle Owner

Exclusively owns the lifecycle and in-flight operations of a running instance. For the public interface see contract.ts; for the product semantics see the
[lifecycle spec](../../../../docs/design/v2/session-runtime-lifecycle.md).

The host provides existence reads, initialization, synchronous stop pre-checks, resource release and state observation. The module does not access the database,
network, timers or the protocol gateway. Each session is coordinated independently; a restart covers the whole close and recovery interval.
initialize/dispose are internal interfaces through which the assembly layer migrates the existing create, fork and release entries, and are not open to clients.
The caller keeps the operation lease, ensuring that the business commands after initialization completes are not preempted by capacity reclamation.

faulted isolates the current instance; later calls can neither initialize again nor blindly retry the release. A process rebuild is the exit of the upper layer.

The startup input carries an optional workspace, and the flight pins that context; the Host validation happens before the restart release.
The close Promise expresses real completion, and a wait timeout is managed by the caller. For the upgrade compatibility of state and interface see the main spec.

All internal initialization entries register the workspace; only the create entry uses create mode, which skips the recovery validation for records that do not yet exist persistently.
A joiner of an old context-less startup still verifies ownership after completion, and does not replace the validation with the shared result.
