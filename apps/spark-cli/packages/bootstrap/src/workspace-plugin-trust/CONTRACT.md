# workspace-plugin-trust

The user-domain trust record of the project `plugins.dirs` directory plugins (spec: `docs/plugins/workspace-plugin-dir-trust.md`).

Invariants:

- The record is stored only at `security/workspace-plugin-trust-v1.json` under the target Host's user storage root; a project file cannot rewrite the storage root,
  and a same-named file in the repo is not read.
- The record key is the Trust identity (the same resolver as Hook trust) + the plugin root relative path + the declaration digest; admission happens only when all three hit exactly.
- A trust write re-validates the current declaration under the file lock; when the storage is corrupted, the write is rejected instead of overwriting.
- This module does not execute plugin code and does not change the project config; the admission judgment is completed in plugin discovery according to the record this module provides.
