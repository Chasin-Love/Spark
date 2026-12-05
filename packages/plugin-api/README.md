# @zcode-dev/plugin-api

Type definitions for Spark plugin extensions. The package has types only; it has no runtime code.

Type package for Spark plugin extension code. Types only, no runtime code.

## Install

```sh
npm install --save-dev @zcode-dev/plugin-api
```

## Entries

| Import                              | Types                                                        |
| ----------------------------------- | ------------------------------------------------------------ |
| `@zcode-dev/plugin-api`             | `ExtensionContext`, `Disposable`, scopes, views, error codes |
| `@zcode-dev/plugin-api/manifest`    | The manifest `extension` key, slots, grants                  |
| `@zcode-dev/plugin-api/sessions`    | Session projection, session action inputs and results        |
| `@zcode-dev/plugin-api/protocol-v4` | Conversation rows, context composition, generation metrics   |

```ts
import type { ExtensionContext } from "@zcode-dev/plugin-api";

export function activate(ctx: ExtensionContext): void {
  ctx.commands.register("hello", () => ctx.log.info("hello"));
}
```

Use `import type` only. The package has no JavaScript.

## Versions

The package version is the plugin API version of Spark. Set `extension.engines.zcode` in the plugin manifest to the version you build against, for example `"^1.4.0"`.

- A new capability or a new optional field raises the minor version.
- A removed capability or a changed meaning raises the major version.
- Spark loads an extension only when its plugin API version satisfies `engines.zcode`.

The plugin manifest's \`extension.engines.zcode\` takes the version you built with, for example \`"^1.4.0"\`. Spark loads the extension only when its plugin API version satisfies that range.
