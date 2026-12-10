# 12 — Other-platform runtime verification (manual or follow-up task)

Status: ready-for-human

2026-10-28 inventory this round: this ticket is still unexecuted. The macOS/Windows candidates are 26.8.1; Linux x64 is pinned to the official 25.8.7 with verified signature and a full-ELF maximum GLIBC of 2.28. Linux arm64's 26.8.1 and the bounded candidate 25.8.7 both require GLIBC 2.34, so there is no compliant artifact. Programs, shared libraries, GUI, formulas, fonts, and native PowerShell on all non-local targets are still unrun; structural evidence is not runtime acceptance. The Windows subtree-ownership limitation after the launcher exits first is still unresolved.

## Parent

[01 — 桌面文档工具预装：LibreOffice](01-libreoffice-preinstall.md) (Desktop document tool preinstall: LibreOffice)

## What to build

On the remaining five target platforms, verify the resource packages produced by 10 and the full flows already verified locally in 11.
This is not done during development (spec decision 15); afterwards it is done manually or in a separate task. Only after all pass can spec 01 be marked done.

Per-platform check focus:

| Target        | Focus                                                               | Available environment                                |
| ------------- | ------------------------------------------------------------------- | ---------------------------------------------------- |
| macOS x64     | No Gatekeeper dialog; signature and symlinks intact                 | MR preview VM (macOS x64)                            |
| Windows x64   | Runs under a non-admin account; VC++ runtime works; Chinese usernames, space paths, and long paths | MR preview VM (Windows); the Windows E2E job in CI   |
| Windows arm64 | Same as Windows x64                                                 | Needs a Windows ARM device or a Windows 11 ARM VM    |
| Linux x64     | System shared-library dependencies; glibc requirement not above 2.28; bundled fonts substitute when Chinese fonts are missing | MR preview VM (Linux)                                |
| Linux arm64   | Same as Linux x64                                                   | Local Docker works at the package level; the desktop full chain needs a real arm64 machine |

## Acceptance criteria

- [ ] Every target completes LOP-19, 20, 21: launch from a non-admin user directory, finish Word and PPT conversion plus Excel recalculation, with Chinese rendering correctly.
- [ ] Every target completes one round of desktop App background preparation and original-session continuation (LOP-01, 16); targets that cannot do it state the reason and remaining risk.
- [ ] The evidence records the App version, resource version, and OS and architecture.
- [ ] After all targets pass, change spec 01's status to done and update the Issue index.

## Blocked by

- [10 — 其他平台资源包产出](10-other-platform-packages.md) (Other-platform resource package production)
- [11 — 接入真实资源与本机全链路验收](11-real-resources-and-local-full-chain.md) (Wiring real resources and local full-chain acceptance)

## Verification

- Before using an MR preview VM, code must be pushed, an MR created, and the preview label applied. Pushing and MR creation are initiated by the user.
- When a platform's environment is missing, mark that platform blocked instead of claiming all-platform completion.

## Production status from 10 (2026-10-28)

This table is the resource inventory for later manual acceptance, not run results. Every delivered target had input size, SHA-256, and pinned-fingerprint GPG verified, and completed two full production conversions; the two archives and artifact descriptions are identical. The actual digests are in [10](10-other-platform-packages.md).

| Target        | Version / recipe suffix | Real production and structural checks                  | Target run |
| ------------- | ---------------------- | ------------------------------------------------------- | -------- |
| macOS x64     | 26.8.1 / `darwin-x64`  | Packaged; signature, links, service unpack, and identity passed | Not run   |
| Windows x64   | 26.8.1 / `win32-x64`   | Packaged; raw CAB, component conditions, PE/CRT, license, and service unpack passed | Not run   |
| Windows arm64 | 26.8.1 / `win32-arm64` | Packaged; raw CAB, component conditions, PE/CRT, license, and service unpack passed | Not run   |
| Linux x64     | 25.8.7 / `linux-x64`   | Packaged; full-ELF max GLIBC 2.28, service unpack and identity passed | Not run   |
| Linux arm64   | 26.8.1 / `linux-arm64` | No compliant package; both 26.8.1 and bounded candidate 25.8.7 require GLIBC 2.34 | Not run   |

Recipes live at `scripts/libreoffice/recipes/libreoffice-<version>-<suffix>.json`. The Linux arm64 recipe only retains known-rejected inputs; the bar was not lowered and nothing was self-compiled. This round executed none of 12's platform run tasks.

## Review addendum: Windows child-process ownership design still pending

- The Windows "launcher exits first, descendants still running" invocation is not fully solved. The existing `taskkill /T` depends on the root PID still existing, and this round's macOS POSIX process-group regression cannot be extrapolated into Windows having the same teardown guarantee.
- A stable Windows process-ownership scheme must be confirmed first, then verification that the whole invocation has stopped on timeout and cancel, and that standalone config and usage markers are not released ahead of still-living descendants. A fixed wait or only checking the root PID's exit cannot substitute for that verification.
- This round explicitly adds no natively-unverified Win32 Job Object infrastructure; this section records known unfinished design and verification items, not merely "tests not run". The ticket stays `ready-for-human`; no Windows or other target-platform acceptance was executed.

### 2026-10-28 — final commit record

- The platform resource production code comes from `8d5b8529d7d9b42db91fedb561f6a330ca54810d`; this ticket only updated structural evidence and the pending-verification list, executing no non-local runtime verification. Status stays ready-for-human; Windows subtree ownership after the launcher exits first, PowerShell, and other OS/architecture runs are all unresolved or unverified.

## Comments

### 2026-10-29 — handed over to a new ticket

- The remaining work is taken over by [13](../preinstalled-tools/13-other-platform-verification.md) of the preinstalled-tools generalization, with the checklist expanded to five tools. This ticket's status is unchanged.
