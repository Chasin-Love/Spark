# Product capability map: engineering infrastructure extension

## Feature Summary

| Field | Value |
| --- | --- |
| Developer intent | List CI/CD, release, E2E automation, and quality-data work separately from the three product runtime layers |
| Capability | Engineering Infrastructure |
| Change layer | presentation |
| Operating mode | planning |
| Primary seeds | `.gitlab/ci/*.yml`、`packages/desktop/scripts`、`packages/desktop/test/e2e`、`packages/distillation`、`packages/e2e-report`、`scripts/ci` |
| Out of scope | Changing real CI, release, E2E, or product runtime behavior |

## UI Surface Matrix

| User scenario | UI entry | Shared implementation | Display/draft owner | Default/inherit source | Validation/gating | Commit action | Authority/persistence | Mode boundary | Must remain isolated from |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Browsing capability ownership and maintenance complexity | Developer Docs capability map | React Flow, ELK, capability-map authoritative data | Page-local filter and selection state | `productCapabilityMap.ts` | Data-reference and layout regression tests | Read-only node/group selection | In-repo static audit data | Same read-only map on Desktop/Web/Mobile | Real state of the product runtime, CI, and release systems |

## Shared And Divergent Behavior

| Concern | Shared across surfaces | Deliberately different | Why it matters for this change |
| --- | --- | --- | --- |
| UI/component | The four top-level areas reuse the same group, node, and edge components | The first three layers lay out horizontally; engineering infrastructure sits below | Spatial position directly expresses "not a 4th product process layer" |
| Option source | The same capability relationship data | Infrastructure nodes use engineering source and pipeline facts | Avoid miswriting test/release work as production features |
| Commit effect | none | none | This round only changes doc visualization |
| Persistence/recovery | No runtime persistence | Capability-map data is versioned with Git | Not wired into task, session, telemetry, or CI backends |

## Feature Relationships

| Rank | From | Semantic edge | To | Condition | Why inspect it | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| must-inspect | Build and release engineering | produces update artifacts for | Host client update lifecycle | Delivered only via installers and the update feed | The existing Host "Update & Release" mixes R&D release with the client updater | `.gitlab/ci/30-build.yml`, `.gitlab/ci/50-release.yml`, `packages/desktop/src/main/autoUpdater.ts` |
| must-inspect | Test automation platform | publishes results to | Quality data and engineering governance | Generates summary, coverage, video after E2E finishes | Reporting and the execution platform are two maintenance boundaries | `packages/desktop/test/e2e/reporting`, `packages/e2e-report` |
| should-inspect | CI pipeline | schedules | Build, test, and static gates | GitLab pipeline | Confirms CI is the orchestrator, not the owner of every capability | `.gitlab/ci/20-test.yml`, `.gitlab/ci/30-build.yml` |
| invariant-only | Engineering quality data | must remain isolated from | Product observability | All environments | Test pass rates, coverage, and durations are not user behavior data | `docs/testing/desktop-e2e-reporting.md`, `docs/monitoring/performance-telemetry-catalog.md` |
| evidence-only | E2E case | verifies | Corresponding product capability | Only as verification evidence | Test reachability is not a product runtime dependency | `docs/feature-impact-discovery.md` |

## State Owners And Commit Sinks

| State/fact | Draft/display owner | Authoritative owner | Commit command/service | Persistence/cache | Evidence |
| --- | --- | --- | --- | --- | --- |
| Pipeline DAG | GitLab UI | `.gitlab/ci/*.yml` | GitLab Runner | CI pipeline/job/artifact | `.gitlab-ci.yml` |
| Release artifacts | CI job | Build and release pipeline | build/sign/upload/publish scripts | GitLab artifact, OSS/CDN, update feed | `.gitlab/ci/30-build.yml`, `.gitlab/ci/50-release.yml` |
| E2E execution | WDIO/CLI runner | test harness + fixture contract | WDIO、Docker、capture/replay runner | `.e2e-artifacts`、fixture/capture | `packages/desktop/wdio.conf.ts`、`packages/distillation` |
| Quality summary | report generator/viewer | E2E summary and coverage artifacts | reporter/upload scripts | summary JSON/Markdown、video、Bitable/report platform | `packages/e2e-report`、`scripts/ci/push-e2e-*.mjs` |

## Must-Preserve Invariants

