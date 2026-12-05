# Windows CUA Runtime Diagnostics and the "Stale Install" Trap

Date: 2026-08-18
Status: landed
Related: `docs/cua/windows-product-runtime.md` (the release contract itself)

## 1. Cause and Conclusion

The initial judgment of this task was "the producer pinned to 72a8487d deleted the Windows host layer". **That judgment was wrong**;
the correct conclusion is:

> `node_modules/@spark/cua` was stuck on an old commit before the pin; the repo source itself has no problem.
> After reinstalling per the lockfile, the unchanged source has zero `tsc` errors and `prepare:windows-cua-helper` packages normally.

This is recorded because the trap will recur: `@spark/cua` is a git dependency, and **changing the pin does not reinstall automatically**.

## 2. How the Misjudgment Happened

The audit read `node_modules/@spark/cua` and took it as "the content the pin points to". The two were not consistent at the time:

```
pnpm-workspace.yaml  catalog: ...zcode-cua.git#72a8487d   ← declared
pnpm-lock.yaml       resolution: {commit: 72a8487d}       ← locked (consistent)
node_modules/...     ← actually installed: old commit from 8/10 (inconsistent)
```

So the same symbol gave opposite conclusions in two places:

| Fact | node_modules (old) | producer main@72a8487d (true) |
|---|---|---|
| `package.json.zcodeCuaRuntime` | none | **present** |
| `dist/windows-helper.js` | none | **present (checked in)** |
| `WINDOWS_DEV_CONTROL_PROTOCOL` | not exported | **present** (`windowsDevHelperMain.ts:17`) |
| controller port in `ports.ts` | none | **present** (`CuaController*` + take/stop) |

All 8 of those TS errors came from this, not from a producer regression. Changes based on the wrong premise were reverted as a whole in
`b99a74dbdf` (the wrongly deleted controller port and the single-source import of protocol constants have both been restored).

### How to Tell (Do This Step First Next Time)

```sh
# Whether install and pin agree: any one of the files field, version or a key artifact is enough to disprove
node -e "console.log(JSON.stringify(require('./node_modules/@spark/cua/package.json').zcodeCuaRuntime))"
ls node_modules/@spark/cua/dist/windows-helper.js
```

If any item does not match the producer repo content at the same SHA, first run `pnpm install --frozen-lockfile`,
and **do not** delete interfaces on the consumer side to accommodate it. CI installs cleanly from the lockfile every time, so this kind of illusion appears only locally;
changing the repo to fit an illusion bakes a local environment problem into the code.

## 3. The Two Improvements Actually Kept

Both are unrelated to the misjudgment above and are diagnosability gaps that stand on their own.

### 3.1 Log Runtime Resolution Failures

`resolveWindowsCuaRuntime` has 13 stable failure reasons (`missing-native-addon` /
`artifact-integrity-mismatch` / `incompatible-runtime-manifest` ...), which were all passed as is by
`createWindowsCuaHelperHost` to the caller and then swallowed: the user only saw "Not loaded" in the settings page.

```
start() ──▶ getHost ──▶ resolveRuntime() ──✗ reject
                             │                 │
                             │                 └─▶ logger.error(reason, artifact, …)  ← new
                             ▼
                        (cached rejection)
start() called again ──▶ reuses the same promise ──▶ no duplicate log
```

- `catch` wraps only `resolveRuntime()` itself. The `assertActive` throw in the later `then` is a `stop()` race,
  not a resolution failure, and mixing it into the same log would mislead.
- The payload is only `reason / artifact / errorName / message`. Resolution happens before the token mint and named pipe,
  so the payload naturally contains no secrets; a test case pins this ordering guarantee as a regression assertion.
- `createWindowsCuaHelperHost` therefore needs to be exported (so tests can inject a logger and a stub host).

### 3.2 Build-Time Contract Errors Identify Themselves

`readProducerRuntimeContract` used to pack eleven conditions into one `if`, throwing only the single line
`invalid zcodeCuaRuntime Windows artifact path contract`. It is now split into per-condition checks, and the error contains
**package name@version, source directory and the specific unmet item** (missing `zcodeCuaRuntime` / wrong `schema` / illegal path).

The value is confirmed by this very incident: had the error said clearly "`@spark/cua@0.5.2` at
`<path>`: `zcodeCuaRuntime is missing`", the stale install would have been exposed on the spot and not misread as a producer regression.

### 3.3 Standard dev Startup Adds the Windows-Side Runtime Root

`scripts/dev-desktop-env.mjs` has always injected `SPARK_CUA_BUNDLED_HELPER_APP_PATH` for macOS
(binding the Helper.app built from this checkout), and injected nothing for Windows. So the host fell to the product branch to read
`process.resourcesPath`: under dev that is `node_modules/electron/dist/resources`, which in practice holds only
`default_app.asar`：

```
                     ┌ macOS: SPARK_CUA_BUNDLED_HELPER_APP_PATH → Helper.app inside checkout  OK
pnpm dev:desktop ────┤
                     └ Windows: no injection → resourcesPath = electron/dist/resources
                                        → no tools/cua-helper → invalid-runtime-manifest  FAIL
```

As a result, Windows computer use is always unavailable in a standard dev startup, relying on developers remembering to set
`SPARK_CUA_DEV_ROOT` themselves (`docs/cua/windows-source-development.md` documents it, but that is a source development manual,
not something everyone who runs dev reads).

Add `scripts/dev-desktop-cua-env.mjs`, which by default binds `SPARK_CUA_DEV_ROOT` to
`<repo>/node_modules/@spark/cua`, the version the catalog pin points to, from the same source as product staging.
Boundaries:

- When a developer sets it explicitly, their value is **always** respected (the case of pointing to their own producer checkout is unchanged);
  pure whitespace is treated as unset, consistent with the runtime side.
- Only the default of the dev startup script is added; the runtime side's existing boundary of "only recognize `SPARK_CUA_DEV_ROOT`, do not search adjacent directories,
  do not fall back to installed package resources" is untouched.
- The dependency repo's `.npmrc` `node-linker=hoisted` makes that path a physical directory. With an isolated linker it is a
  symlink, and resolution fails closed with `development-root-not-found`, with the reason explained by the log in 3.1.


## 4. Items Re-checked and Confirmed "Not a Gap"

- **The orphan reaper runs only on darwin**: correct. Windows child processes have a `--parent-pid` watchdog as a backstop,
  so no boot-time scan for leftovers is needed.
- **The installer is only on darwin**: correct. Windows uses `resources/tools/cua-helper` inside the installer package, with no download source.
- **The Windows settings surface has only a toggle**: locked by `2026-08-17-cua-settings-surface-minimization.md`.
  Taking the runtime reason through to the UI would overturn that spec and needs a separate review; not touched this time.
