---
name: infinite-canvas-output
description: >
  Deliver the design output as an "infinite canvas" HTML, in a three-layer architecture:
  layer one project introduction, layer two design system, layer three design drafts.
  When outputting design / prototype / layout / architecture content, deliver on the infinite canvas by default.
---

# Infinite Canvas Output Skill

Deliver the design output as an infinite-canvas HTML.

**LOCALIZATION RULE**: When instantiating the canvas template, the agent MUST
translate every value in `UI_STRINGS` to the user's conversation language.
Machine fields (element id, class, data-* attributes) remain in English.
The `<html lang>` attribute must match the user's language.

## Three-layer architecture

The canvas has three rows from top to bottom, each row created through `addSection()`.

```
┌─────────────────────────────────────────────────────┐
│  Row 1: PROJECT CONTEXT                              │
│  Project name · positioning · tags · flows · notes · free layout       │
├─────────────────────────────────────────────────────┤
│  Row 2: DESIGN SYSTEM                                │
│  Palette · fonts · component samples · free layout                    │
├─────────────────────────────────────────────────────┤
│  Row 3: DESIGN DELIVERABLES                           │
│  [Page A]    [Page B]    [Page C]                     │
│                                                       │
└─────────────────────────────────────────────────────┘
```

---

### Row 1: Project Context (project introduction)

This row should let people see at a glance what the project is, who it is for and what problem it solves.

It does not require everything to be packed into cards. You can freely mix the following element types:

- **Big title**: the project name laid directly on the canvas, in large type with presence, with no need to put it in a card
- **Description text**: the project's one-line positioning and core value, placed with the title and typeset naturally
- **Tags**: core keywords shown as tags (such as "5 core screens", "AI beginner student", "gamified"), scattered below the title
- **Flow chart / link diagram**: the core user flow and information architecture, expressed as a simple diagram with no card wrapper
- **Cards**: only content that needs structured display (such as user personas, competitor comparison, requirement lists) uses cards

The layout is free. The big title + description can take up one large area, with the tags arranged in a nearby area, a reasonable alignment overall, and the flow chart below or to the right. The aim is the feel of a design board, not a table.

The Agent decides on its own, based on the actual project, which elements to use and how to arrange them. The only hard requirement is to **answer the three core questions clearly**.

### Row 2: Design System (design system)

Show the visual spec used by this design. **All content must be wrapped inside an `addDesignSystemCard` card** and must not be scattered on the canvas.

**Must show (one card each)**:
- **Palette card**: generate color blocks with `addColorSwatch`, wrapped on the outside with `addDesignSystemCard`
- **Typography card**: generate the type-size scale with `addTypeSample`, wrapped on the outside with `addDesignSystemCard`
- **Component sample card**: core components such as buttons, inputs and cards, wrapped with `addDesignSystemCard`

Optional extensions (also wrapped in cards):
- Spacing / grid annotation card
- 交互状态枚举卡片
- 图标风格说明卡片

**Layout**: 3-4 cards in a row, sharing the same starting Y value, with a 20-40px gap. The visual-tone description text can be placed separately above the cards.

All tokens must come from the DESIGN.md of `used_design_system` and must not be made up from memory. Show the dimensions the project uses, and do not pad out the ones it does not.

### Row 3: Design Deliverables (design drafts)

Arrange all pages from left to right by the interaction flow. This is the core deliverable.

- 页面从左到右按用户实际操作流程排列

### Figma editability

The page design drafts of Row 3 must:
- 页面内部不使用画布特效（无发光、无模糊背景、无渐变叠加）
- Not use emoji inside a page as icons, avatars or product-image placeholders -- use SVG line icons or CSS shapes
- Keep a clean rectangular structure, so it can be imported into Figma after a screenshot
- Use standard resolutions for page sizes (such as 375x812, 390x844)
- Not overlay the canvas UI on the page

---

## Workflow

1. Read the requirements → extract the project background, users and functional requirements
2. Define the design system → palette, fonts, spacing, components
3. Plan the page interaction flow → order + jump relations
4. Read the template → `assets/infinite-canvas-template.html`
5. Generate the HTML → fill in the content by the three-layer architecture
6. Adjust the initial view → the first screen shows the complete content of Row 1

## Template API

### `addSection(rowY, label)`
Create the title label of a row (such as "01 · PROJECT CONTEXT"), and return that row's Y baseline.

### `addTitle(x, y, text, options)`
Create a big title text on the canvas. `options` supports fontSize, fontWeight and color. Used for text in Row 1 that needs no card wrapper, such as the project name.

### `addText(x, y, text, options)`
Create a body paragraph on the canvas. Used for freely laid-out text such as the project description and positioning notes.

### `addTag(x, y, label, options)`
Create a tag element. Used for keywords, feature labels and so on. Color and style can be set.

