# M2: Registry aggregation and refresh chain

> Status: historical state-of-the-code research; conclusions have entered the target design and the M2 implementation
>
> Date: 2026-08-13
>
> Purpose: preserve the implementation, boundaries, and pending rulings as M2 started; "current" and "still pending" in the body keep their original context

> For current M2 status see [`../steps/02-provider-config-and-registry.md`](../steps/02-provider-config-and-registry.md),
> for remaining legacy chains see [`../steps/02-provider-config-and-registry-cleanup.md`](../steps/02-provider-config-and-registry-cleanup.md).
> Candidate names, open items, and aggregation schemes in this doc only explain the investigation process.

What M2 solves is how a Model is produced from current Provider facts. When discussing Registry, three things are easy to conflate: how Registry queries multiple Provider Sources, whether Registry stores the aggregate result, and how changes reach consumers. This doc separates them first.

## Where the research conclusions went

The target design has absorbed the following conclusions:

```text
Config / Account Sources
          |
          | change
          v
Registry 构造不可变 View 与轻量索引
          |
          +-- 查询返回当前 View
          `-- 变化事件通知消费者重新读取
```

Each process holds its own Registry instance; Host and Worker share the implementation, not in-memory objects. Events express that the old View is stale; complete data keeps coming from the query interface. See [`../design/registry/runtime.md`](../design/registry/runtime.md) for the corresponding design.

Still for M2 implementation to decide: how a Source combines active invalidation, file watchers, and freshness checks; what strategy applies when a single Source refresh fails; and how the current Host → Worker full Snapshot chain retires.

`Builtin Provider Source` and `Temporary Provider` in this doc are code names from investigation time. The current design uses Official Config + AccountProviderAccess, and execution-scoped Provider, respectively, to describe their target boundaries.

## Confirmed boundaries

Within one Environment, processes needing Provider capability each hold a Registry instance. Host, Core Worker, Prompt CLI, and TUI reuse the same Registry implementation but do not share in-process objects.

```text
同一 Environment 的 Provider Facts
               |
       +-------+--------+
       |                |
       v                v
 Host Registry     Worker Registry
       |                |
       v                v
 查看、选择模型       解析 Selection、创建 Model

Prompt CLI / TUI
└─ 在自己的进程内直接使用同一套 Registry 实现
```

Host handles model viewing and selection. Submission carries `ModelSelection`, and the Core Worker creates the actually executing Model from its own Environment's Provider Facts. Host pushing the full Registry Snapshot down to Worker is the current migration-period chain; the target state no longer depends on it.

Provider Config is only one source of Provider Facts. Builtin Provider, Temporary Provider, and remote Environments each have their own state and lifecycle; the whole Registry's implementation cannot be inferred from how local config refreshes.

This phase does not expand on whether a Model internally caches HTTP Clients, connection pools, or Provider SDK objects. M2 first settles source, aggregation, query, and refresh boundaries.

## Querying and notification are two problems

Registry can access each Source directly at query time:

```text
registry.listModels()
        |
        +--> Local Provider Source
        +--> Builtin Provider Source
        +--> 其他 Source
        |
        v
     合并结果
```

This implementation does not necessarily keep a full aggregate copy, but it may still need change notification. The reason: consumers in Host such as the model selector and model-availability gates, while kept open, need to know the data has gone stale. Otherwise they can only re-pull on every interaction, or each page decides when to refresh on its own.

So the more accurate responsibilities are:

```text
查询接口
└─ 返回调用时的当前 Provider / Model 视图

变化事件
└─ 告诉长期存活的消费者：旧视图已经过期，请重新读取
```

"Publishing changes outward" primarily means in-process events; it does not mean broadcasting the whole Registry to other processes, nor Registries syncing with each other.

## Aggregation approaches compared during the investigation

### Aggregate at query time

Registry stores no aggregate result; every query visits each Source and merges. Its object relations are simplest, but every query repeats conflict selection, sorting, and Descriptor computation; if multiple Sources change one after another during a query, a single query may also see inconsistent time points.

### Materialized aggregate view

Registry keeps one immutable current view. After a Source changes, a new view is constructed and swapped in atomically.

```text
Source A contribution ----\
                           +--> Registry View v2
Source B contribution ----/            |
                                       v
                            list / lookup / descriptor
```

Queries are cheap and the view is consistent, but Registry must handle refresh, concurrency, and failure. "Keeping one copy" here also need not mean deep-copying all Providers, Models, or runtime resources; it can keep only Sources' immutable contributions and lightweight query indexes.

### Per-source state plus lightweight indexes

The one currently more worth validating: Registry keeps each Source's current contribution, and the aggregation layer maintains only the lightweight indexes needed for lookup, grouping, sorting, and conflict selection. Each Source owns fetching and refreshing its facts; Registry does not take over Sources' internal state.

```text
Local Source   -> Local contribution ----\
                                         +--> lookup / grouped descriptors
