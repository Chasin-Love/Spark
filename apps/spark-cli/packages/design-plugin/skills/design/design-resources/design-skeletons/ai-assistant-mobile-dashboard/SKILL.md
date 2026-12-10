---
name: ai-assistant-mobile-dashboard
description: |
  Dashboard-form skeleton for AI assistant / smart butler **phone apps**. Unlike the traditional chatbot
  form, it is mainly information-aggregation cards plus a command-palette entry, and conversation is only one of the underlying capabilities.
  Scenarios covered: personal assistant / AI secretary / smart butler / schedule butler / information-aggregation app / Copilot-style assistant.
  When this skill is called, the agent must clone example.html as the starting point (**writing from blank is not allowed**),
  and replace tokens with the current project's design-system tokens + rewrite the copy.
triggers:
  - "ai assistant"
  - "smart butler"
  - "personal assistant app"
  - "ai secretary"
  - "copilot app"
  - "smart dashboard"
  - "schedule butler"
  - "information aggregation app"
od:
  mode: prototype
  platform: mobile
  scenario: ai-assistant
  preview:
    type: html
    entry: example.html
    reload: debounce-100
  design_system:
    requires: true
    sections: [color, typography, layout, components]
    recommended_brands: [raycast, arc, agentic, vercel, linear-app]
  craft:
    requires: [typography, color, anti-ai-slop, accessibility-baseline,
               state-coverage, animation-discipline, laws-of-ux, typography-hierarchy]
  inputs:
    - name: app_name
      type: string
      required: true
    - name: hero_tagline
      type: string
      required: true
    - name: user_locale
      type: enum
      values: [zh-CN, en-US, ja-JP, ...]
      default: zh-CN
    - name: card_categories
      type: enum[]
      values: [calendar, inbox, weather, activity, music, finance,
               commute, news, smart-home, focus-block]
      default: [calendar, inbox, weather, activity]
      min: 3
      max: 6
  parameters:
    - name: density
      type: enum
      values: [compact, comfortable, spacious]
      default: comfortable
    - name: theme
      type: enum
      values: [dark, light, auto]
      default: dark
    - name: accent_intensity
      type: opacity
      default: 1.0
      range: [0.6, 1.0]
  outputs:
    primary: index.html
  capabilities_required:
    - file_write
---

# AI Assistant Mobile Dashboard · design skeleton

**Agent, execute strictly by this process. No skipping steps. No writing from blank.**

## LOCALIZATION RULE

When instantiating this skeleton for a user, the agent MUST write ALL visible copy (headings, labels, body text, placeholder strings) in the user's conversation language. Machine fields (element id, class, data-* attributes, HTML lang attribute) remain in English unless the user's language requires a different lang attribute. The `<html lang>` attribute must match the user's language.

## 1. Read the context (required)

Per **`OUTPUT_RULES §三·补`**, before output read the three required items: view skeleton example.html + `审美相关skill/design-systems/<used_design_system>/DESIGN.md` + all craft.md in the `od.craft.requires` array.

For the full rules, exception clauses and how to declare a skip see `OUTPUT_RULES §三·补`; this file does not repeat them.

> ⚠️ **Starting to generate without viewing the three items → treated as "taking a shortcut from memory" → generation must be aborted and the view process redone**.
> ⚠️ When an explicit design-system rule conflicts with the craft blacklist, follow the arbitration rule in `OUTPUT_RULES §三·补·补` → the design-system wins (see OUTPUT_RULES for details).

## 2. Copy the skeleton (required)

- **Copy the whole file** `example.html` of this directory to the workspace, named `{app_name}-Dashboard V1.0.html`
- Keep all CSS structure of the `<style>` block unchanged, and first change the `:root` token mapping to the chosen design-system

## 3. Section list (in order)

The skeleton must include the following 6 sections, **missing one is not allowed**:

1. **Context Strip** -- top time / scene context (such as "Monday 17:48 · evening")
2. **Hero Card** -- core summary of the day + command-palette entry (⌘K or a similar phone-version command bar)
3. **Metric Tiles** -- two-column cards, 2-4 of them (such as schedule / inbox / weather / exercise)
   - Each tile: label + big number (mono + tabular-nums) + 1 line of secondary copy
