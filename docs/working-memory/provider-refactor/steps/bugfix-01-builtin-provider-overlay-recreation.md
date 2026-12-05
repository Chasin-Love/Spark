# Bugfix 01: Built-in Provider Personal Overlay Cannot Be Re-added After Deletion

> Status: completed
>
> Date: 2026-08-27
>
> Source: reproduced at runtime in release Spark 3.9.2 Provider Settings

## 1. Problem

Deleting a plain Built-in Provider correctly removes its Personal Overlay and it reappears in the "add provider" candidates; but adding it again within the same Host
process fails:

```text
provider-settings.addBuiltinProvider FAIL
Provider deepseek has been deleted or renamed
```

`ProviderSettingsFacade` writes the Provider ID into the in-process `retiredProviderIds` when deletion starts and keeps it forever after a successful delete.
That set comes from the old Provider rename-and-delete race design; Provider IDs are now read-only, and a plain Built-in Provider must be able to
create and delete a Personal Overlay repeatedly under a stable ID. It thus became a second, wrong existence fact outside Config.

## 2. Goal Boundary

```text
Spark Built-in Provider Config
        |
        +-- Personal Overlay missing --> "add provider" candidate
        |
        +-- addBuiltinProvider() ------> create an { enabled: true } Overlay
        |
        +-- savePersonalProvider() ----> update-only on an existing Overlay
        |
        `-- deletePersonalProvider() --> delete the Overlay, becoming a candidate again
```

- `standard-builtin` Personal Overlays can only be created by `addBuiltinProvider()`;
- `standard-personal` can only be created by `createPersonalProvider()`; a plain save cannot create one out of thin air;
- `savePersonalProvider()` is update-only for both Provider kinds;
- `zai-family` / `bigmodel-family` are fixed Family areas with no plain "add" entry; a first account or API Key setup can create
  Personal Overlay；
- The Facade only serializes operations on the same Provider; it does not maintain retired identities across revisions or Overlay lifecycles;
- A save that started before a delete finishes first, then the delete runs; a late save after the delete is rejected by the Repository's "Overlay does not exist";
- An explicit re-add is a new legitimate config operation, unaffected by the previous deletion.

## 3. Impact Surface

| Layer                | Change                                           | Invariant                                       |
| -------------------- | ------------------------------------------------ | ----------------------------------------------- |
| Provider Settings UI | no interaction changes                             | post-delete candidates still come from the release Settings View |
| Settings Facade      | removed permanent `retiredProviderIds`             | same-Provider mutations stay serialized         |
| Config Service       | plain Built-in/Personal-only saves become update-only | Family first Overlays can still be saved     |
| Personal Repository  | stays the sole authority on Overlay existence      | atomic update, providerOrder and dedicated Rule deletion unchanged |
| Registry/Model       | only observes results on formal refresh            | Active Model, Selection, Account Overlay unchanged |

Desktop, Web and Remote Workspace all go through the same Settings Facade/Config Service of the target Environment Host; the fix introduces no
Renderer local fallback and does not change desktop continuous, mobile replayable or task state.

## 4. Acceptance Cases

| Case    | Setup                                  | Action                    | Assertions                           |
| ------- | -------------------------------------- | ------------------------- | ------------------------------------ |
| BF01-01 | Built-in DeepSeek without Personal Overlay | add                    | produces an `{ enabled: true }` Overlay    |
| BF01-02 | Built-in DeepSeek already added            | add again after delete | becomes a candidate after delete; re-add succeeds in the same process |
| BF01-03 | Built-in Overlay deleted                   | late plain save        | save fails and the Overlay does not revive |
| BF01-04 | Personal-only Provider deleted/never created | plain save           | save fails; must go through create first   |
| BF01-05 | Family Provider without Personal Overlay | first API Key/account settings save | allowed to form a sparse Overlay |
| BF01-06 | same Provider has an in-flight save      | delete                 | delete after the save completes, and the Overlay ends up absent |

No new E2E: release runtime logs already proved UI requests reach the Host correctly; the gap sits purely in the Provider domain and Facade lifecycle; permanent unit tests
cover the Config/Facade boundary, and the existing Provider Settings E2E keeps covering page-entry regression.

## 5. Completion Gate

- `retiredProviderIds` and "deleted or renamed" are zeroed out of production code;
- a plain save cannot create a `standard-builtin` or `standard-personal` Overlay;
- the full Built-in delete, re-add, re-save loop passes;
- the Family first-save regression passes;
- Provider/Services targeted tests, root `typecheck`, `lint` and format checks pass.

## 6. Implementation Result

- Removed the `retiredProviderIds` the Facade kept across Overlay lifecycles; same-Provider operations still serialize on the existing Mutation Queue;
- `savePersonalProvider()` became update-only for plain Built-in and Personal-only Providers; creation is carried only by
  `addBuiltinProvider()` and `createPersonalProvider()` respectively;
- the fixed Z.ai/BigModel Family Providers keep the ability to form a sparse Personal Overlay on first save;
- unit tests cover re-add after delete, late saves, Personal-only explicit creation, Family first save and save/delete ordering;
- 625 targeted tests across Provider, Provider Node, Services and UI pass; root `typecheck` and `lint` pass.