| Invariant | Surfaces/modes | Proof needed | Evidence |
| --- | --- | --- | --- |
| Engineering infrastructure never becomes a product runtime dependency | Renderer/Host/CLI | The map only draws build, verify, measure, deliver relations | Capability-map edge audit |
| Client updater and the R&D release pipeline belong to different nodes | Desktop + CI | The Host node keeps only check/download/install; infrastructure owns package/sign/publish | Node copy and edges |
| Product-feature E2E cases are not double-counted in test platform LOC | All test domains | Only shared harness/runner/reporter counted | LOC audit methodology |
| Engineering quality data does not enter product telemetry/App Usage | CI + runtime | Expressed explicitly with an isolation relation edge | Quality-data node and observability node |

## Codegraph Evidence

The current capability-map worktree has no codegraph index, so the frozen index was not re-invoked; this round used exact files and text seeds per the skill's constraints to verify the unindexed config, scripts, and docs.

| Seed | Query | Direct callers / key path | Depth | Interpretation |
| --- | --- | --- | --- | --- |
| `.gitlab/ci/00-workflow.yml` | `rg` stage/rule | test -> build -> notify -> approve -> validate -> upload -> preload -> publish -> promote | 2 | Release is an async CI DAG, not a Host process capability |
| `packages/desktop/wdio.conf.ts` | `rg` E2E helper/reporter | Electron service, fixture, capture/replay, summary | 2 | Desktop E2E has its own shared platform |
| `packages/e2e-report` | file inventory | node reporter -> viewer -> CI upload | 2 | Quality data has its own generate, display, and upload chain |

## Graph Drift Candidates

| Candidate | Live-code evidence | Missing/stale graph relation | Proposed follow-up |
| --- | --- | --- | --- |
| Engineering Infrastructure | `.gitlab/ci`, E2E harness, and the report package are all stable boundaries | The capability semantics map previously had only product runtime capabilities | Adds build/release, test automation, quality-governance capabilities and isolation relations |
| Client Update Lifecycle | `autoUpdater.ts` and CI release scripts have different authoritative sources | The original capability map's "Update & Release" mixed two owners | Narrows the Host node and connects it via a release-artifact edge |

## Graph Delta

| Status | Node/edge | Semantic reason | Evidence | Action |
| --- | --- | --- | --- | --- |
| confirmed | `capability.engineering-infrastructure` | The user confirmed an independent infrastructure area is needed beyond the three runtime blocks | User decision + repo facts | Update the capability semantics map |
| confirmed | build/release, test automation, quality intelligence | The three kinds of work have different authoritative sources and deliverables | CI, WDIO/distillation, E2E report | Update the capability semantics map |
| confirmed | quality intelligence must remain separate from data observability | Engineering quality and product behavior data differ in purpose, subject, and channel | Current monitoring and E2E docs | Add an isolation edge |

## Unresolved Questions

None. This round reassigns no owner of any specific product E2E case and changes no real pipeline behavior.

## Boundary Decisions

| Boundary | Decision | Includes | Excludes / prunes | Source |
| --- | --- | --- | --- | --- |
| Top-level layout | Engineering infrastructure as a standalone bottom area | Three infrastructure capability groups | A fourth product runtime process layer | User |
| Update boundary | CI release separated from the Host updater | Artifact production/publish; client consumption/install | One node owning both kinds of state | User + code |
| LOC | Count primarily-owned engineering source | CI config, scripts, shared harness/reporter | Product feature cases, fixtures, docs | Current capability-map methodology |
| Relations | Only semantic relations drawn | Scheduling, verification, quality data, artifact delivery, isolation | Plain test imports and static reachability | Feature impact spec |

## Accepted Cases

| Case ID | Setup | Action | Assertions | Evidence layers | E2E status |
| --- | --- | --- | --- | --- | --- |
| INFRA-MAP-01 | Load the full capability map | Fits the global view | First three layers horizontal, engineering infrastructure below | DOM + layout | automated |
| INFRA-MAP-02 | Select an infrastructure group | View details | Shows engineering LOC, cross-group in/out degree, and nodes | DOM | automated |
| INFRA-MAP-03 | Desktop and mobile widths, light/dark themes | Browse and zoom | No horizontal page overflow; nodes and details readable | screenshot | manual |

## Planning Handoff

| Item | Destination | Status |
| --- | --- | --- |
| Spec update | `docs/product-capability-map.md` | complete |
| Case catalog | This doc's Accepted Cases | complete |
| Coverage matrix | This doc's Accepted Cases | complete |
| Decision backlog | none | complete |
| E2E handoff | dev-docs layout/data unit tests + browser smoke | ready |