4. **Recent Threads** -- information-aggregation cards (messages / mail / mentions), 3-5 items
5. **Suggestion / Command Hint** -- a smart suggestion card with an accent-color background (click to execute)
6. **Footer** -- minimal version number + size marker

## 4. Apply the design-system (hard constraints)

- All color tokens must come from `审美相关skill/design-systems/<brand>/DESIGN.md`
- No writing hex values from memory
- The accent color is used at most 3 times on the whole screen (hero CTA + one metric number + the suggestion card background)
- Do not pile on shadows -- unless the design-system explicitly allows it, add no box-shadow at all

## 5. Copy guidelines (hard constraints)

## 5. Copy guidelines (hard constraints)

- **Must match the language of the user's query** -- a Chinese query → Chinese copy (including names / cities / card labels / footer micro-copy)
- When borrowing from an English design-system, **borrow only visual tokens, not copy**
- No lorem ipsum / "John Doe" / invented stats (such as "10,000+ users")
- Mock data must be real and believable -- Chinese names for people / real place names for cities / reasonable times

## 6. Apply craft (hard constraints)

Hard rules of the 8 craft files pulled by `od.craft.requires`:

- `typography` -- `tabular-nums` mandatory / letter spacing / line height
- `color` -- oklch first / contrast ≥ 4.5 (dark ≥ 12:1 is a bonus for a dashboard)
- `anti-ai-slop` -- banned list (Inter / Roboto / purple gradient / Bento grid / left border accent / "10,000+" decorative numbers)
- `accessibility-baseline` -- touch target ≥ 44pt / focus state / semantic HTML
- `state-coverage` -- **a dashboard must run it**: the three states loading / empty / error
- `animation-discipline` -- slight entrance on the hero card + a small shake feedback on command-bar click, no scattered micro-interactions
- `laws-of-ux` -- Fitts (put key actions in the lower half of the screen) / Hick (one fixed command-palette entry)
- `typography-hierarchy` -- three levels: mono numbers + sans title + sans body

## 7. Self-check (required, tick each item)

Must pass before delivery:

- [ ] All text content is **real and believable + matches the user's language** -- no lorem / no "John Doe" / no invented "10,000+"
- [ ] Every hex comes from the design-system DESIGN.md
- [ ] Touch target ≥ 44pt / no reliance on hover / reachable one-handed
- [ ] Accent color at most 3 places on the whole screen
- [ ] The top status bar safe area is reserved (44pt on iOS / the corresponding device value)
- [ ] tabular-nums digits are fixed-width
- [ ] Every section carries `data-od-id="<slug>"`
- [ ] The font is not Inter / Roboto / Fraunces / Space Grotesk
- [ ] No purple gradient / mesh gradient / left-border-accent card / invented decorative numbers

## 8. Write the file + MEDIA: + self-check + archive

Per **`DESIGN.md §七` + `OUTPUT_RULES §七·补`**:
- Actually write the `.html` into the workspace, **do not only show the path**
- Proactively raise the in-app preview through `MEDIA:`
- **Must match the language of the user's query** -- a Chinese query → Chinese copy (including names / cities / card labels / footer micro-copy)
- When borrowing from an English design-system, **borrow only visual tokens, not copy**

---

## Notes for skill authors

This skill is a product-level pattern extracted from the first real-world test (the user's first sentence "make a cool tech-style personal assistant App").

Structure:

```
ai-assistant-mobile-dashboard/
├── SKILL.md       ← this file (instructions)
└── example.html   ← a ready skeleton that can be cloned (6 sections + Raycast-style tokens)
```

Key points:
- The `od:` frontmatter declares dependencies + inputs + tunable parameters. The Agent reads the frontmatter and pulls resources by dependency automatically
- The `data-od-id` marks let the inline-comment patch mechanism locate elements for local patches
- The design-system is a collaborator, not an override -- this skill gives the agent the power to fine-tune per the brief, but does not allow inventing new tokens out of thin air
- Recommended design-systems: raycast (tool feel) / arc (soft future) / agentic (AI-platform native) / vercel (minimal tech) / linear-app (minimal purple-black)
