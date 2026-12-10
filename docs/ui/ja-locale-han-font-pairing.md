# Han font pairing under the Japanese UI

## Background

The sans body font stack is `ui-sans-serif, system-ui, sans-serif`, and CJK Han glyphs are decided by `<html lang>`
(written by `ForgeIntlProvider` following the UI language). With the UI language Japanese, `lang="ja-JP"` gives Japanese Kanji the correct Japanese glyphs.

## Problem (fixed)

When Chinese content (Chinese messages, task titles, filenames, etc.) shows under the macOS Japanese UI, one sentence was mixed across two fonts:

- Kanji present in the Japanese font used Hiragino Kaku Gothic ProN.
- Simplified characters missing from the Japanese font (这、问、题、请、说…) fell back to PingFang.

The two fonts differ in face size and weight tiers. It shows most at `font-weight: 500`: Hiragino has only W3 / W6, rendering at W3;
PingFang has Medium, rendering at Medium, so one sentence comes out partly bold and partly thin, looking like inconsistent font sizes.

The `system-ui` fallback chain is system-decided, and fonts listed after it never take effect, so appending a font at the stack's end cannot fix it.

## Rules

- Only takes effect under `:root:lang(ja)`; other UI languages keep the system default.
- `@font-face` with `unicode-range` takes over only Han characters and CJK punctuation; Latin still uses SF, kana still uses the system Japanese font:
  - `Forge Han JP`: Hiragino Sans (W3 / W6), keeping Japanese Kanji in Japanese glyphs.
  - `Forge Han SC`: Hiragino Sans GB (W3 / W6), filling the simplified characters the Japanese font lacks.
- Both belong to the Hiragino family, with matching face sizes and weight tiers, so mixed text looks uniform.
- Local elements explicitly tagged with another language inside the Japanese UI (a non-Japanese `lang`, e.g. the language picker's `lang="zh-CN"`
  「简体中文」) restore the default font stack, the browser picking glyphs by each element's own `lang`. The rule lives in `@layer base`,
  never overriding utility classes like `font-mono`.
- Weight tiers: only two faces are declared, 400 (W3) and 700 (W6); 300 / 500 land on W3, 600 and above land on W6.
  The Hiragino Kaku Gothic ProN the system fell back to before the fix likewise had only W3 / W6, so tiers did not change.
- Only system-local fonts are referenced (`local()`), no font files bundled. When Windows / Linux cannot find these fonts,
  the `@font-face` silently fails, returning to the original system fallback, changing nothing.

## Out of scope

- Chinese content mixing under the Korean UI (`lang="ko"`) is unhandled.
- Chinese content mixing under English or Russian UIs on a Japanese system is unhandled: CSS cannot learn the system-preferred CJK language then.

## Acceptance

- Under the macOS Japanese UI, the text「这个问题需要先复现再处理」at the three weights 400 / 500 / 600
  uses only Hiragino Sans and Hiragino Sans GB for Han characters, never PingFang.
- Kana and Latin fonts of Japanese UI copy match pre-fix.
- The Chinese UI (`lang="zh-CN"`) renders unchanged, all Han characters in PingFang.
- Under the Japanese UI, `lang="zh-CN"` elements render all Han characters in PingFang; elements also carrying `font-mono` stay monospaced.
