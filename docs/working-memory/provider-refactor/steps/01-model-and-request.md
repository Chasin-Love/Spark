# M1: Model and ModelRequest implementation

> Status: done and merged into staging
>
> Completed: 2026-08-12
>
> MR：!2006

For the target design see [`../design/model/model.md`](../design/model/model.md). This note only records M1's implementation scope, actual results, and leftovers.

## Implementation goals

M1 unifies "how a model gets called". Before it, the main Agent, Compact, Repo Wiki, and other auxiliary tasks each read the Runtime model ref, capability, provider options, API Key, or Adapter Registry separately, so model identity, request parameters, and Usage attribution could come from different states.

The stage goal is to route every production model request through one public boundary:

```text
现有 Config / Registry / Runtime / Plan 输入
                    |
                    | 唯一兼容装配入口
                    v
                  Model
                    |
                    v
              ModelRequest
                    |
                    v
            现有 Provider Adapter
```

M1 does not refactor the final Provider Registry. Legacy inputs may keep living in the single compatibility entry; business callers behind Model must not understand the old Runtime and Registry.

## Planned slices

```text
M1.1  公共类型、Model Adapter Wrapper 与单元测试
M1.2  主 Agent Loop、Automatic Compact、Usage 与 Trace
M1.3  Child Agent、Title、Goal verifier 与 Project Memory
M1.4  Git、workspace/generateText、WebFetch / WebSearch
M1.5  Repo Wiki
M1.6  删除调用方的旧 ModelPort、Runtime 与 Registry 读取
```

Stage completion criteria are computed over M1 as a whole. The implementation may land in batches, but parallel model clients must not live long-term just because some callers already migrated.

## Actual results

M1 converged every known production model call onto `Model.generateText()` or `Model.streamText()`, including Repo Wiki's original independent Provider request chain.

The Agent Loop obtains the Model at the start and holds the reference through continuous execution. Ordinary Steps, Automatic Compact, and Child Agents no longer decide later requests' model identity through the mutable Runtime. Usage, Trace, and message attribution use the actual Model.

The public ModelRequest no longer carries model, Provider connection, or arbitrary provider options. Properties, Option Specs, and Options are handled at the unified entry; Provider-specific reasoning conversion stays on the existing Adapter path.

M1 kept `ModelDescriptor` per the input structure of the time. The new Registry design will provide static viewing data through ProviderConfig and ModelConfig, without changing the finished Model call boundary.

For full implementation facts and autonomous decisions see [`01-model-and-request-implementation-log.md`](./01-model-and-request-implementation-log.md).

## Scope expanded during implementation

During the Repo Wiki migration, its truncation recovery was confirmed to be Wiki business policy and should stay above the unified Model. The old app-server's minimal Model Adapter injection also kept a clear compatibility boundary.

Output budget responsibility became clearer during implementation: Model strictly validates caller input; tasks like Compact and Memory that need a smaller budget compute it themselves, with no silent clamp inside Model.

These decisions did not change M1's goals but went beyond the initial type definitions' details; all are recorded in the implementation log.

## Post-merge review

The review found no P0 and confirmed the Model and ModelRequest main boundary holds, while surfacing these close-out items:

- Workflow Child does not yet use the formal Model Factory.
- Some Properties' unknown state may be hardened into "unsupported".
- Guide's model-switch behavior was undecided at review time and was later settled to take effect from the next Model Step within the current Loop.
- Dynamic Header refresh still re-fetches the complete Provider object.
- The compatibility entry is still easier for new code to reach than the final target.

For detailed evidence and priorities see [`01-model-and-request-review.md`](./01-model-and-request-review.md). The Model-source issues there keep converging through M2's Registry and ModelFactory design.

For Guide/"now" target timing see [`../design/interaction/interaction.md`](../design/interaction/interaction.md); the Review's "undecided" stays as the historical fact of that time.

## Completion judgment

M1 is done. The stable boundary it delivered:

```text
业务模型调用
└─ Model.generateText() / streamText()

单次调用输入
└─ ModelRequest

连续执行模型身份
└─ Agent Loop 持有的不可变 Model
```

M2 replaces Model's creation source without reverting this public call chain.
