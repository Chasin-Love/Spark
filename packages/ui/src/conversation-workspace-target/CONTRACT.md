# Conversation workspace target resolution

The module composes Root-provided operation ports to resolve the directory and identity of "working outside a project". The window tab store is the only owner of tabs; Registry / SourceManager is the only owner of remote connections and Source ownership; the resolver only reads facts and saves no copies.

Remotes cannot unbind a project, and a project-less target is rejected directly. Same path does not mean same device; Source resolution consumes only persisted aliases and does not guess on ambiguous results. workbenchTarget only resolves split-pane focus; final creation still goes to ProjectService for explicit project admission. Local keeps using the existing directory resolution ports. Callers use only the public entry and contract.

Fix rationale: the original resolution file lived in an unmanaged ui module and blocked pre-push. A separate app layer now carries port orchestration, and the contract uses a minimal read-only tab view, avoiding reverse dependencies on Root / Zustand.

This module does not change desktop continuous, phone replayable/shared-host, connection reuse, or persistence boundaries; concrete open behavior and retry semantics remain the injected ports' job.

The plugin create menu and controller reuse workbenchTarget to resolve the focused project; the settings menu only initiates the same create command, and the prefill is consumed after the target session is created, holding no second copy of project state.
