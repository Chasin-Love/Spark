# Conversation Session Docker Automation Plan

This doc defines how the V4 conversation formal E2E enters Docker automation. Run records of the historical legacy suite serve only as background and no longer represent the admission status of the current V4 preset.

## Goals

- Let cases that have the current V4 formal contract and Docker `replay-isolated` evidence run with one command inside the `Dockerfile.desktop-e2e` container.
- Keep the default container smoke light for now, avoiding expanding the default gate duration and instability surface all at once.
- From now on only specs that both pass the local default path and pass Docker `replay-isolated` may join the Docker conversation suite.

## Docker Presets

The ordinary suite is named `conversation-session-verified` and covers only V4 direct-root formal specs that have obtained green Docker `replay-isolated` evidence on the current code and fixtures.

As of 2026-08-10, `conversation-session-verified` is currently empty, and when invoked the script fails explicitly and prompts for single-spec admission first, instead of silently running an empty set or a wrong old path. Assistant Preview Cards has completed manual review, formal promotion and local replay, but its single-spec Docker attempt failed on a Docker Hub token request `EOF` while resolving the `docker/dockerfile:1.7` image config and has not yet entered WDIO `replay-isolated` execution, so it cannot be registered as verified.

CDD01 has been migrated into the formal path, but the single-spec Docker `replay-isolated` run
`packages/desktop/.e2e-artifacts/desktop-e2e-20260810-122428-44907/summary.md` is `0/1 failed`:
a race between copying `.spark/v2` and the atomic write of `setting.json`, with the transiently vanishing `setting.json.lock`, caused
`ENOENT`. This failure has entered WDIO, is not an infrastructure block and not green admission evidence, so it cannot be registered as verified.

On 2026-08-11 after fixing the copy filter the same single spec was run again,
`packages/desktop/.e2e-artifacts/desktop-e2e-20260811-080633-76555/summary.md` is `1/1 passed`,
confirming that the lock/temp files of the atomic `setting.json` write no longer block migration. This artifact currently only proves
`replay-isolated` passes; until manual review and the formal admission apply are done, it is still not written into
`conversation-session-verified` preset。

The historical `conversation-session-admission`, `conversation-session-needs-docker-fix` and `conversation-session-tool-cross-product` presets have been deleted. To locate a case, uniformly use `E2E_SPEC` to specify a direct-root spec; only after obtaining green evidence may `e2e:docker:admit` register it into the verified set.

