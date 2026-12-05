# Plugin Discovery

Responsible for the identity and field validation of the plugin manifest. The plugin discovery at startup and the MCP config loading both call the same parse function, so the same manifest is accepted or rejected the same way in both places; MCP file watching does not own the plugin parsing rules. File reading and diagnostics belong to the caller, and the candidate priority and enable/disable are still decided by the caller's config.
