# Third-Party Attribution Notice

Most of this directory is taken from the open-source project **Open Design** (Apache License 2.0); a few groups of subdirectories are taken from other projects and each keeps its original license.
This file records the sources, the changes made in this repository and the third-party brand disclaimer. The repository-level registration is in `third-party/copied-components.json`,
and the generated overall notice is in `THIRD-PARTY-NOTICES.md` at the repository root.

---

## 1. Main source: Open Design

| Item | Content |
|---|---|
| Repository | <https://github.com/nexu-io/open-design> |
| Compared version | tag `open-design-v0.7.0`, commit `11b4750677177c6e7918abd9463224da6331cede` |
| License | Apache License 2.0, full text in [`LICENSE.md`](./LICENSE.md) in the same directory (byte-for-byte identical to the upstream `LICENSE`) |
| Original copyright | Copyright 2026 Open Design contributors |
| NOTICE | Upstream has no NOTICE file in this version |

The upstream commit was not recorded at import; the compared version above is a matching snapshot found by comparing file Git blobs, and it is not claimed to be the original import commit.

| Path in this repository | Upstream path |
|---|---|
| `design-skeletons/` | `design-templates/` (renamed; internal references in SKILL.md are not affected) |
| `design-systems/` | `design-systems/` |
| `skills/` | `skills/` |
| `craft/` | `craft/` |

---

## 2. Changes in this repository

### Modified files

The following files differ from upstream, and each file contains one line `Modified by Forge:` saying what was changed (Apache-2.0 section 4(b)):

- `craft/anti-ai-slop.md`
- `design-skeletons/html-ppt-hermes-cyber-terminal/{SKILL.md,example.html}`
- `design-skeletons/mobile-app/{SKILL.md,assets/template.html,references/checklist.md}`
- `design-skeletons/open-design-landing-deck/{SKILL.md,schema.ts}`
- `design-skeletons/orbit-notion/{SKILL.md,example.html}`
- `design-skeletons/saas-landing/{SKILL.md,example.html}`
- `design-skeletons/web-prototype/{SKILL.md,assets/template.html}`
- `design-skeletons/wireframe-sketch/{SKILL.md,example.html}`
- `skills/frontend-design/SKILL.md`, `skills/taste-skill/SKILL.md` (for sources see section 3)

### Locally added (not in upstream)

- `design-skeletons/ai-assistant-mobile-dashboard/`
- `skills/infinite-canvas/`
- `LICENSE-html-ppt` (a copy of the html-ppt license text), `design-systems/BRAND-DISCLAIMER.md`, this file

### Removed

- Upstream content unrelated to the design skill, such as `community-pets/`, `bin/`, `prompt-templates/`, `frames/` and `design-skeletons/AGENTS.md`, was not shipped with the package
- `skills/competitive-ads-extractor/`: upstream (ComposioHQ/awesome-claude-skills) has no license text in any version, and it was removed

---

## 3. Subdirectories with their own licenses

| Subdirectory | Upstream | License |
|---|---|---|
| `design-skeletons/html-ppt-{course-module,hermes-cyber-terminal,pitch-deck}/` | lewislulu/html-ppt-skill, adapted via Open Design | MIT, Copyright (c) 2026 lewis, see `LICENSE-html-ppt` |
| `design-skeletons/html-ppt-zhangzara-*/` | zarazhangrui/beautiful-html-templates, packaged via Open Design | MIT, Copyright (c) 2026 Zara Zhang, each directory carries its own `LICENSE` |
| `skills/frontend-slides/` | zarazhangrui/frontend-slides | MIT, Copyright (c) 2025 Zara Zhang, `LICENSE` inside the directory |
| `skills/design-consultation/`, `skills/design-review/`, `skills/plan-design-review/` | garrytan/gstack | MIT, Copyright (c) 2026 Garry Tan, `LICENSE`, `NOTICE.md` and `licenses/` inside the directory |
| `skills/brand-guidelines/` | anthropics/skills | Apache-2.0, `LICENSE.txt` inside the directory |
| `skills/frontend-design/` | anthropics/skills | Apache-2.0, `LICENSE.txt` inside the directory (upstream original, no copyright line) |
| `skills/taste-skill/`; `design-skeletons/{html-ppt,web-prototype}-taste-*/` (the latter is Open Design's adaptation of taste-skill) | Leonxlnx/taste-skill | MIT, Copyright (c) 2026 Leonxlnx, see `skills/taste-skill/LICENSE` |

The pinned upstream revision and comparison evidence of each subdirectory are registered in `third-party/copied-components.json`.

---

## 4. Third-party brand trademark notice

The `DESIGN.md` files under `design-systems/` reference the visual style of third-party brands (Apple, Linear, Stripe, Notion, Vercel, Figma and others).
These brand names, trademarks and design languages belong to their respective owners; they are only an unofficial style reference here and imply no partnership or authorization,
and generated drafts must not be published under these brands' names or cause commercial confusion. See [`design-systems/BRAND-DISCLAIMER.md`](./design-systems/BRAND-DISCLAIMER.md) for details.

---

## 5. Disclaimer

Upstream content is provided "AS IS" with no express or implied warranty; redistribution in this repository follows the same allocation of liability.
