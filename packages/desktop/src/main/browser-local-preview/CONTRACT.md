# Built-in browser local preview

Serves only the built-in browser partition. main converts trusted host-initiated local HTML navigation into signed directory addresses;
the protocol handler verifies the signature on every resource request, checks the real path, and validates file identity with the opened handle (multi-link files are rejected); raw file requests are always rejected.

- The signing key lives only in the current main process and is never persisted; consistent with the existing behavior of clearing tabs on full exit.
- One directory, one origin; a directory signature cannot be used by a page to authorize another directory.
- All IO is async; the guest navigation sequence number prevents stale IO results from overwriting newer navigation.
- The startup entry is installed once; IPC only accepts navigation from the host main frame targeting its own browser guest.
- shared only provides the protocol name, platform port, and display URL decoding; decoding carries no authorization semantics.

Spec: [Local HTML preview](../../../../../docs/browser-use/local-html-preview.md).
