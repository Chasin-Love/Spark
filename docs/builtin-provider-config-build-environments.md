# Built-in Provider Config Dual-Environment Packaging

For day-to-day template and model maintenance see the [maintenance entry](./builtin-provider-maintenance/README.md); this doc keeps maintaining the build and environment-conversion contract.

## Ownership and Boundary

The build tooling alone owns config selection, reading the existing `SPARK_ENV=test|production`.
Explicit environment variables win; when unset, read the repo's existing .env environment files, then default to test.
`NODE_ENV` only affects which set of .env files is read; it does not directly decide the product environment. An illegal non-empty SPARK_ENV errors.

| Product environment | Repo source file |
| ---------- | --------------------------------------- |
| production | config/provider/zcode-builtin.json      |
| test       | config/provider/zcode-builtin.test.json |

Both are complete Releases. The production file is the only edit source; the test file is
generated and committed by `pnpm provider:config:sync-test`, its revision tracking the production file.
`pnpm provider:config:check-test` only checks whether the generated result is stale and writes no files; included in unit tests.
Does not change the Release Schema, personal Overlay, Registry, or account/model selection.

## Test Config Generation Rules (Todo147)

Against `staging_backup@790884b1ce`, convert only the following model addresses of the `zhipu-account` Provider:

| Production Base URL | Test Base URL |
| ---------------------------------------------- | ------------------------------------------------------ |
| https://api.z.ai/api/anthropic                 | https://api.z.ai/api/anthropic                 |
| https://open.bigmodel.cn/api/anthropic         | https://open.bigmodel.cn/api/anthropic                  |
| https://zcode.z.ai/api/v1/zcode-plan/anthropic | https://zcode.z.ai/api/v1/zcode-plan/anthropic |
| https://zcode.z.ai/api/v1/off-peak/anthropic   | https://zcode.z.ai/api/v1/off-peak/anthropic   |
| https://zcode.z.ai/api/v1/highspeed/anthropic  | https://zcode.z.ai/api/v1/highspeed/anthropic  |

- Regenerate from the complete production config each time; no incremental edits to the old test config; no second copy of model capabilities maintained.
- Manual templates, third-party addresses, key-management links and similar fields are kept verbatim; an unrecognized new account address fails loudly, requiring the mapping to be filled in, never silently hitting production.
- For site rules hitting the production addresses above, keep the original rule and generate a rule for the test URL after it.
  One rule describes one site; model matching, API type, capabilities, Map and relative order are all inherited.
  The production rules are kept because the manual API templates in the test package still point at the production official entry.
- Write the generated file only after full Release validation; no network, no user-data migration, no online publishing.
- The build still only reads the selected file and does not implicitly rewrite source files during parallel builds; sync first, then build, reusing Todo146 cache inputs.

```text
Edit production JSON → sync script (account URL mapping + derived site rules) → test JSON
                       ↓ validate the generated result
                  Original dual-environment packaging flow
```

Signature admission additionally adds the exact hostnames `api.z.ai` and `zcode.z.ai` to the existing Adapter;
`bigmodel.cn` is already covered by the existing `*.bigmodel.cn`. It does not expand to all of `*.z.ai`,
nor change other consumers of the public Family classification tool. Unrelated to the product-environment switch; judged solely by actual URL.
The unsigned exceptions for account Start/Off-Peak take priority over the domain; personal/team and explicit plan keys keep using the original entry.

```text
SPARK_ENV + corresponding full JSON
             |
             v
Common build entry: pick file, full Release decode validation
             |
       +-----+--------------------+
       |                          |
       v                          v
Desktop / CLI / SEA resources     HTTP / Remote / Server CLI embedded constants
       |                          |
       +------------+-------------+
                    v
          Original Built-in Source / Registry
```

Desktop resources stay `resources/config/provider/zcode-builtin.json`; CLI is
`dist/provider/zcode-builtin.json`; the SEA key stays `zcode-provider/zcode-builtin.json`.
Server keeps the original JSON compile-time constants. Dev-mode Desktop locates the repo source files from the same compile environment.
Explicit config-path injection priority is unchanged.

A read/parse failure terminates the build outright; cross-environment fallback is forbidden. Reuse the existing Release decoder,
no second Schema is maintained. The build tooling only reads local files and never downloads config over the network.

When loading the Release decoder cross-platform, the filesystem path must be converted to a `file:` URL before being handed to
`tsImport`, so a Windows drive letter is not read as a protocol by the ESM loader. Both environments share this entry,
without changing config selection, validation or the no-cross-environment-fallback policy.

## Cache and Timing

- Ordinary CLI, Desktop and Server builds still run the original flow; no new cache layer.
- bootstrap rebuilds the Agent JS each time, and the same CLI build validates and refreshes the adjacent config resources, preventing the Source Server archive from carrying an old Agent.
- Turbo's CLI build and build:desktop-agent include SPARK_ENV, the relevant .env, both configs and the shared build tooling.
- The Desktop E2E build fingerprint includes the shared tooling and config inputs; existing environment fingerprints keep being reused.
- The remote Server already embeds config into JS; the existing source hash / artifact hash naturally makes config changes trigger repackaging.
- Do not select environments by overwriting repo source files; parallel builds of different environments must use their own worktrees/output directories,
  and no new guarantee of concurrent writes to the same dist is added.

Online config publishing, revision/LKG selection and endpoint isolation are unchanged: this change only decides the in-package initial config.
The desktop continuous and mobile shared-host/replayable chains have no state, protocol or execution-authority changes.

## Verification

Use temporary Releases with different content to distinguish environments, covering missing/bad JSON/bad Schema, environment priority,
rebuild and config refresh with existing JS, same-environment content updates, SEA resources and the final embedded artifacts. Decode both real configs separately.
Do not replace environment-selection assertions with "the two files are currently identical so the test passes", and do not require real model requests.

Shared build-entry tests and test-environment config sync tests are maintained in separate files: `builtin-provider-build.test.ts`
runs only the shared build contract; `builtin-provider-test-config-sync.test.ts` runs the Node tests of the internal sync script.
The latter is excluded by file together with the sync script and its script tests; the shared build tests are kept as-is on open-source export,
with no parameterized cases deleted via patches and no skipping-when-file-missing replacing closed-side validation.
