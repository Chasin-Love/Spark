# Todo 48: Account API and manual API Key boundary cleanup

> Status: research complete / ruling record; not an independent implementation Todo
>
> Date: 2026-08-31
>
> Source: review of the Account Provider settings page and the Welcome API Key chain after Todo 26 closeout

## 1. Problem

The Provider refactor once defined `account:zai-api-key` and `account:bigmodel-api-key` as
`zhipu-account / mode=api-key`, assuming the currently logged-in account would automatically supply a pay-as-you-go API Key at request time.

A vertical trace of the latest `origin/staging` proves this was not the original product behavior. In staging, the `API Key` connection method is simply a user-entered Key; the code that, in the logged-in state,
creates/copies a project Key serves only Coding Plan credential refresh and does not constitute a standalone "account pay-as-you-go API Provider". The current branch also has
ordinary Key Providers `zai-api` / `bigmodel-api`, so the same Endpoint, model members and API Schema were modeled twice.

```text
用户手填 API Key
   |
   v
Built-in API Provider + Personal Key
   |
   v
正式 Model                                  staging 的 API Key 链

当前登录账号
   |
   +--> Start / Individual / Team / Off-Peak
   |
   `--> Coding Plan 所需项目 Key 的创建/复制   staging 的账号链
```

The error is not "the Account API page forgot to hide the input box"; it is that an Account API Provider with no product basis entered the official Config, Resolver,
Runtime and UI.

## 2. Confirmed boundaries

### 2.1 The manual Key in staging is a Built-in Provider preset

The real chain in the latest `origin/staging@5ebc182b61`:

```text
Welcome 选择 Z.ai / BigModel 并输入 Key
        |
        v
builtin:zai / builtin:bigmodel（启动前已存在）
        |
        +--> 只更新 apiKey、enabled、updatedAt
        +--> Endpoint / API Schema / models 保持 Built-in 预设
        +--> Family mode 写为 apiKey
        `--> 默认模型选择为该 Provider 的首个模型
        |
        v
Registry 在 apiKey mode 精确选择该 Built-in Provider
        |
        v
Runtime 直接使用 Provider 中保存的 apiKey
```

It does not dynamically create a custom Provider, and does not copy the Endpoint, Schema and model list on submit. The execution semantics are close to "create a custom Provider that already has the
Endpoint/Schema/models filled in, then let the user fill in only the Key", but the product identity is still a fixed Built-in Provider, and it takes part in Family
connection selection.

### 2.2 The real use of automatic API Key creation/copying

staging's `OAuthPresetProviderRepoProviderResolvers.resolveProviderApiKey()` indeed obtains a real Key through the personal account chain:

```text
OAuth / 业务 access token
        |
        v
getCustomerInfo
        |
        v
个人 organization / project
        |
        v
查找或创建 forge-api-key
        |
        v
copy secret
```

obtains the real Key. But the caller `loadSinglePresetProvider(..., shouldResolveApiKey)` creates
`builtin:zai-coding-plan` / `builtin:bigmodel-coding-plan`, and only an explicit
`refreshCodingPlanApiKey()` opens that branch. The Built-in sync of the ordinary `builtin:zai` / `builtin:bigmodel` explicitly writes an empty Key, waiting for the user to fill it in.

Team Coding Plan does not reuse the above identity chain of "automatically discovering the personal organization/project". It uses the user-selected and validated
`organizationId/projectId` to obtain the team project Key. Individual and Team can share the underlying project Key API, but the identity source, cache key and
credential Owner must stay separate.

So "an underlying capability to fetch a Key automatically exists" and "an account pay-as-you-go API product entry exists" are two different things. The former exists; for the latter staging has no evidence.

### 2.3 Target access boundaries

- `api-key`: the user enters the Key, and the Key is saved to the Personal Provider Config;
- `zhipu-account`: used only for Start, Individual, Team and Off-Peak, which truly depend on an account, a plan or request-time account material;
- `zhipu-account / mode=api-key` is deleted from the official contract;
- `account:zai-api-key` / `account:bigmodel-api-key` are deleted, no longer duplicating the ordinary API Provider;
- `zai-api` / `bigmodel-api` serve as the only manual API Provider of each Family; their fixed Endpoint, API Schema and Built-in
  model members come from Spark Built-in, and Personal saves only the Key and the allowed Overlay;
- `zai-api` / `bigmodel-api` use `zai-family` / `bigmodel-family` respectively, permanently occupying the Family's "pay-as-you-go API" (按量 API) slot,
  and no longer enter the ordinary "Add provider" (添加供应商) candidates;
