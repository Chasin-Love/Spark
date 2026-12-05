# Resource manager

The Host's \`processResourceSampler\` reads the local process table, splitting base services, task processes, and plugins by nearest known ancestor.
Main merges Electron metrics with Host reports, and the UI shows the same snapshot through the injected query/start-stop interface.

- An Agent root belongs to base services; non-plugin descendants belong to task processes; known MCP roots and their descendants stay classified as plugins.
- Classification only affects grouping; the Spark total includes all processes, each PID counted once.
- The UI does not start Agents, query the OS process table, or infer ownership by command name or task/session.
- Sampling start/stop, cancel, and late results remain the existing Main/Host chain's job.
- The resource manager is offered only on Desktop and does not change business message delivery for remote or phone.

Full criteria and acceptance: [Resource manager spec](../../../../docs/electron/resource-manager.md).
