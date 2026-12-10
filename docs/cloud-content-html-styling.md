# Shared Content Description HTML Styling

2026-09-11. Only extends the HTML attributes of `description.format=html`; the API structure, outer description.style, Hero ZIP, polling and reporting are unchanged.

```text
Server content -> inert template -> tag filtering / class merging / style validation -> React nodes
```

The sole render entry is CloudDialogDescription, with no new async state; desktop/Web share it, and continuous/replayable communication is unchanged.

## class

No runtime whitelist; unknown class names are kept; the server side is expected to use Tailwind. Conflicts merge through the existing cn(tag default classes, cloud classes). Only CSS already bundled in the App takes effect; no dynamic compiler runs and no remote CSS loads. The @source inline in styles.css only guarantees stable bundling of the utility classes the current templates commonly use, and is not used to filter delivered classes.

Classes may use bundled layout/positioning utilities, so this capability is only for content maintained by a trusted server side; it does not claim the HTML styling is safely isolated. Importance and selector specificity still follow CSS.

## inline style

Parse the full declaration on an unmounted element via CSSStyleDeclaration, then filter by property and value to produce React CSSProperties; illegal declarations are dropped individually. Arbitrary variable definitions, resource URLs, escaped values, !important, positioning/sizing/z-index/transform/animation are forbidden.

| Property | Accepted values |
| --- | --- |
| color / background-color / text-decoration-color | Browser-recognized colors, currentColor; exact var(--color-foreground), foreground-subtle, foreground-subtlest, foreground-inverse, primary, primary-foreground, secondary, brand, icon-blue, success,warning、destructive、popover、surface、background 对应 token，无 fallback |
| font-size | Exact var(--text-ui-xl/lg/base/caption/sm/xs); arbitrary sizes not allowed |
| font-weight / font-style | 1..1000、normal/bold/bolder/lighter；normal/italic/oblique |
| line-height | normal or a unitless number in 1..3 |
| text-align | start/end/left/right/center/justify |
| white-space | normal/nowrap/pre/pre-wrap/pre-line/break-spaces |
| overflow-wrap / word-break | normal/break-word/anywhere；normal/break-all/keep-all/break-word |
| text-decoration / text-decoration-line / text-decoration-style | Valid combinations of none/underline/overline/line-through with solid/double/dotted/dashed/wavy; color and thickness use separate properties |
| text-decoration-thickness / text-underline-offset / letter-spacing | 0..32px, 0..2rem/em or unitless zero; also auto/from-font or normal (per property) |
| margin / padding and top/right/bottom/left | 1..4 non-negative finite lengths, each 0..32px or 0..2rem/em; percentages, auto, calc rejected |

Default tag styles follow the old implementation, and allowed inline styles override classes at normal CSS specificity. Safe tags, link host callbacks and the 20,000-character/32-level plain-text fallback are unchanged; plain_text/markdown do not interpret HTML.

## Acceptance

Tests before implementation: the user's full class example, unknown-class preservation, class vs default-style conflicts, inline style precedence, unsafe-value rejection, event/tag/link regression, no-callback link styling, old content regression. App E2E delivers HTML over isolated HTTP, verifying real computed styles and that close reporting is unchanged; narrow-screen and light/dark theme checks do not equal real phones/per-OS devices.

Verification record: 50 unit tests in 4 files passed; macOS isolated App E2E 13 items passed, run `desktop-e2e-20260911073714355-p21756-b72a79ab40f8cbad`. New cases verify the cloud class date's 600 weight / dashed underline / no-wrap, inline style override, unknown-class preservation, dangerous positioning removal, light/dark theme colors, no horizontal overflow after 358px content width convergence, and cancel on close-only. Run screenshots inspected. typecheck, E2E typecheck、架构检查通过；lint 0错误/46条既有警告。未执行 Windows/Linux/手机实机、真实服务端投放或全量 Web 构建；不宣称任意 Tailwind 类可动态生成。