| Spec | Migration status |
| ---- | -------- |
| `./test/e2e/conversation-session/workflows/conversation-session-dynamic-workflow-gray-always-on-amend.test.ts` | verified |
| `./test/e2e/conversation-session/workflows/conversation-session-dynamic-workflow-gray-always-on-artifacts.test.ts` | verified |
| `./test/e2e/conversation-session/workflows/conversation-session-dynamic-workflow-gray-always-on-compile.test.ts` | verified |
| `./test/e2e/conversation-session/workflows/conversation-session-dynamic-workflow-gray-always-on-confirm.test.ts` | verified |
| `./test/e2e/conversation-session/workflows/conversation-session-dynamic-workflow-gray-always-on-cross-session.test.ts` | verified |
| `./test/e2e/conversation-session/workflows/conversation-session-dynamic-workflow-gray-always-on-english-dark.test.ts` | verified |
| `./test/e2e/conversation-session/workflows/conversation-session-dynamic-workflow-gray-always-on-lookup.test.ts` | verified |
| `./test/e2e/conversation-session/workflows/conversation-session-dynamic-workflow-gray-always-on-notify.test.ts` | verified |
| `./test/e2e/conversation-session/workflows/conversation-session-dynamic-workflow-gray-always-on-overflow.test.ts` | verified |
| `./test/e2e/conversation-session/workflows/conversation-session-dynamic-workflow-gray-always-on-questions.test.ts` | verified |
| `./test/e2e/conversation-session/workflows/conversation-session-dynamic-workflow-gray-always-on-restart.test.ts` | verified |
| `./test/e2e/conversation-session/workflows/conversation-session-dynamic-workflow-gray-always-on-resume.test.ts` | verified |
| `./test/e2e/conversation-session/workflows/conversation-session-dynamic-workflow-gray-always-on-run-pane-details.test.ts` | verified |
| `./test/e2e/conversation-session/workflows/conversation-session-dynamic-workflow-gray-always-on-run-permissions.test.ts` | verified |
| `./test/e2e/conversation-session/workflows/conversation-session-dynamic-workflow-gray-always-on-run.test.ts` | verified |
| `./test/e2e/conversation-session/workflows/conversation-session-dynamic-workflow-gray-always-on-save-from-chat.test.ts` | verified |
| `./test/e2e/conversation-session/workflows/conversation-session-dynamic-workflow-gray-always-on-save-window.test.ts` | verified |
| `./test/e2e/conversation-session/workflows/conversation-session-dynamic-workflow-gray-always-on-snippet.test.ts` | verified |
| `./test/e2e/conversation-session/workflows/conversation-session-dynamic-workflow-gray-always-on-stop.test.ts` | verified |
| `./test/e2e/conversation-session/workflows/conversation-session-dynamic-workflow-gray-always-on-transcript.test.ts` | verified |
| `./test/e2e/conversation-session/workflows/conversation-session-dynamic-workflow-gray-always-on-user-choice.test.ts` | verified |
| `./test/e2e/conversation-session/workflows/conversation-session-dynamic-workflow-gray-always-on.test.ts` | verified |
| `./test/e2e/conversation-session/workflows/conversation-session-dynamic-workflow-gray-disabled.test.ts` | verified |
| `./test/e2e/conversation-session/workflows/conversation-session-dynamic-workflow-gray-on-demand.test.ts` | verified |
| `./test/e2e/conversation-session/workflows/conversation-session-dynamic-workflow-holes.test.ts` | verified |
<!-- conversation-session-verified-table-end -->

Entry points:

```bash
pnpm run test:e2e:container:conversation
```

are respectively equivalent to:

```bash
E2E_SPEC_PRESET=conversation-session-verified pnpm run test:e2e:container
```

## Suite Batch Run Strategy

`conversation-session-verified` can serve as a batch regression entry only after at least one V4 formal case completes Docker admission. The script passes the specs in the suite as a comma-separated `SPARK_E2E_SPEC` to the same WDIO run, reusing the same image, the same container start and the same desktop app / agent server build.

Single-spec Docker runs are used only for admission proof and failure location:

- Before a new case enters the suite, first run `replay-isolated` on its own to confirm its own fixture, file system and
  Docker environment are all closed loop.
- Once in the suite, regular CI and batch verification run `pnpm run test:e2e:container:conversation`.
- Only cases with real capture, fault injection, performance/timing sensitivity, global config pollution or needing a special network/file system
  are split out into an independent preset or independent Docker run.

## Single-Case Admission

A new formal spec does not directly change the preset. First prove with a single spec under Docker offline replay:

```bash
E2E_SPEC=./test/e2e/conversation-session/<case>.test.ts \
  pnpm run test:e2e:container
```

Do not set `SKIP_IMAGE_BUILD=1` for a new spec's first admission: the Docker image copies the current working tree, and when the old image
has no new spec or new fixture, WDIO reports `pattern ... did not match any file`. Once the same
image already contains that spec, later reruns may use `SKIP_IMAGE_BUILD=1` to speed up.

After passing, register it into `conversation-session-verified`:

```bash
pnpm --filter @spark/desktop e2e:docker:admit -- \
  --spec ./test/e2e/conversation-session/<case>.test.ts \
  --verified \
  --artifact packages/desktop/.e2e-artifacts/<run-id> \
  --apply
```

`e2e:docker:admit` syncs `scripts/test-desktop-e2e-container.sh` and this doc's suite table.
It accepts only specs under the formal path; `manual-review/pending` is still forbidden from entering the Docker preset directly.
Table admission is verified by column structure and end marker, and does not depend on the number of dashes in the separator line or blank lines before the marker.
A newly added verified row must be contiguous with the header and existing rows, and must not be split into out-of-table text by blank lines produced by formatting;
writing preserves the doc's LF/CRLF line endings, and registering the same spec again adds no row.

## Historical Run Records (Invalidated Legacy Path)

