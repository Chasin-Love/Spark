# Client Config remote model fact sync (removed)

> Status: deprecated since the Provider M3 closeout of 2026-08-22.
>
> Current design fact source: `docs/working-memory/provider-refactor/steps/03-staging-integration.md`.

## Conclusion

`/api/v1/client/configs` is no longer the fact source for Provider / Model Registry. The old protocol's
`builtinProviders`, `providers`, `builtinModels` and `magic_name` have been removed from the client parsing and sync chain,
no longer written into Personal Provider config and no longer providing model capability fallback for Runtime, Catalog or Workspace Snapshot.

Static config now has exactly two explicit paths:

```text
Spark Built-in Provider Config
    -> Account Provider Config
    -> Personal Provider Config
    -> Effective Provider Config

Spark Built-in Model Config Rules[]
    + Personal Model Config Rules[]
    -> Effective Model Config Rules[]
    -> applied to the Effective Provider Config
    -> Effective Model Config
```

Where:

- A Provider's model membership, Endpoint, API type and runtime visibility are expressed by the Provider Config;
- context, max output, modalities, reasoning and API parameter mapping are expressed by the Model Config Rules;
- The Account API may still return account-state `models[]` for Built-in account Providers, but provides no static model capabilities;
- The Personal Provider Config takes effect last;
- A specific model's reasoning behavior is no longer special-cased in source or pushed by remote regex; it is declared by Built-in / Personal Rules.

## `/client/configs` retained boundary

The API keeps carrying remote product config like merchandising, risk control, forced upgrade, Agent rollout and product feature switches. It may still provide
`offPeak.enable_offpeak_task`, but no longer provides off-peak task model membership or model capabilities.

The current off-peak task chain:

```text
The models of Built-in Provider `builtin:offpeak-idle-plan`
    + Effective Model Config
    -> the create form and runtime model static facts

A single off-peak execution binding
    -> access materials like Endpoint, JWT, Coding Plan key and ticket
```

`builtin:offpeak-idle-plan` uses `executionOnly: true`, never entering normal model selection or Provider Settings.
The server still makes the final call on the model whitelist, account eligibility and request authorization.

## Historical note

The old implementation merged remote model facts into local Providers, using `modified` / `deletedModels` to handle user overrides and deletions.
That sync, tombstone and fallback semantics has exited and must not be reintroduced as a compatibility path. When model facts need to be added or adjusted,
modify the Spark Built-in Provider Config / Spark Built-in Model Config Rules, or let the user override through Personal Config.
