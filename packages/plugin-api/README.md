# @forge-dev/plugin-api

Type definitions for Spark plugin extensions. The package has types only; it has no runtime code.

Type package for Spark plugin extension code. Types only, no runtime code.

## Install

```sh
npm install --save-dev @forge-dev/plugin-api
```

## Entries

| Import                              | Types                                                        |
| ----------------------------------- | ------------------------------------------------------------ |
| `@forge-dev/plugin-api`             | `ExtensionContext`, `Disposable`, scopes, views, error codes |
| `@forge-dev/plugin-api/manifest`    | The manifest `extension` key, slots, grants                  |
| `@forge-dev/plugin-api/sessions`    | Session projection, session action inputs and results        |
| `@forge-dev/plugin-api/protocol-v4` | Conversation rows, context composition, generation metrics   |

```ts
import type { ExtensionContext } from "@forge-dev/plugin-api";

export function activate(ctx: ExtensionContext): void {
  ctx.commands.register("hello", () => ctx.log.info("hello"));
}
```

Use `import type` only. The package has no JavaScript.

## Versions

The package version is the plugin API version of Spark. Set `extension.engines.forge` in the plugin manifest to the version you build against, for example `"^1.4.0"`.

- A new capability or a new optional field raises the minor version.
- A removed capability or a changed meaning raises the major version.
- Spark loads an extension only when its plugin API version satisfies `engines.forge`.

The plugin manifest's \`extension.engines.forge\` takes the version you built with, for example \`"^1.4.0"\`. Spark loads the extension only when its plugin API version satisfies that range.
