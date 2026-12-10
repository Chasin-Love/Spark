# workspace-plugin-declaration

The declaration digest and discovery admission of the project `plugins.dirs` directory plugins (spec: `docs/plugins/workspace-plugin-dir-trust.md`).

Invariants:

- The digest is determined only by the plugin root key together with the manifest, `hooks/hooks.json`, `.mcp.json`, the raw text of the Hook/MCP files the manifest references by path, and the raw text of the scripts inside the plugin that Hook commands point to (#41/R553);
  startup discovery, the live directory when a session is opened, and the trust write all call this module, so the three places get the same digest for the same plugin.
- At discovery time the digest is read from this discovery's material; if the material changes midway, discovery rebuilds as a whole, so the admitted declaration is the declaration parsed afterward.
- A project plugin that hits no trust record returns `pending`, the caller must force it disabled, and no component is parsed.
- This module only reads files, does not execute plugin code, and does not read or write trust records; trust records belong to the `workspace-plugin-trust` module.