- The Built-in `enabled=true` of the two Family pay-as-you-go API Providers means being added to the Family config permanently. When the Key is missing it stays visible but with incomplete config and not executable, and does not use
  an automatic write of `enabled=false` to pretend to be complete;
- The Family connection selection's `kind=api-key` points to the above ordinary API Provider, and does not enter the Account Overlay or Account Request Auth;
- Coding Plan's automatic project Key resolution stays in the Coding Plan request credential chain, and cannot be used to prove a nonexistent Account API Provider.
- An Account Provider's plan eligibility is projected only as `access.entitled`, and no longer reuses the Provider top-level `enabled`.

### 2.4 The UI decides display directly from Effective Access

The Provider settings page reads the `access` discriminated union of the Effective Provider Config directly, and adds no
`hideApiKeySection`, `readOnlyEndpoints` or Family-page-specific boolean as a second set of access type facts:

```text
Effective Provider Config.access
        |
        +-- type = api-key
        |      `--> 展示并保存手动 API Key
        |
        +-- type = zhipu-account
        |      `--> 展示账号连接、套餐、额度和自动凭据状态
        |
        `-- 其他 access type
               `--> 按该 access 的正式契约展示
```

A real Account Provider does not show, read or save a manual API Key. Although the Family's "pay-as-you-go API" (按量 API) choice is shown alongside the Account plans,
its details get the API Key form naturally from `access.type=api-key`, and do not pretend to be Account Access.

### 2.5 Product copy

The internal `kind: "api-key"` in the Family connection selection can stay, but the user interface uniformly shows it as "pay-as-you-go API" (按量 API). It explicitly means using the standard pay-as-you-go
model API, where after entering the details the user fills in the Key.

### 2.6 Write boundary

Before writing to the Personal Overlay, the Provider Config Service mechanically rejects a fixed `zhipu-account` Built-in Provider's Personal
`access`. It must not allow an invalid config to be written to disk first and only be rejected, as a whole file, by the Personal Source Schema on the next read.

## 3. Ruled implementation scope

The following is implemented uniformly by [`todo-49-manual-api-key-and-coding-plan-credential-boundary-cutover.md`](./todo-49-manual-api-key-and-coding-plan-credential-boundary-cutover.md);
this file keeps only the research evidence and product rulings, to avoid two Todos becoming execution lists that drift apart.

1. Delete the two fictitious Account API Providers from Built-in, ID constants, Account Resolver, Request Auth, Protocol, UI and tests;
2. Move `zai-api` / `bigmodel-api` into the matching Family group, and have the Family's API Key connection item reference them; the details show the manual-entry form by
   `access.type=api-key`, and the ordinary "Add provider" (添加供应商) no longer lists them;
3. The Welcome manual Key updates the Personal Overlay of the matching Built-in API Provider, and does not write Account Access;
4. Delete `restoreFamilyApiKeyProviderForApiKeyMode` and the duplicate API Key persistence/helper;
5. Account Resolver no longer handles `mode=api-key`; Coding Plan automatic project Key resolution is kept and renamed per its real responsibility;
6. Config Service keeps rejecting the Personal `access` of a real Account Provider;
7. The Family API Key user copy changes to "pay-as-you-go API" (按量 API);
8. Update Provider Settings Design, Access Protocol Design, Feature Graph and Todo 26, retracting the wrong Account API conclusion.

## 4. Verification

- The Family "pay-as-you-go API" (按量 API) page shows and saves the manual Key;
- Ordinary Built-in API Providers and custom API Providers both keep using the official `api-key` chain;
- UI branches read only the Effective `access.type`, and there is no page boolean parameter controlling the same fact;
- Writing Personal `access` for a fixed Account Provider must fail;
- The Welcome manual Key uses the matching Built-in API Provider, creates no custom Provider, and does not enter Account Request Auth;
- In the Registry, the same Family has no two API Providers with identical Endpoint/models that are duplicated only because of a wrong Access assumption;
- `rg` and `dep:refs` prove zero residue of the old Family Key restore helper and Account Key persistence;
- Complete the UI, Provider and Services unit tests and related E2E; run typecheck, lint, format check and `git diff --check`.

## 5. Completion criteria

- No Account API Provider exists without a staging product basis;
- The manual Key belongs only to the single Built-in/Personal `api-key` Provider, and keeps the Family "pay-as-you-go API" (按量 API) product entry;
- The credential source, storage location and UI form of the Coding Plan automatic project Key and the manual pay-as-you-go Key are fully separated;
- No new Family-specific display boolean or second set of Access discriminating facts was added;
- After implementation, cleanup, tests and Design sync are done, commit a Conventional Commit.