Builtin Source -> Builtin contribution --/
```

This comparison drove the current "immutable View + lightweight indexes" target design. Sources still own their fetch and refresh mechanisms; Registry materializes a static view suited for queries, without taking over Sources' network, file, or account state.

## How the code worked before migration

This section records the old implementation from before M2 started, kept to explain the migration rationale. The old Desktop Host had a "cache snapshot,
invalidate and notify" implementation:

```text
Provider Store / Family Settings / Runtime Headers / Plan 状态
                              |
                              v
                 ModelProviderService
                 ├─ 缓存 Registry Snapshot
                 ├─ save/delete 等操作使缓存失效
                 └─ 重新构造 Snapshot 后触发全局事件
```

The code lived in `packages/services/src/model-provider/modelProviderService.ts`. `getProviderRegistrySnapshot()` cached
`ZCodeProviderRegistrySnapshot`; when saving or deleting a Provider, Plan state, or runtime Header changed,
`emitProviderRegistryChanged()` invalidated the cache, re-read, and carried the full Snapshot in the event.

The pre-migration Host-to-Core-Worker chain:

```text
ModelProviderService.onDidChangeProviderRegistry
                    |
                    v
SparkAgentService
├─ 对每个 active workspace 排队
├─ 用 revision / generatedAt 去重和防旧快照覆盖
└─ workspace/updateProviderRegistry
                    |
                    v
Core Worker Workspace Catalog
├─ 清空并重建 Provider Map
├─ 更新现有 Session 的相关投影
└─ 发布 workspace state / session settings 变化
```

`packages/services/src/spark-agent/zcodeAgentService.ts` subscribed to Host-side events and pushed snapshots;
`apps/spark-cli/packages/bootstrap/src/zcode-protocol/workspace-model-catalog.ts` applied snapshots inside the Worker.
This was a cross-process full-snapshot replication chain, retired from the local production path in this M2 migration; the desktop-attached remote compat exit chain
is recorded separately and cannot be used to restore local global push.

Before migration, the Renderer did not uniformly subscribe to one Registry View:

- `useModelProviders` maintained a separate module-level Provider Config snapshot, updating the settings and chat pages via `getAllCached()`, `getAll()`, optimistic saves, and explicit refreshes.
- The Draft model-availability gate subscribed to `onDidChangeProviderRegistry`, adopting the event Snapshot directly when events arrived, and actively reading the Snapshot once on first mount.
- Repo Wiki subscribed to the same event, but the event served only as an invalidation signal, followed by a fresh `getAllCached()` call.
- The subscription at the App root mainly marked remote workspaces as "needs Provider Registry re-sync".

So the old system had a Provider Config UI Snapshot, a Host Registry Snapshot, a Worker Workspace Catalog, and multiple refresh mechanisms coexisting.
The notification mechanism itself was not the problem; the real problem was that these Views' sources, semantics, and cross-process responsibilities never converged. The current version has removed the old
`IModelProviderService.onDidChangeProviderRegistry`, keeping the new Registry Service's own View change notification, plus
cache invalidation inside the old Service for compat connectivity tests.

## Notification semantics already in the target design

For long-lived consumers in the same process, "initial pull + change notification + re-pull" is clearer:

```text
消费者启动
    |
    +--> registry.list...() 取得当前视图
    |
    `--> 订阅 registry.onDidChange
                       |
                       v
                 收到失效通知
                       |
                       `--> 重新读取当前视图
```

Events can carry only a revision, reason, or affected scope; complete data still comes from the query interface. This way notification and data reading do not form two authoritative sources. Whether finer-grained events are needed waits until the settings page, model selector, and execution-side read purposes are sorted out.

Core Worker, when creating a new Model, also needs to guarantee the Registry it uses reflects the latest Provider Facts. This requirement is not equivalent to UI subscription: a concrete Source can refresh actively, listen for external changes, or do a freshness check before queries. Registry callers should not know about file watchers, mtimes, or the details of some Plan request.

## Problems M2 still needs to solve

1. How the Local Provider Source uniformly handles Service writes, external file modifications, and concurrent refreshes.
2. When a single Source refresh fails, whether to keep the last successful View or publish a result with the failed source removed.
3. Whether Registry invalidation events should carry revision, reason, or affected scope; the full View does not go into events.
4. In what order the current Host-to-Worker full-Snapshot push chain retires, while keeping internal CLI/TUI usability.

How Model objects are cached inside Registry and who owns Provider runtime resources are not ruled by this research; see [`../design/registry/model-creation.md`](../design/registry/model-creation.md).
