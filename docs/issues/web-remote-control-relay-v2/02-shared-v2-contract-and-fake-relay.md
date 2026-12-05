# 02 - Relay V2 Shared Contract and Fake Relay Test Fixture

**What to build:** Without changing any existing V1 behavior (the expand phase), provide both desktop and mobile ends with the Relay V2 shared contract: V2 relay message types with runtime validation, HTTP contract types for device register/list/delete and one-time tokens, QR URL build and parse supporting no `hash`, V2 heartbeat constants; plus an in-process fake relay V2 shared by both ends' tests. When done, either end can test the V2 handshake, heartbeat、错误码和 HTTP 失败编写并运行测试。

**Blocked by:** None — can start immediately.

**Status:** in-progress

**Parent:** [Web remote over Relay V2: phone connects to desktop after login](./01-relay-v2-login-pairing.md)

## Acceptance Criteria

- [x] Docs first: create the `docs/web-remote-control/relay-v2-pairing.md` skeleton, writing the V2 WebSocket message contract (`auth_init` has no `role`, `pair_status_query` has no `device_sid`, `client_ts` is Unix seconds), the HTTP contract (device register/list/delete, `role=device|terminal` one-time token) and the fake relay 的能力边界。
- [x] shared gains V2 inbound/outbound relay message types, HTTP request/response types and their runtime parse functions; parsing rejects invalid fields. V1 types and parsing stay untouched, all existing shared tests pass.
- [x] The QR URL builder supports the V2 form without `passHash`/`timestamp`; the parser accepts URLs with `sid`, `mid`, `name`, `app_version` all optional and no `hash`. V1 parse results with `hash` are unchanged.
- [x] Heartbeat constants gain a V2 group: base 5 seconds, jitter ±1 second, ACK deadline 15 seconds; V1 constants are kept.
- [x] Fake relay V2 fixture: in-process, it provides both HTTP handlers for device register/list/delete and token issuance, and a `/api/v1/remote/ws2?token=` WebSocket server. Tokens are one-time, bound to `role` and user; `auth_init` verifies device ownership, returning `AUTH_FAILED` for devices not belonging to this user; a new connection of the same role replaces the old one and sends it `KICKED`; `data` passes through between the paired sides, replacing `client_ts` 为 `server_ts`。
- [x] The fake relay is scriptable: `pair_status` of `auth_ack`/`pair_status_ack`, any error code (`AUTH_FAILED`/`WRONG_PARAM`/`KICKED`/`INTERNAL`/`DEVICE_OFFLINE`), server-initiated disconnect, HTTP 401/5xx/network errors; every received message and HTTP call is recorded for assertions. It serves both Node `ws` clients and browser WebSocket 兼容客户端。
- [x] The fake relay itself has tests proving the behavior above matches the V2 doc. The fixture lives where both desktop and mobile tests can import it; the concrete location is decided during implementation and written into `relay-v2-pairing.md`.
- [ ] `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed` and affected unit tests pass.

## Comments

2026-09-19: Feature implementation complete, verification gates still blocked by baseline/environment issues, status stays `in-progress`, uncommitted.

- Contract basis and fixture API: see [Relay V2 pairing contract](../../web-remote-control/relay-v2-pairing.md). shared's standalone V2 message/HTTP parsing, explicit V2 QR parsing, V2 heartbeat constants and the shared fake relay are implemented; V1 default behavior is kept.
- `pnpm typecheck`, `pnpm lint` (0 errors, 60 existing warnings) and `pnpm architecture:check --changed` pass; the final shared package and desktop/mobile existing transport regression is 133 files, 1,504 tests passed.
- The full `pnpm test:unit` implement requires was run: 1,914 files passed, 4 files failed, 2 files skipped; 17,943 tests passed. After targeted reruns, the CUA staging, TTFT timeout and teardown errors did not reappear; still failing are `e2eRuntimePaths.test.ts` (the existing `feedback-upload-privacy.test.ts:105` uses `/private/tmp`) and `storagePreparationProtocol.test.ts`（`@spark/adapters/storage` 导出的本地 dist 缺少源码已有的 `SqliteSessionStore.openStartup`）。相关源码相对任务开始基线无改动；未混入与本票无关的修复。
- code-review dual-axis review: Standards had no findings; the Spec finding about removed HTTP status/business code differences was fixed and closed after re-review. The full gate did not pass, so per the root rule the changes are kept and not auto-committed.