The following records happened before the V4 formal directory reorganization and prove the Docker behavior of the files and fixtures of that time. The related specs were later moved to `manual-review/pending`, so these results cannot be registered as verified evidence for the current V4 direct-root formal, and cannot be restored as a preset path.

On 2026-06-24 on `staging`, ran `pnpm run test:e2e:container:conversation`, artifact directory:
`packages/desktop/.e2e-artifacts/desktop-e2e-20260624-103921-58999`。

This run completed the 13 conversation-session specs of that time under Docker `replay-isolated`:
8 passed and 5 failed. The failed items were then moved into the now-deleted `needs-docker-fix` preset, and the 8 passed items then entered the old green preset; neither is the current V4 verified set.

On 2026-06-24 on `staging`, ran
`SKIP_IMAGE_BUILD=1 SKIP_DRIVER_PREFETCH=1 pnpm run test:e2e:container:conversation`，
Artifact directory: `packages/desktop/.e2e-artifacts/desktop-e2e-20260624-105312-79607`.

This run completed 8 green specs under Docker `replay-isolated`: 8 passed, 0 failed,
total time 3 minutes 35 seconds.

On 2026-06-24 on `staging`, ran
`E2E_SPEC=./test/e2e/conversation-session/execution/conversation-session-running-actions.test.ts pnpm run test:e2e:container`，
Artifact directory: `packages/desktop/.e2e-artifacts/desktop-e2e-20260624-110228-90545`.

After rebuilding the Docker image with the current working tree this time, the single spec `conversation-session-running-actions`
passed under Docker `replay-isolated`: 1 passed, 0 failed, WDIO time 19 seconds.

On 2026-06-24 on `staging`, ran
`SKIP_IMAGE_BUILD=1 SKIP_DRIVER_PREFETCH=1 pnpm run test:e2e:container:conversation`，
Artifact directory: `packages/desktop/.e2e-artifacts/desktop-e2e-20260624-110705-92301`.

This run completed 9 green specs under Docker `replay-isolated`, including the newly added
`conversation-session-running-actions`: 9 passed, 0 failed, WDIO total time 3 minutes 54 seconds.

On 2026-07-09 on `feat/markdown-table-inline-scroll`, ran
`E2E_SPEC=./test/e2e/conversation-session/presentation/conversation-session-markdown-table-enhanced-scroll.test.ts pnpm run test:e2e:container`。

This Docker admission did not enter the WDIO replay: during the image build stage `apt-get install` kept returning when fetching several Debian packages from `deb.debian.org`
`400 Bad Request [IP: 198.18.0.158 80]`, and the build failed at
the system dependency install layer of `Dockerfile.desktop-e2e` with exit code 100. This result cannot serve as the Docker replay conclusion of
`conversation-session-markdown-table-enhanced-scroll`; the case has currently completed the
formal path, local default replay, case-local fixture replay and `e2e:fixture:check`.

On 2026-07-09 this case did not obtain Docker admission. `verified-local-docker-skipped` only means the formal path and local replay were promoted at that time and does not mean Docker `replay-isolated` was verified; to enter the current verified set, the single-spec admission must be rerun based on the current direct-root spec, manifest and fixture.

## Network and Remote Control Boundary

- By default `E2E_NETWORK_MODE=replay-isolated` is used, and the container does not access the real DeepSeek upstream.
- This suite only covers desktop-side `desktop-continuous` conversation behavior.
- The recovery semantics of the phone `/remote` `web-remote-replayable` are not verified by this suite and still go through the dedicated remote-control regression.

## Later Admission Rules

Before a new spec enters `conversation-session-verified` it must satisfy all of the following:

1. The spec has been migrated from `manual-review/pending` to `packages/desktop/test/e2e/conversation-session/`.
2. The target spec passes under the local default path.
3. The target spec passes under Docker `replay-isolated`, with the artifact path kept in the run record or PR description.
4. `docs/testing/conversation-session-e2e-coverage-matrix.md` already points to the default path.
5. Register it into the `conversation-session-verified` preset using `e2e:docker:admit`.

Specs under `manual-review/pending` are forbidden from being added to the Docker preset directly.