### `addContextCard(x, y, w, h, title, content)`
Create a project-background card. `content` supports HTML. Used for content that needs structured display.

### `addDesignSystemCard(x, y, w, h, type, data)`
Create a design-system card. `type` supports: `color` / `typography` / `spacing` / `components` / `custom`.

### `addColorSwatch(x, y, colors)`
Create a color-block matrix. `colors` is an array of colors, each with name, hex and token. No card wrapper needed.

### `addTypeSample(x, y, samples)`
Create a font sample display. `samples` is an array of type-size steps, and it renders the real font effect directly.

### `addPage(x, y, w, h, label, htmlContent)`
Create a page design draft for Row 3. `htmlContent` is the complete HTML inside the page.

### `addNote(x, y, tag, text)`
Create a note (supporting explanation, design inspiration, items to confirm).

### `addDiagram(x, y, w, h, htmlContent)`
Create a flow chart / link diagram. `htmlContent` is the diagram content. Used for user flows, information architecture and so on.

---

## Layout helper functions (anti-overlap)

**All element positioning must use the following functions; hard-coding a Y coordinate by guessing the height is forbidden.**

### `below(el, gap)`
Return the Y value of the bottom edge of element `el` + `gap` px. Default gap=20. Used for vertical chaining.

### `rightOf(el, gap)`
Return the X value of the right edge of element `el` + `gap` px. Default gap=20. Used for horizontal chaining.

### `maxY(els, gap)`
Return the Y value of the largest bottom edge in a group of elements + `gap` px. Default gap=20. Used to connect rows -- pass in all elements of a row to get the safe starting Y of the next row.

### `maxX(els, gap)`
Return the X value of the largest right edge in a group of elements + `gap` px. Default gap=20.

### Usage rules

```
❌ Forbidden: hard-coded guesses
addTitle(100, 90, 'Title', { fontSize: 52 });
addText(100, 160, 'Description text...');   // 160 is a guess, the title may be taller than expected

✅ Required: based on the actual rendered height
const title = addTitle(100, 90, 'Title', { fontSize: 52 });
const desc = addText(100, below(title, 12), 'Description text...');
const cardsY = below(desc, 24);
```

**Core principles**:
1. The return value of every `add*` call must be saved to a variable
2. Elements within the same row share the same Y value (that Y value comes from `below()` of the element above)
3. To connect rows, use `maxY([all elements of that row], 80)` to get the starting Y of the next row
4. Horizontally arranged elements can chain X with `rightOf()`, or use a fixed X (when the width is known)
5. Row spacing of 60-100px is recommended, and spacing between elements in the same row of 16-32px

## Typography aesthetics

- **Font choice**: avoid the AI default picks (Inter/Roboto/Space Grotesk), and choose distinctive fonts. Except where the design-system states otherwise
- **Text layout**: mind the breathing room of line height, letter spacing and paragraph spacing
- **Background atmosphere**: no flat backgrounds; use noise texture / gradient mesh / geometric patterns to create atmosphere
- **Visual hierarchy**: titles and body text need clear weight / size contrast
- **Overall composition**: the elements of the three layers need a rhythm of density and sparseness, not mechanically equal spacing, and important elements can be larger and more prominent

## Element size and text amount

The width and text amount of canvas elements directly affect readability, so follow these constraints:

| Element type | Min width | Recommended width | Text amount reference |
|---------|---------|---------|-----------|
| Card (contextCard / dsCard) | 220px | 280-360px | Title 2-8 characters, body 20-120 characters |
| Note (note) | 200px | 220-300px | Label 2-4 characters, body 15-60 characters |
| Text paragraph (text) | 200px | 320-520px | A single paragraph 20-150 characters |
| Tag (tag) | — | Adaptive | 2-8 characters |
| Big title (title) | — | Adaptive | 2-20 characters |

- Chinese needs at least 10 characters per line to have a reading rhythm, and a width below 200px causes character-by-character wrapping
- 卡片内文字过多时优先拆分为多张卡片，而非在一张卡片里堆内容
- 留白比塞满更重要——宁可多一张卡片，不要一张卡片写满

## Colors

- Do not invent colors. Use the project's brand colors or define harmonious colors in oklch
- The template defaults to a dark canvas background (neutral gray, saturation=0), and the inside of a page can use custom light/dark
- `--accent` is used for row titles and selected states

## File naming and versions

- App type (dual delivery): `V{N} {项目名}-无限画布.html` + `V{N} {项目名}-可交互原型.html` (project name - infinite canvas / interactive prototype)
- Web type / Deck type (single file): `V{N} {项目名}.html`
- `{N}` increments from 1, with no leading zero and no decimal places (V1 / V2 / V3)
- 每次迭代递增版本，不覆盖旧文件

## Notes

- 单文件交付，不依赖外部库
- Use picsum placeholders for images, or URLs provided by the user
- 浏览器直接打开即可使用
- 页面和其它元素可自由拖动
