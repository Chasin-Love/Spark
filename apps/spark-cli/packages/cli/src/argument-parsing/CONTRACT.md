# CLI argument parsing

Registers the argument-parsing boundary of the existing `arguments.ts`. The original import path is kept; the contract directory only describes the interface and does not create a second parser.

- `parseGlobalArgs` strictly parses global options, and unknown options still raise an error; business validation of mode values stays with the caller.
- `extractDisallowedToolsArgs` extracts and normalizes tool-disable rules and returns the remaining arguments, without modifying the caller's array.
- `isProtocolServerInvocation` only decides whether this is a protocol-server entry; it does not start a process or modify configuration.
- This module holds no session, provider or tool-registry state, and does not change the startup policy of prompt, TUI or resume.

The policy covers exactly `arguments.ts`, this contract directory and the contract-test directory; other CLI entries keep their existing ownership.
