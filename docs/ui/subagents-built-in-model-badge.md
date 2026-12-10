# Built-in Subagent Model Control

Settings shows the same inline model control for built-in and plugin subagents, while other fields stay read-only.

- `general-purpose` inherits the parent session's main model by default.
- `Explore` inherits the parent session's main model by default.
- After the user picks a specific model, it is written to the built-in model override.
- Clearing the override restores the built-in default behavior.
- Thinking level and Draft both read the target Environment's Selection View; the App metadata/catalog dual-source backfill is no longer used.
- Load failure and explicit unavailability are kept separate; only when the current ready candidates lack the original model does it prompt "select a model", without clearing the persisted intent.
- Built-in agents do not show edit, delete, enabled switch, prompt editor or tools editor.
- User subagents keep the existing model summary display.
- A plugin subagent's "inherit default" means deleting the user override and returning to the plugin Markdown's model declaration; only without a declaration does it inherit the parent model.
  The row does not repeat the model badge inline, the row is not clickable into editing, and the override is not written to the plugin directory.

```text
Target Environment Selection View
                  |
                  +--> ready --> Same candidate and tier source
                  |
                  `--> loading / error --> Keep intent, distinguish loading from failure
```

Actively picking a new model uses its highest tier; historical missing tiers are not auto-filled. Built-in and plugin overrides write a complete ModelSelection in one go;
a failed save rolls back the combination, a failed refresh after a successful save does not roll back. Full contract: `docs/subagents-built-in-model-overrides.md`.
