# Todo 50: Provider Enabled and Account Access Entitlement Separation

> Status: completed
>
> Date: 2026-08-31
>
> Prerequisite: Todo 49 first deleted the fictional Account API Provider and restored the Family pay-as-you-go API's real identity.

## 1. Problem

The Provider top-level `enabled` currently expresses two different things at once:

```text
Ordinary Built-in
└─ Personal enabled=true means the user has added it to the current config

Account Provider
└─ Account enabled=true/false means whether the current account holds the plan entitlement
```

The Resolver then interprets both uniformly as an execution gate. This makes "whether the user enabled the config" and "whether the account enjoys this Access" impossible to express independently.

## 2. Final Contract

The Provider top level keeps `enabled`, but it only expresses "whether this Provider config is enabled and added to the user's current config". Account entitlement contracts to the corresponding Access:

```ts
type ZhipuAccountAccessConfig = {
  type: "zhipu-account";
  family: "zai" | "bigmodel";
  mode: "start-plan" | "individual-coding-plan" | "team-coding-plan" | "off-peak";
  entitled: boolean;
};
```

- `entitled` exists only on `zhipu-account`;
- Built-in exclusively owns `type/family/mode`; Account Overlay may only override `access.entitled`;
- Personal Overlay is forbidden from modifying any Access field of a fixed Account Provider;
- The Account Service's rich entitlement evidence projects only `entitled` after entering Effective Provider Config; unknown follows the existing LKG/fail-closed handling;
- No Provider top-level `available`, `configured`, `activated` or second state DTO is added.

## 3. Settings and Registry

```text
Built-in Provider Config
Account Provider Config
Personal Provider Config
            |
            v
Effective Provider Config
├─ enabled
├─ visibility
├─ access
│  `─ entitled (zhipu-account only)
└─ models
            |
      +-----+-------------------+
      |                         |
      v                         v
 Settings View             Provider Registry
 ├─ visibility             ├─ enabled
 ├─ enabled                ├─ access entitled（Account）
 │  ├─ true: main list         ├─ Provider complete
 │  `─ false: add menu         ├─ Model enabled
 `─ config problem             `─ Model complete
```

```ts
const accessEntitled = provider.access.type === "zhipu-account" ? provider.access.entitled : true;
const providerExecutable = provider.enabled && accessEntitled && providerComplete;
const modelExecutable = providerExecutable && model.enabled && modelComplete;
```

- Ordinary Built-in: Built-in `enabled=false`; "Add Provider" writes Personal `enabled=true`; deleting the Overlay falls back to false;
- Personal-only: `enabled=true` at creation; the whole definition disappears on deletion;
- Family pay-as-you-go API: Built-in `enabled=true`, always displayed, no enable/disable button; a missing Key only causes incompleteness;
- Account Provider: Built-in `enabled=true`, always displayed; Account Overlay only updates `access.entitled` and account model facts;
- Off-Peak: Built-in `enabled=true`, `visibility=hidden`; Account Overlay updates `access.entitled`.

## 4. Implementation Scope

1. Provider Access Config, JSON Schema, Overlay and serialization gain `zhipu-account.entitled`;
2. The Account Source Schema only lets account Providers write `access.entitled`, rejecting `type/family/mode`;
3. The Account Resolver changes from writing the Provider top-level `enabled` to writing `access.entitled`;
4. Account Built-in/Off-Peak Provider top level is pinned `enabled=true`; ordinary Built-in's false/Personal true behavior is unchanged;
5. The Registry Resolver checks Provider `enabled` and Account `access.entitled` separately;
6. The Settings View places ordinary Built-ins into the main list or add menu directly by `enabled`; entitlement does not change Settings placement;
7. Delete the judgments, naming and comments that treat Provider `enabled` as plan entitlement;
8. Model Config `enabled` is unchanged.

## 5. Tests and Completion Criteria

- Ordinary Built-in add/remove only changes Personal `enabled`;
- Account Provider with `enabled=true, entitled=false` is always visible but does not enter the Registry;
- Account Provider with `enabled=true, entitled=true` and complete enters the Registry;
- The API Key Provider Schema neither accepts nor needs `entitled`;
- Account Overlay cannot rewrite Access identity, only `entitled`; Personal cannot write Account Access;
- The LKG/fail-closed behavior for unknown entitlement stays as is;
- Settings, Registry, ModelFactory, Off-Peak, Start, Individual and Team targeted tests pass;
- `rg` proves the Account Resolver no longer writes the Provider top-level `enabled`;
- `pnpm typecheck`, `pnpm lint`, related E2E and `git diff --check` pass.

## 6. Implementation Result and Verification

- `zhipu-account.access.entitled` has entered Config, strict Schema, Protocol and Effective Provider; Account Overlay
  can only write `builtinModelIds` and `access.entitled`, and can no longer override the Provider top-level `enabled` or Access identity.
- Account/Off-Peak Built-in Providers pin `enabled=true`; the Resolver checks config participation state, account entitlement,
  Provider completeness and Model completeness separately, no longer carrying two semantics in one boolean.
- Settings placement only reads Provider `enabled`; entitlement only affects Registry executability. The settings page no longer offers a generic
  Provider enable/disable button, showing only read-only state; ordinary Built-in add/remove still goes through the formal Personal Overlay flow.
- Account Resolver, Source fail-close, Registry, Settings View, Off-Peak and Start/Individual/Team targeted tests pass;
  `pnpm typecheck` passes, and `pnpm lint` is 0 errors (the repo's other pre-existing warnings are not part of this Todo).
- Targeted format checks of this round's changed files and `git diff --check` pass; the repo-wide `fmt:check` is still blocked by pre-existing illegal HTML
  inside Electron docs and the binary `gb2312.js`, and the baseline problem was not masked by modifying unrelated files.
- Full `pnpm test:unit` result: 12,749 passed, 25 skipped, 2 failed; the two failures are the pre-existing CUA non-macOS
  stable-identity expectation drift and the V4 model-trigger Provider-name display expectation drift, both independently reproducible and outside this round's Provider
  Access/connection test change paths. All 410 Provider-related targeted tests and 60 CLI targeted tests in this round pass.
