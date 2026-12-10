# Design

This plugin helps the Agent do design: it turns a request into an HTML design draft, an interactive prototype or an HTML presentation written into the workspace, and checks it itself before delivery.

- **The `design` skill** is the only entry: it first decides whether the request is new, a redesign, a color scheme or a visual review, then reads rules and design resources as needed.
- Design resources ship with the plugin: 74 design skeletons (including HTML presentation templates), 23 design-system style references, 11 craft guides, and sub-skills such as the infinite canvas and front-end presentations.

## Usage

`design` is built into Spark and enabled by default (it can be disabled but not uninstalled), and you can say things like:

- “给一款记账 App 做一个落地页，保存到 原型/。”
- "Redesign the settings page from this screenshot and give me a draft."
- "Make an 8-page HTML presentation for a product launch."
- “帮我审一下 原型/pricing.html 的视觉层级和可访问性。”
- "Import the design system from this repo, then use it to make a billing page."
- “用 design-system/harbor.md 检查 原型/pricing.html。”
- "Make a new-product poster for this coffee shop." (needs the image-generation plugin)

设计稿写入工作区（默认 `原型/` 目录）后，回复里会出现 HTML 预览卡；在桌面端本地工作区点击即可在内置浏览器侧栏查看，切换尺寸、缩放、选中元素加入对话。设计稿能从 `file://` 直接打开，并带 `data-forge-design` 标记；宿主没有设计模式时，在任意浏览器里打开，在对话里用文字描述修改。

## Design system

The skill can bind a draft to a design-system file: color, font, spacing and radius tokens plus short usage notes, stored in the workspace at `design-system/<name>.md`, and several can coexist. `scripts/import-design-system.mjs` generates one from the project's CSS variables, Tailwind config (parsed as text only, never executed) and existing HTML pages; for image or document sources the Agent reads them and writes one by hand in the same format. Before delivery, `scripts/design-lint.mjs` lists, one by one, the colors, fonts and (optionally) spacing in the page that do not come from tokens, with file, line number and the nearest token.

## Division of labor with other plugins

| What you want                           | Plugin        |
| -------------------------------------- | ------------- |
| HTML design drafts, prototypes and HTML presentations saved to disk | design        |
| Interactive views, mockups and variant comparisons inside the conversation | visualize     |
| `.pptx` files                          | presentations |

When a pptx is needed, design hands off to the presentations plugin to generate it.

## Components

| Component | Type  | Purpose                                                    |
| -------- | ---- | ---------------------------------------------------------- |
| `design`  | skill | Entry of the design workflow: understanding input, new builds and redesigns, visual exploration, review and delivery |

## Network, files and side effects

- **文件写入**：设计稿、原型和演示稿写入当前工作区，默认目录 `原型/`；改版时保留旧版本文件。
- **Command execution**: Node scripts run through Bash, and none install dependencies: the infinite-canvas adapter script `scripts/adapt-canvas.mjs` writes one new workspace file; `scripts/import-design-system.mjs` reads the workspace's CSS, Tailwind config and HTML (skipping dot directories, `node_modules` and build output) and writes `design-system/<name>.md`, without overwriting existing files; `scripts/design-lint.mjs` is read-only; the page audit script `scripts/audit.mjs` uses the Playwright and Chromium already on the machine and writes screenshots only to the system temp directory, and when they are missing the Agent runs `scripts/audit-page.js` at each viewport width in the host's browser tool; the interaction probe `scripts/probe.js` likewise runs in the page.
- **Network**: the plugin itself sends no requests. A delivered draft is self-contained and does not depend on external resources; the design skeleton examples reference fonts and scripts from Google Fonts, gstatic and jsdelivr, which the browser loads when an example is opened, and offline they degrade to system fonts.
- **Depends on other plugins (optional)**: browser acceptance uses any available browser or screenshot tool (for example the browser-use plugin), image search uses the image-search plugin, and pptx export uses the presentations plugin.
- **Image generation**: the plugin itself ships no image-generation tool. Image generation and the pictures in drafts call `generate_image` of the image-generation plugin (Seedream, through the Spark server, needs a Coding Plan and an account linked to Z.ai); when it is not installed or the call fails, say so honestly, and do not pass off a hand-drawn SVG as a generated image.
- **Session context**: the SessionStart hook (`hooks/design-rules`, POSIX sh, no Node needed) adds one sentence to the model context in every session while the plugin is enabled: when making an HTML design draft, prototype, HTML presentation or redesign, load the `design` skill first, and gives the skill directory (about 110 bytes plus the path). The workflow body is read only when the skill is loaded.
- No commands.

## Sources and licenses

The plugin's code is released under Apache-2.0. The design resources contain third-party open-source content, and the original license texts are kept in the package:

- The design skeletons and the main body of resources are derived from the open-design project, MIT (`skills/design/design-resources/LICENSE.md`, `NOTICE.md`).
- The HTML presentation template series, MIT (the `LICENSE` in each skeleton directory and `design-resources/LICENSE-html-ppt`).
- Some sub-skills carry their own Apache-2.0 or other licenses, see each sub-skill directory.
- The design systems use third-party brands as style references and do not imply any affiliation with the brands concerned, see `design-resources/design-systems/BRAND-DISCLAIMER.md`.
