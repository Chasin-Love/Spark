# Plugin install interaction

The shared protocol defines official identity, card display fields, and enable scope. Desktop and phone only show cards and submit install or skip; the first valid answer, persistence writes, and tool results belong to the CLI. Connections that do not support cards can only read the compatible session projection.

The plugin auto-recommend switch reuses app settings and runtime preference sync, default off; the settings row only commits a preference and holds no separate business state. When off, the next conversation input is not exposed to the search and recommend tools, and even an explicit request cannot call them; manual install on the settings page and confirming already-shown cards are unaffected.

Translation tables are bounded by the same trimmer on directory read and interaction publish for entry count, key and text length, and serialized bytes; protocol validation rejects over-limit payloads. All UI languages and default text are kept, with events and snapshots sharing the trimmed fields.

New installs default to \`action=install, scope=workspace\`: the card explicitly authorizes installing and enabling in the current workspace. Package install still reuses the user store; an existing disabled plugin is only enabled for the current workspace. Historical user cards keep their original semantics, the CLI re-validates scope, and the confirmation scope cannot silently widen.

[Behavior spec](../../../../docs/plugins/agent-plugin-discovery.md)
