# Todo 33: Personal Provider Config as a Separate File and Retiring the Old Store

> Status: completed
>
> Date: 2026-08-28
>
> Source: Provider Refactor pre-launch review of config storage
>
> Related tasks: [`Todo 06`](./todo-06-config-storage-envelope-repository-privatization.md),
> [`Bugfix 05`](./bugfix-05-personal-config-worker-refresh.md)

## 1. Problem

Today the Personal Provider Config lands by default in `config.json` in the Environment config directory. That file name is also used by the old ZCode/CLI <!-- spark-brand-keep: compat statement about the old CLI, accurate history -->
combined config, so the official Personal file, the Legacy Importer input and other product configs collide in physical naming. To rewrite the old format in place on the same file, the Repository also
introduced the `pre-provider-v1` backup and corruption recovery overwrite.

In addition, `model-providers.json`, whose writes were already retired, is still used by the Desktop Legacy Reader as a fallback input; Remote Workspace may also carry the Coding Plan API Key from that
old Store. Neither of these two compatibility chains is part of the launch target.

## 2. Final ruling

Personal Provider Config and Personal Model Config Rules are stored together under the config directory of their Environment, in:

```text
provider_config.json
```

The file content keeps using the Repository-private version envelope:

```text
schemaVersion
providerOrder
providers
modelConfigRules
```

`provider_config.json` is the only official Personal Provider/Model Config file. `model-selection.json`, Spark Built-in
Active/LKG, Account Config, and the other `config.json` files used by MCP/Plugin/Hook all stay separate.

This feature has not launched yet, therefore:

- Do not recognize or migrate the Provider v1 intermediate format that the current development branch once wrote into `config.json`;
- Do not read `model-providers.json`;
- Do not migrate the Coding Plan API Key from the old Provider Store;
- Do not generate migration backups;
- Do not delete or rewrite Legacy `config.json`; it serves only as a one-time read-only input for already published old configs.

## 3. Migration and process responsibilities

### 3.1 Desktop / Web Host Environment

```text
Local Host Provider Runtime.start()
        |
        v
锁定 provider_config.json
        |
        +-- 已存在 --> 读取正式文件
        `-- 不存在 --> 只读旧 config.json
                         |
                         v
                    转换为稀疏 Personal Overlay
                         |
                         v
                    原子写 provider_config.json
        |
        v
Host Registry ready
        |
        v
