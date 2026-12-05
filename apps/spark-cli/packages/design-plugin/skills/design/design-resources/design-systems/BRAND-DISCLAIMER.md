# Third-party brand trademark notice -- BRAND-DISCLAIMER.md

> The 149 brand visual specs under this directory (`design-systems/`) are only visual-style references for AI design agents, and **do not imply an official partnership or authorization with any brand**.

---

## 1. Scope of the notice

Each subdirectory under `design-systems/` (such as `apple/` / `linear-app/` / `stripe/` / `notion/`) contains a `DESIGN.md` file, which is a **third-party unofficial interpretation** organized from publicly observable brand visual traits (product website screenshots, marketing materials, public brand guidelines and so on).

---

## 2. Trademark ownership

The following brand names and their related trademarks, logos, fonts, color schemes and so on **belong to their respective owners**:

```
(in alphabetical order, listing only the more common ones)
agentic · airbnb · airtable · ant · apple · application · arc · artistic ·
atelier-zero · bento · binance · bmw · bmw-m · bold · brutalism · bugatti ·
canva · chatgpt · claude · codepen · coinbase · cursor · dribbble · figma ·
glassmorphism · github · google · ibm · linear-app · linkedin · loom · meta ·
microsoft · midjourney · netflix · notion · openai · perplexity · raycast ·
react · spotify · stripe · supabase · tailwind · tencent · tesla · vercel ·
vue · webflow · zoom · ... 
```

**The full list of 149 brands** is available through `ls design-systems/`.

---

## 3. Boundaries of legitimate use

When generating a design draft with `design-systems/<brand>/DESIGN.md`, it is **allowed** to:

- ✅ Use the brand's visual style as an aesthetic reference (at the level of design language such as color, fonts and spacing)
- ✅ Use it in internal design exploration / learning / prototype stages
- ✅ Generate a draft that is "similar in style but different in content" (without confusing product identity)

**Forbidden**:

- ❌ **Directly using the brand's Logo / trademark / registered mark** in a generated draft (unless authorization has been obtained)
- ❌ Publishing a generated draft **in the brand's name** (for example making a draft in Linear's visual style but labeling it with the Linear brand name as a Linear product)
- ❌ Using it for illegal purposes such as **counterfeiting, confusion or fraud**
- ❌ Using it for a product in **direct commercial competition** with the brand that may cause market confusion

---

## 4. Hard rules for Agent output

When `TASK_ROUTER` selects a `design-systems/<brand>/` as the visual source of this task, **the generated HTML must**:

1. **Add one line of attribution in the footer or in an HTML comment**, for example:
   ```html
   <!-- Style inspired by [Brand Name], not affiliated. -->
   ```
   or show it in a small-text area of the page footer:
   ```
   Style inspired by [Brand Name] · Not an official [Brand] product.
   ```

2. **Not use the brand's Logo / trademark in the visible area of the draft** -- unless the user clearly proves they hold legitimate authorization

3. **When the user asks to generate content involving that brand, the Agent must proactively remind them**:
   ```
   Reminder: you are using the visual style of [Brand] as a reference, but the generated draft is not an
   official [Brand] product. Please do not claim externally that this is a [Brand] design.
   ```

---

## 5. Dispute handling

If the owner of [Brand] believes that the content of `design-systems/<brand>/` in this repository is improperly used, or asks for its removal:

1. Contact through a GitHub Issue or the maintainers of this repository
2. The maintainers will respond and remove the corresponding content **within 7 working days**
3. No legal confrontation will be pursued -- this is a personal / learning / design-reference compilation, and the brand owner's request is respected

---

## 6. Acknowledgements

The initial content of this `design-systems/` directory comes from the open-source project [open-design.ai](https://github.com/OpenCoworkAI/open-codesign), under the MIT license. For detailed attribution see [`../NOTICE.md`](../NOTICE.md).

---

**Version**: v1.0
**Effective date**: 2026-05-18
**Maintenance**: when adding a brand, check and update the "Trademark ownership" list and the "Boundaries of legitimate use" clauses of this notice
