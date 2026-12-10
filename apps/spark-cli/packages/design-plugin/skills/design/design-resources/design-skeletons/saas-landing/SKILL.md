---
name: saas-landing
description: |
  Single-page SaaS landing-page skeleton, with six sections: hero / features / social proof / pricing / footer-CTA / footer.
  When this skill is called, the agent must clone example.html as the starting point (**writing from blank is not allowed**), and per the current project's
  DESIGN.md visual spec replace tokens + rewrite the copy.
  Trigger keywords: SaaS landing page / marketing page / product site / landing page.
triggers:
  - "saas 落地页"
  - "营销页"
  - "产品官网"
  - "landing page"
  - "marketing page"
od:
  mode: prototype
  platform: desktop
  scenario: marketing
  preview:
    type: html
    entry: example.html
    reload: debounce-100
  design_system:
    requires: true
    sections: [color, typography, layout, components]
  craft:
    requires: [typography, color, anti-ai-slop, laws-of-ux]
  inputs:
    - name: product_name
      type: string
      required: true
    - name: tagline
      type: string
      required: true
    - name: has_pricing
      type: boolean
      default: true
    - name: proof_count
      type: integer
      default: 4
      min: 0
      max: 6
  parameters:
    - name: hero_density
      type: spacing
      default: 96
      range: [48, 200]
    - name: accent_strength
      type: opacity
      default: 1.0
      range: [0.5, 1.0]
  outputs:
    primary: index.html
  capabilities_required:
    - file_write
---
<!-- Modified by Forge: rewritten as a Chinese six-section skeleton. Derived from open-design 0.7.0 (Apache-2.0); see design-resources/NOTICE.md. -->

# SaaS Landing Skill · single-page landing skeleton

**Agent, execute strictly by this process. No skipping steps.**

## 1. Read the context (required)

Before starting:
- Read the `DESIGN.md` of the current workspace. **If it is missing, stop and ask for it, do not push ahead.**
- Extract the palette, fonts, layout principles and component style tokens.
- Note the **"Agent Prompt Guide"** section of DESIGN.md -- if it conflicts with this skill's instructions, **DESIGN.md wins**.

## 2. Copy the skeleton (required)

- **Copy the whole file** `example.html` in this directory to the workspace, named `{project name}.html`
- **Do not rewrite from blank HTML** -- the skeleton already contains the 6-section structure, token variables, `data-od-id` anchors and responsive breakpoints
- After copying, keep all CSS in the `<style>` block unchanged, and first change the CSS variable mapping in `:root` to DESIGN.md

## 3. Section list (in order)

The skeleton must include the following 6 sections, **missing even one is not allowed**:

1. **Hero** -- logo / headline (tagline input) / subtitle of 1-2 sentences / primary CTA / secondary CTA
   - Headline font size `clamp(44px, 6vw, 76px)`, line height `1.05`, letter spacing `-0.02em`
   - The hero section's top and bottom padding use the `hero_density` parameter (default 96px)
2. **Features** -- 3-6 feature cards
   - Each: number (mono font) / title / 1-2 sentences of body
   - **Must have content differences** -- no 3 fully symmetric cards
3. **Social proof** -- `proof_count` logos or testimonials
   - If `proof_count = 0` skip this section
   - **Do not invent** decorative stats such as "10,000+ happy customers"
4. **Pricing** -- 2-3 tiers (only when `has_pricing = true`)
   - Mark the middle tier "Recommended" with an accent-color border
   - Each tier: name / price / 4-6 items in the feature list
5. **Footer CTA** -- a large accent-color background block with the final call to action
6. **Footer** -- minimal copyright + links

## 4. Apply DESIGN.md (hard constraints)

- **All colors must come from the DESIGN.md tokens**, and hex values must not be invented
- Fonts: the display font is used for hero / pricing titles, and the body font for everything else
- The accent color is used **at most 3 times on the whole page** (hero CTA + the pricing recommended tier border + the whole footer CTA block)
- Do not pile on shadows -- unless DESIGN.md explicitly allows it, add no box-shadow at all

## 5. Invoke craft (hard constraints)

The 4 craft files pulled by `od.craft.requires`:
- `typography` -- letter spacing, line height, orphans and widows, tabular-nums
- `color` -- oklch first, do not invent colors, contrast ≥ 4.5
- `anti-ai-slop` -- **banned list**: Inter / Roboto / Fraunces / purple gradient / Bento grid / left border accent / Lorem ipsum / invented numbers like "John Doe" and "100% uptime"
- `laws-of-ux` -- Fitts / Hick / Miller / error recovery

## 6. Self-check (required, tick each item)

Confirm before delivery:
- [ ] All text content is **real and believable**, with no lorem ipsum, no "John Doe", and no invented stats like "10,000+"
- [ ] Every hex value can be traced to a source in the DESIGN.md tokens
- [ ] Responsive: a mental walk-through passes at the three breakpoints 1440 / 768 / 375
- [ ] The accent color is used at most 3 places on the whole page
- [ ] Each core element carries a `data-od-id="<slug>"` comment (hero / features / pricing / footer and so on)
- [ ] The font is not Inter / Roboto / Fraunces / Space Grotesk
- [ ] No purple gradient / mesh gradient / left-border-accent card
- [ ] Each piece of fake data has at least 5 fields (a pricing card has at least 4 feature items)

## 7. Write the file

Output only **a single self-contained** `{project name}.html`:
- All CSS inline in the `<style>` block of `<head>`
- Fonts come from the Google Fonts CDN (with a system-ui fallback)
- No external JS
- Semantic HTML: `<header>` / `<main>` / `<section>` / `<footer>`

**Do not** generate a separate .css / .js file / README.

---

## Notes for skill authors

This skill is the simplest but complete pattern. Structure:

```
saas-landing/
├── SKILL.md       ← this file (instructions)
└── example.html   ← a ready skeleton that can be copied (300+ lines)
```

Key points:
- The `od:` frontmatter block declares three-axis dependencies (design-system / craft) + tunable parameters + required inputs. The Agent reads this block and pulls other resources by dependency automatically
- The `data-od-id` marks let the front-end comment mode locate elements for local patches
- DESIGN.md is a collaborator, not an override -- this skill gives the agent the power to fine-tune per the brief, but does not allow inventing new tokens out of thin air