允许派发 Agent Runtime Env / 启动 Worker
```

Each Desktop window owns one Local Host; multiple windows may share the same Environment config directory. The first migration must re-check existence inside the target file lock,
so that concurrent initialization by multiple Hosts is idempotent. The Host must finish Provider Runtime initialization before dispatching the official path to the Agent.

### 3.2 Desktop Agent Worker

The Agent Worker dispatched by Desktop reads `provider_config.json` only through `SPARK_PERSONAL_PROVIDER_CONFIG_FILE`. It does not hold
the Legacy Importer and takes no part in migration; when long-lived it keeps using the content-revision polling of Bugfix 05 to track external writes.

### 3.3 Standalone CLI

The Standalone Prompt CLI/TUI is the composition root of its own Environment. When `~/.spark/v2/provider_config.json` is missing, it only reads the existing
CLI user `config.json` and performs a one-time import. The protocol Worker path still reads only the official file.

## 4. Repository semantics

- The default target file name is unified as `provider_config.json`; explicitly injected test/host paths remain supported;
- The first read completes "existence check -> Legacy import -> atomic write" inside the target file lock;
- The Legacy Reader treats the source file as nonexistent only when the read returns `ENOENT`; IO, JSON parse and schema validation failures must be thrown to the
  Repository as errors, and must not be turned into an empty Provider list. On a read failure, keep the existing in-memory degradation and the recovery callback,
  and do not create `provider_config.json`; a write command that hits the same failure must fail, to prevent a first-migration error from being permanently frozen into an empty config.
  The next read can try the import again; do not add timeout compensation, a second migration state or old-file watching.
- A Legacy read error contains only the source path, the failing stage, the system error code or the validation field path, and does not contain the raw JSON, credential values or the
  raw parse error. It is recorded by the host's existing `onPersonalConfigRecovery`; the error content must not leak the original text through cause.
  This boundary applies equally to the Desktop / Web Host, and the delivery semantics of the Worker and mobile live messages are unchanged.
- The Legacy source file always stays unchanged, so delete `backupPersonalProviderConfigBeforeMigration`, `backupFilePath` and all of the
  `.pre-provider-v1-*.bak` behavior;
- A future `schemaVersion` migration of the official file is committed directly through an atomic write, without creating an extra backup;
- A corrupted official file must not be disguised as Legacy input. The Repository keeps the original file, degrades to an in-memory empty Personal Overlay and reports the error, and does not overwrite the user's file just to
  make it ready;
- The Repository's own-process `update()` still publishes `updated` immediately; other processes poll only the content revision of `provider_config.json`;
- Later changes to the old `config.json` or `model-providers.json` must not trigger a Registry refresh.

## 5. Old chain cleanup

### 5.1 `model-providers.json`

- Delete the file fallback, the multi-version parsing of the old Store and the related logs in the Desktop Legacy Reader;
- The remaining Legacy Reader only expresses "read the Provider from the old Spark `config.json`", and is renamed by its responsibility;
- Delete the tests and helper types that cover only `model-providers.json`;
- Do not watch, migrate or delete files that may remain on disk.

### 5.2 Account Coding Plan Key

- Delete `legacyAccountProviderApiKeyLoader`;
- Delete the `loadLegacy` parameter of the Account Credential Store/Service;
- Delete the Key reading of Remote Workspace from the old Provider Store;
- The current account Key is read only from the account-scoped Credential Store, and when missing it is resolved through the current OAuth/server and written to the official credential store.

## 6. Path coverage

Must be changed uniformly:

- The default Personal Config path of the Desktop Local Host;
- The `SPARK_PERSONAL_PROVIDER_CONFIG_FILE` that the Host dispatches to local/remote Agents;
- The `~/.spark/v2/provider_config.json` of the Standalone CLI;
- The Provider Config seed of Desktop E2E;
- The path and migration tests of Provider Node, Services, CLI and Desktop.

Do not rename other `config.json` files in bulk. The following files explicitly do not belong to this Todo:

- `~/.spark/cli/config.json`；
- workspace `.spark/config.json`；
- MCP, Plugin, Hook, Command and Skill configs;
- `model-selection.json`；
- Spark Built-in Active/LKG files.

## 7. Test plan

Write failing tests first, then change the production implementation:

1. Desktop/Services default to `provider_config.json` in the same directory;
2. Standalone CLI defaults to `~/.spark/v2/provider_config.json`;
3. When the target does not exist, import once from the old `config.json`, the old file bytes stay unchanged and no `.bak` is produced;
4. When the target exists, the Legacy Importer is not called;
5. `model-providers.json` is not read even if it exists;
6. Two Runtimes starting concurrently for the first time produce only one complete official file;
7. The Host has already completed Personal initialization before the Agent Runtime Env is dispatched;
8. When two Repositories point to the new file, an official atomic write still refreshes the observer within one polling cycle;
9. A change to the old file does not trigger a Personal change;
10. When the Account Credential Store/Service lacks the current Key, it no longer reads the old Provider Store;
11. Desktop Provider Settings save, restart and connection test keep using the same new file;
12. macOS, Windows and Linux paths are all composed through Node `path` and do not depend on the separator.

## 8. Completion criteria

- The production default path no longer contains a Personal Provider `config.json`;
- Production code no longer reads `model-providers.json`;
- Production code has no old Coding Plan Provider Key Loader or `loadLegacy` credential parameter;
- Personal Provider Config migration backups are no longer created;
- Host/Worker/Standalone use the same `provider_config.json` for the same Environment;
- Personal content-revision polling, the active refresh on connection test and the Active Model freeze semantics are unchanged;
- Targeted tests, related E2E, `pnpm typecheck`, `pnpm lint` and the format check of modified files pass.

## 9. Implementation result

- `PERSONAL_PROVIDER_CONFIG_FILE_NAME` becomes the fact of the official file name shared by the Host, Services and Standalone CLI; the Desktop
  E2E seed and fixtures switch to `provider_config.json` in sync;
- The Repository's Legacy importer is called only when the target is missing, and completes the import and atomic creation inside the target file lock; an existing official file
  is no longer treated as unversioned input, and `.bak` is no longer generated or restored; an invalid official file is left as is and degrades to an in-memory empty Overlay;
- The Local Host waits for Provider Runtime initialization before dispatching the Agent Runtime Env, and the Worker receives only the official file path and keeps using
  content-revision polling;
- The old Reader was renamed by its remaining responsibility to `legacyZCodeConfigProviderReader`, and reads only the published old `config.json`; references to
  `model-providers.json` in production source dropped to zero;
- `legacyAccountProviderApiKeyLoader`, the `loadLegacy` parameter of the Credential Store/Service and the old Key
  carrying in Remote Workspace were all deleted;
- Targeted tests for migration, paths, concurrency, bad files, structure gates, Credential and CLI/Bootstrap pass; the root `pnpm typecheck`,
  `pnpm lint` and the full `pnpm test:unit` pass. The full result is 1487 files passed and 1 skipped, 12675 tests passed and
  25 skipped.
