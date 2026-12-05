# Todo 31: Model Config Dialog Input-Control Consistency Closeout

> Status: completed
>
> Date: 2026-08-27
>
> Source: real-experience feedback from the Provider settings page
>
> Related tasks: [`Todo 27`](./todo-27-provider-settings-dogfood-closeout.md),
> [`Todo 29`](./todo-29-model-config-resolution-and-idle-trigger-closure.md)

## 1. Problem

The model config dialog's JSON field initially used both an outer field card and an inner `Textarea`, forming a double border; after removing the outer card,
the shared `Textarea`'s weak background and border became nearly invisible in the dark dialog, and the control actually looked degraded to bare JSON. The existing tests only verified
the outer card was removed, not that the remaining textbox stays as recognizable as an ordinary input.

Technical inputs also inherited the browser's natural-language spellcheck, and macOS/Electron shows a wrong red spelling underline under the Model ID.
Meanwhile, the model dialog's Model ID, context window and max output Token all interpret any Enter directly as save, without distinguishing
the Enter produced by confirming an IME (Chinese input method) candidate.

```text
the IME is composing
      |
      | Enter
      v
candidate committed + onCommit()
      |
      v
the dialog saves unexpectedly
```

## 2. JSON Single-Layer Textbox

Each JSON field keeps only one layer of ordinary multi-line textbox:

```text
field title
└─ Textarea (the only background and border)
```

- No card, extra background or second border layer;
- background color, border color and Focus state identical to an ordinary textbox, without the Checkbox Personal Override emphasis style;
- with no Personal value, the Effective JSON stays as placeholder; with a Personal value, ordinary input text is shown;
- fixed height, scrolling inside the textbox when content overflows, no drag-resizing;
- keep the monospace font and JSON line breaks, no new read-only Effective Preview;
- on invalid JSON, follow the ordinary input error state and field-level error text.

## 3. Technical Input Behavior

Model ID, Provider technical fields, URL, API Key and JSON do not participate in natural-language assisted input:

- spellcheck off;
- autocorrect and autocapitalize off;
- browser autocomplete off;
- no change to password visibility, numeric keyboard, placeholder or save semantics.

## 4. IME-safe Enter

All Provider settings inputs where "Enter means save/finish editing" uniformly reuse the existing IME composition check:

```text
Enter
├─ composition active
│  └─ only the IME confirming a candidate; no preventDefault, no save, no blur
└─ ordinary keydown
   └─ perform the original save or blur behavior
```

- Read both the component-maintained `compositionstart/compositionend` state and the native `isComposing`;
- the model dialog's Model ID, context window and max output Token use the same check;
- existing Enter-to-save entries like Provider name, Base URL and API Key uniformly use the same helper;
- Enter in the JSON Textarea always inserts a newline, never saves;
- the existing behavior of the explicit save button, ordinary Enter, blur and the 1200ms idle save is unchanged.

## 5. Tests and Completion Criteria

1. JSON fields are still two fixed-height `Textarea`s, no outer card, textboxes use ordinary input styles;
2. Effective JSON as placeholder, Personal JSON as value;
3. technical inputs like Model ID and JSON have spellcheck and autocorrect off;
4. `compositionstart -> Enter` does not call save, candidate confirmation is not blocked;
5. `compositionend -> ordinary Enter` saves only once;
6. all Enter-to-save technical inputs on the Provider page follow the same IME boundary;
7. JSON Enter does not trigger save;
8. Chinese/English, light/dark themes and keyboard operation stay usable;
9. UI targeted tests, typecheck, lint, format check and `git diff --check` pass;
10. on completion, update the implementation results and commit a Conventional Commit.

This Todo does not modify Model Config Rule content, Overlay order, Registry, account plans or model runtime capability.

## 6. Implementation Results

- JSON fields converged to single-layer, fixed-height ordinary `Textarea`s, with background, border and Focus state identical to an ordinary
  `Input`;
- Personal JSON stays as `value`, Effective JSON stays as `placeholder`, no new preview state introduced;
- Provider name, Base URL, API Key, Model ID, numeric fields and JSON uniformly have spellcheck and auto-rewrite off;
- Enter-to-save of Provider Base URL/API Key and the model dialog now both use the local composition state and
  the native `isComposing`, so Chinese candidate confirmation no longer causes blur or save;
- New regression tests first prove the old implementation would mis-save, then verify an ordinary Enter after composition end still saves only once.

Verification results:

- Provider/Model UI targeted tests: 57 passed;
- affected unit tests upgraded to full unit tests: 12,477 passed, 25 skipped;
- `pnpm typecheck` passed;
- `pnpm lint` passed (0 error, 34 pre-existing warnings);
- format check of this round's changed files and `git diff --check` passed.

The repo-wide `pnpm fmt:check` is still blocked by the pre-existing illegal HTML in the repo's Electron docs and
the read issue of `apps/spark-cli/tests/gb2312.js`; this round's files separately passed `oxfmt --check`.
