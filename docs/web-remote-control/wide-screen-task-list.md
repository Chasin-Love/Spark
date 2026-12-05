# Wide-screen Web remote-control task list

## Current project directory boundary (2026-10-13)

Wide and narrow screens already share `ProjectSidebar`. The sidebar, project editing, input box project selection and the archive directory must use the project directory of the controlling desktop window: local projects plus the locally kept remote project entries. Entering a remote task, creating a remote draft or refreshing the page must not replace that set with the Source's own full project set, nor show remote projects that were not added.

The remote `web-remote-replayable` attachment additionally offers an all-or-nothing window directory capability over the original RPC: `window-project`, `window-remote-projects`, `window-project-changes`. The first two reuse the window ProjectService/RemoteProjectService; the third only provides project change notifications and readiness checks, with no general broadcast write exposed. The Host assembles by attachment after confirming the full service group; the shared Source service set is not modified. The original `project`, `remote-projects`, `broadcast` still belong to the current workspace, and file/session mentions, workflow saves, automation and config directory calls keep their original semantics.

bridge-ready explicitly declares the capability, and Web only creates and validates the whole proxy group when support is declared. An old end lacking the capability keeps the original path, and its old behavior does not count as fixed; declaring support while missing a service must error, never degrade silently. Directory reads, writes and change subscriptions must all pick the same service group. A bridge generation change resubscribes to the new proxies, and late results and replies arriving after unload must not be committed. Task pin/archive keeps going through the window Controller, and file content is still routed by workspace identity.

A bridge pending readiness during capability validation must join the unconfirmed-frame replay after transport recovery, and must not be blocked by the degraded state of the old active bridge. Replay keeps the original sequence dedup and the original wait deadline; services are only published after capability validation succeeds.

```text
Same shared-host attachment
  ├─ window-project / window-remote-projects / window-project-changes → window directory owner
  └─ project / remote-projects / broadcast → current Source owner
```

Adds no attachment, Agent runtime, persistent cache or database migration; does not change account ownership, Root remounting, continuous/replayable or task queue semantics.

Regression MRO02: prepare local projects, pinned, added remote projects and unadded remote projects; the visible set stays unchanged after opening across local/remote and refreshing; window project changes sync, reads and writes share the same owner, and mention queries inside Source stay isolated. Covers wide screen and 390px, both languages and light/dark themes; RPC error capability, subscription release and late responses are verified by targeted tests, with real remote connection evidence taken separately.

## Directory and realtime state

The project tree's row set, ownership and pin/archive are still decided by the Host's app library. The Controller only provides realtime activity for existing rows and does not change the row set when switching to remote. The project view, recent updates, input box project menu and archive management share the ProjectDirectoryProvider; service selection does not create a second tree, unread state or sort preference.

Ordinary desktop keeps reading the local base directory; the Web local bridge keeps the original services. File IO, task bodies, mentions and config in remote scope keep Source identity isolation. Phone home/chat and the wide-screen layout only decide display, not the directory owner.

## Verification boundaries

- Contract and RPC tests verify the capability group, read/write owner, event filtering, old-version compatibility, readiness failure and subscription release.
- UI tests verify same-group service selection, bridge generation change and late responses, first-launch visibility and adjacent Source calls.
- The MRO02 controlled Web case uses real project services and an isolated SQLite, covering wide/narrow screens, both languages and light/dark themes.
- The Electron and standalone SSH container cases run through a real Window Host, Source, bridge and relay; they only use projects/drafts and call no model. Controlled bridging results cannot replace this main-chain evidence.
- pending cases are not auto-promoted and do not count toward formal/Docker gating.

2026-10-13 verification: all eight MRO02 controlled Web groups passed; the real Electron + standalone Linux SSH Source + loopback relay wide/narrow round trip passed (`r3-server-wrc-directory-20261013-p2d`). The Source's workspace project query still only returns its full project set, and the window directory only shows locally kept entries; account and onboarding continue to belong to Source. Real phone and Windows/WSL are not covered by this result.
