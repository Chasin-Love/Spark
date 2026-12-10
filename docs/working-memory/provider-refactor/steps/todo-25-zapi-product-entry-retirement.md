# Todo 25: ZAPI product entry and dedicated compatibility retirement

> Status: done
>
> Date: 2026-08-27
>
> Prerequisites: builds on Todo 21's completed Spark Built-in Config / Registry authority chain; does not change generic Provider, Model,
> Account Family, or remote workspace model selection semantics.

## 1. Product ruling

`builtin:zapi` is no longer a Provider in the Spark product. The settings page, model selection, runtime, Telemetry, current shared types, current docs, and tests
must not keep presenting ZAPI as an available entry, nor may the Renderer statically fabricate a placeholder Provider when the target Host Registry lacks it.

After removal, the fact chain is:

```text
Spark Built-in Release / Personal Config / Account Overlay
                       |
                       v
              Target Host Registry
                       |
                       v
            Settings / Model Selection

The Renderer no longer maintains the builtin:zapi identity or intranet visibility gating.
```

## 2. Removal scope

- Remove ZAPI from the current `BUILTIN_MODEL_PROVIDER_IDS` and `BuiltinModelProviderId`;
- Remove the settings page's static ZAPI Preset, empty state, internal visibility Hook, dedicated icon/name/URL, and model selection display special-casing;
- Remove the ZAPI-only internal-only gate, Runtime Override, Vite injection, and their tests;
- Remove the ZAPI Telemetry label, Composer family special-casing, and other runtime hardcoding;
- The Desktop and CLI Legacy Provider importers recognize historical `builtin:zapi` and drop it directly, never migrating it into a Personal Provider
  or Environment Configured Default; the old ZAPI Anthropic Endpoint, model format, and Reasoning normalization special cases are removed with it;
- Current Design, settings notes, and product docs drop the ZAPI entry description; the Changelog, historical implementation logs, and archived plans stay as historical evidence;
- Tests that used ZAPI as an arbitrary Provider ID switch to neutral test IDs, so tests stop implying product support.

The generic `SystemService.probeIntranet`, intranet dependency download address, and `INTRANET_MACHINE_HOST` do not belong to ZAPI and stay.

## 3. Compatibility boundary

- No ZAPI alias, hidden entry, Feature Flag, or re-enable path is provided;
- The Bundled Config currently has no ZAPI, and no tombstone Provider is added;
- If a Remote / Active / LKG Release contains `builtin:zapi`, the whole Release is treated as incompatible and falls back to another compatible candidate;
- ZAPI in old physical configs is ignored at the one-shot importer boundary; other Providers migrate unchanged;
The remote Spark Built-in Release should stop shipping ZAPI. Clients no longer create ghost entries for the missing ZAPI.

## 4. Acceptance

- Current source code, production configs, and non-historical docs no longer contain the `builtin:zapi` / `ZAPI` product entry;
- `isBuiltinModelProviderId("builtin:zapi")` returns `false`;
- The Settings Preset list does not contain ZAPI;
- When a Legacy Store contains both ZAPI and plain Providers, only the plain Providers are imported;
- Desktop, Web, and Remote Settings only consume the target Host Registry and never run the ZAPI intranet probe;
- Targeted unit tests, `pnpm typecheck`, and `pnpm lint` pass.

## 5. Implementation results

- ZAPI was removed from the current Built-in identity, Settings Preset, model selection display, Telemetry, and Composer;
- The ZAPI-specific internal-only gate, Renderer Hook, Runtime Override, and Vite injection were removed;
- Spark Built-in Release decoding rejects Remote, Active, or LKG candidates containing the retired ID, preventing an old remote config from republishing ZAPI;
- The Desktop Legacy Store Reader and CLI importer keep only the private retired ID, dropping old ZAPI
  Providers and default selections directly before any normalization;
- The current Provider, intranet probe, settings page, and model selection docs are synced; historical logs and the Changelog are not rewritten;
- Bootstrap targeted tests 39/39 and the ZAPI Legacy remote authority cases passed; the post-Todo-24 closeout CLI
  Provider/Adapter/Bootstrap merged regression passed 228/228;
- Root `pnpm lint` has 0 errors (34 pre-existing warnings), and root `pnpm typecheck` passed;
- The root full Unit suite was only blocked by two unrelated Windows ZIP cases from the host lacking the system `zip`; after adding the compatible command in isolation, those passed 17/17;
- The targeted format check on this round's changed files passed; root `pnpm fmt:check` is still blocked by the repo's pre-existing binary files and an Electron upstream example HTML parse error.
