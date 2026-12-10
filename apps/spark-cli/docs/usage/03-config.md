# 03 · Configuration

## Two kinds of config files

The current source manages model config and run config separately:

```text
Personal provider, model selection -> ~/.spark/v2/provider_config.json
Run, permissions, MCP, hooks, plugins -> ~/.spark/cli/config.json
Project run settings -> <project>/zcode.json, <project>/.spark/config.json
Account login credentials -> credential store, not exposed as ordinary model config
```

`SPARK_DATA_BASE_DIR` changes the data base directory for provider/credentials and so on. The personal model file can be specified explicitly with `SPARK_PERSONAL_PROVIDER_CONFIG_FILE`. Paths and compatibility entries may differ between builds, so first check the behavior of this CLI.

The run config is generally layered from the built-in defaults, user, project, environment variables and entry parameters. The user config of an MCP server with the same name has higher priority; a project hook must also pass a separate workspace trust. No single "later write overrides earlier write" rule can summarize all fields.

## Personal model config example

The following is the current file format. It is used for a custom OpenAI Chat Completions compatible service; the address, model name and Key must be replaced. The spelling of `api.baseUrl` differs from `options.baseURL` in the old format.

```json
{
  "schemaVersion": 1,
  "config": {
    "providerConfigRules": {
      "providerRules": [
        {
          "providerId": "example",
          "providerName": "Example API",
          "config": {
            "group": "standard-personal",
            "access": { "type": "api-key", "apiKey": "REPLACE_WITH_API_KEY" },
            "api": {
              "type": "openai-chat-completions",
              "baseUrl": "https://api.example.com/v1"
            },
            "personalModelIds": ["example-model"]
          }
        }
      ]
    },
    "modelConfigRules": {
      "providerModelRules": [],
      "manualProviderModelRules": []
    },
    "defaultModelSelection": {
      "providerId": "example",
      "modelId": "example-model"
    }
  }
}
```

The supported API types are `openai-chat-completions`, `openai-responses`, `anthropic-messages`. The service must support the selected protocol and the tool calls the task needs. Model capabilities, reasoning options and output limits are also constrained by the model rules; do not assume all options are compatible just by changing a model name.

A custom API Key can be written by the launcher from a controlled credential source into a temporary config. That file contains a plaintext Key, so its file permissions should be restricted, and it should not be committed to Git or put into the evaluation result archive. Config reading does not promise `${ENV}` substitution on the `apiKey` string.

`providerModelRules` is used for model rule overrides; `manualProviderModelRules` is used for a complete manual model definition, and the same provider/model cannot appear in both at once. For the exact schema see [provider file codec](../../../../packages/provider-node/src/provider-config-file-codec.ts) and [model rules](../../../../packages/provider/src/config/rule-data-schema.ts). The `options` of the default model selection can save the options the model supports, and must not fill in a reasoning level the model does not support.

## Migrating from the old config

Old builds used `model` and `provider` in `~/.spark/cli/config.json`. When the personal model file does not exist, the current standalone CLI tries a one-time import of the old user config; it does not overwrite the personal file again on every launch.

```text
Personal model file does not exist -> try to import the old user config -> save the personal config
Personal model file already exists -> read the personal config -> later changes go to the personal config
```

Therefore, after the migration, continuing to edit `model`/`provider` in the old file is not a reliable way to switch. The project-level old provider and the old `SPARK_MODEL`/`SPARK_API_KEY` environment variables also cannot be treated as a general override entry of the new format. In the current code `SPARK_BASE_URL` is also related to the product service endpoint, so do not fill the model API address into it in place of `api.baseUrl`.

The old model config may contain fields that cannot be migrated; when an error is found, first keep the original file and look at the diagnostics, and do not delete the personal config to force the import again and again.

## Run config example

```json
{
  "features": { "mcp": false, "subagent": false, "memory": false, "skill": false },
  "memory": { "use": false },
  "plugins": { "enabled": false },
  "skills": { "enabled": false },
  "hooks": { "enabled": false },
  "ui": { "locale": "zh-CN" },
  "modelStream": { "idleTimeoutMs": 600000 }
}
```

This is an evaluation config that reduces extension interference, not a general feature default. A task that needs MCP, skills or plugins should enable them explicitly and record the config. JSON does not support comments. A wrong field may invalidate the whole config or cause part of it to be skipped, so "the process started successfully" cannot be taken as proof that the config took effect.

## Environment variables and network

Common run variables include `SPARK_STORAGE_DIR`, `SPARK_SESSION_DB_PATH`, `SPARK_LOG_DIR`, `SPARK_LOG_CONSOLE=1`, `SPARK_HTTP_PROXY`, `SPARK_NO_PROXY`, `SPARK_AGENT_CA_CERT` and `SPARK_MAX_TOOL_CONCURRENCY`. `SPARK_LOG_LEVEL` is not a supported log level setting.

The CLI looks for `.env` upward from the effective working directory, and existing environment variables are not overwritten. Do not leave an unexpected `.env` in the evaluation workspace or its parent directories. Use `network.httpProxy` or `SPARK_HTTP_PROXY` to configure the CLI network; do not assume that all the caller's standard proxy, certificate or telemetry variables will enter the runtime as they are.

Complete isolation must consider the user directory, the data base directory, the working directory and the existing environment variables together, see [Batch tasks](13-automation.md).
