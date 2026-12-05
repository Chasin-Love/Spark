# Option Map Writing Style

> Status: ruled, 2026-09-09. Applies to writing and reviewing Built-in-specific and fallback Option Maps.
> This doc only rules the expression writing style and display layout, not migration, historical compatibility or feature rework strategy.

## 1. General principles

Simplify expression logic, but never compress structure. Readability inside the settings page text box is the standard, not the JSON config file's physical line count.

- Nested objects expand by level with a uniform two-space indent; sibling fields go on separate lines.
- A simple, non-nested ternary stays on one line, never mechanically split into three.
- Complex or nested conditions break lines by branch, with the indent showing ownership; when too long, split by semantics, never relying on the text box's soft wrap to show structure.
- A simple single-level object may stay on one line; not every Map must be expanded.

```js
{
  "thinking": {
    "type": reasoningLevel == "enabled" ? "enabled" : "disabled"
  }
}
```

Simple single-level object:

```js
{"max_tokens": maxOutputTokens}
```

## 2. Put conditions where the difference is

- When only field values differ, share the object structure and sink the condition into the corresponding fields.
- When a branch changes whether a field exists or the object structure, keep the object-level branch; never stuff unrelated fields in just to write fewer branches.
- Never repeatedly expand nearly identical full objects.

When an object branch is needed, for example:

```js
reasoningLevel == "disabled"
  ? {
      "thinking": {
        "type": "disabled"
      }
    }
  : {
      "thinking": {
        "type": "adaptive"
      },
      "output_config": {
        "effort": reasoningLevel
      }
    }
```

The examples only show the structural writing style; not every model must use these fields or tiers.

## 3. Pass through when possible

When the value the target field accepts matches the owning Option's value, use the variable directly instead of listing synonymous condition chains like `low → low / high → high / max → max`. Convert only when the off state or the interface values differ.

Variables use the owning Option's formal name, e.g. `reasoningLevel`, `maxOutputTokens`; never introduce a vague generic `value`.

## 4. Where the layout lives

- Line breaks and indents live in the Built-in Map source string; in the JSON file they may appear as `\n` escapes.
- The GUI shows the source string as-is, adding no second display format, Formatter Service or runtime reflow.
- Never auto-format the user's Personal Map; opening, viewing or canceling an edit must not produce a personal override or disk write over layout.
- This spec applies to both dedicated Maps and fallback Maps, independent of provider, theme, language and window width.

## 5. Separate from rework principles

"Changes to existing rules must keep request behavior equivalent", "whether to migrate old tiers" and "whether to stay compatible with old config" are boundaries of the corresponding rework Todos, not writing-style rules. These must not be mixed into this doc's style requirements.

Related: the original layout convention is in [Todo66](../../steps/todo-66-option-map-variable-naming-and-display-formatting.md); this regression fix is in [Todo98](../../steps/todo-98-builtin-option-map-formatting-regression.md).
