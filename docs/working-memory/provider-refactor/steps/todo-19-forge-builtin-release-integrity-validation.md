# 19 Spark Built-in Release integrity release gate

> Status: deprecated (no longer a standalone Todo)
>
> Date: 2026-08-25
>
> Source: Todo 18 design review; currently explicitly excluded from the first remote-sync version

> 2026-08-28 status addendum: phase B later passed
> `packages/provider-node/test/forge-builtin-integrity.test.ts` covers static/integration proofs over real Built-in files: duplicate members, full Model Config
> parsing, Registry assembly after access material completion, and the ban on saving API Keys; this does not mean this Todo is complete.
> The release command, release ownership, CI admission, mis-release/rollback and the client-side minimal gate remain undecided. This file is kept as a historical discussion record, not restored as a standalone execution item;
> if a release gate is ever truly needed, file a new Todo under the release process of that time.
> The Models API live catalog evidence tool is recorded separately in
> [`todo-45-models-api-publisher-evidence-tool.md`](./todo-45-models-api-publisher-evidence-tool.md)。

## 0. Task positioning

This Todo discusses who should prove the business integrity of Spark Built-in Provider Config and Model Config Rules, and how the release pipeline,
the shared validation implementation and the client runtime should split the work.

The current ruling: Todo 18 adds no client-specific Built-in business integrity validator, injecting no fake API Key, fake Account
`accessId` or fake Request Auth to simulate an executable Registry. The Todo 18 client only handles Release Envelope,
`schemaVersion`, `revision` and tolerant parsing by the existing Provider/Model Config Parser.

## 1. Questions left to discuss

- Whether the publisher must prove all Built-in Provider/Model static facts complete before generating a revision;
- How the release gate reuses the repo's official Domain Parser, avoiding three rule sets maintained by backend, CI and client;
- How the static integrity of API, Account and Request Auth Providers separates from executability after account/credential injection;
- Whether to provide a standalone `forge-builtin validate` release command or an equivalent CI entry;
- The responsibility and audit boundary of release check failures, mis-releases and emergency rollbacks;
- Whether the client needs any minimal business safety gate beyond tolerant parsing.

## 2. Boundary with Todo 18

Todo 18 keeps implementing:

- The two-layer Release Schema for Bundled, Remote and Environment Active Cache;
- revision selection, Environment-level refresh debounce, atomic persistence and Source refresh;
- Keeping the current Active Cache on unparseable, unsupported Schema, stale revision and disk failure.

Todo 18 does not implement:

- A new Built-in static integrity rule set;
- Judging whether a remote Release may publish from the current account or Personal Config;
- A release service, release audit or business integrity CI.

This Todo no longer enters the execution sequence, not blocking Todo 18's transport, cache and refresh capability.
