# Model Capability Resolution (historical design, retired)

> This doc originally described the old implementation in which `models.dev`, the Model Catalog, config overrides and per-modelId default policy together inferred model capability.
> That implementation was retired by Provider Refactor, and cannot serve as the basis for current code or new features.

The only chain of facts today is:

```text
Spark Built-in Model Config Rules
              +
Personal Model Config Rules
              |
              v
Effective Model Config
              |
              v
Provider Registry lookup / validate
              |
              v
ModelFactory
              |
              v
Active Model.properties / optionSpecs / options
```

The current implementation must not:

- fill in runtime capability from `models.dev`, the Model Catalog or remote model metadata;
- infer context, reasoning, input/output format or request parameters from a specific modelId in production code;
- let Runtime Config, Turn, the Adapter Registry or the UI capability map keep a second copy of model facts;
- let the old `modelCatalog.overrides` enter the current Config, Registry or Runtime.

Published old CLI Provider/Model JSON is read only at the private parsing boundary of the one-time importer, and is immediately converted into Personal Provider
Config and Personal Model Config Rules.

For the current spec see:

- [`configuration.md`](../../../../../docs/working-memory/provider-refactor/design/registry/configuration.md)
- [`registry.md`](../../../../../docs/working-memory/provider-refactor/design/registry/registry.md)
- [`model-creation.md`](../../../../../docs/working-memory/provider-refactor/design/registry/model-creation.md)
- [`contract.md`](../../../../../docs/working-memory/provider-refactor/design/model/contract.md)
