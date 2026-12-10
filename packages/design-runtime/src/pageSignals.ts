import type { DesignPageSignals } from "./contract.js";

// Reads design-draft signals: the data-forge-design marker, CSS variable names declared in :root / html rules, data-variant schemes, section.slide.
// The host uses them to decide whether the design tools auto-appear; the runtime's read-info uses them too, keeping both consistent.
// Injected into the page via `.toString()`; the function body may only use parameters and page globals.

export function readDesignPageSignals(maxCount: number): DesignPageSignals {
  const cssVariableNames: string[] = [];
  const visit = (rules: CSSRuleList) => {
    for (const rule of Array.from(rules)) {
      if (cssVariableNames.length >= maxCount) return;
      if (rule instanceof CSSStyleRule && /(^|,)\s*(:root|html)\s*(,|$)/u.test(rule.selectorText)) {
        for (const property of Array.from(rule.style)) {
          if (cssVariableNames.length >= maxCount) return;
          if (property.startsWith("--") && !cssVariableNames.includes(property)) {
            cssVariableNames.push(property);
          }
        }
      } else if (rule instanceof CSSMediaRule || rule instanceof CSSSupportsRule) {
        visit(rule.cssRules);
      }
    }
  };
  for (const styleSheet of Array.from(document.styleSheets)) {
    try {
      visit(styleSheet.cssRules);
    } catch {
      // Cross-origin stylesheets are unreadable; skipped.
    }
  }
  const variants: string[] = [];
  for (const element of Array.from(document.body?.querySelectorAll("[data-variant]") ?? [])) {
    const value = element.getAttribute("data-variant")?.trim();
    if (value && !variants.includes(value)) variants.push(value);
    if (variants.length >= maxCount) break;
  }
  return {
    isDesignDocument: document.documentElement.hasAttribute("data-forge-design"),
    cssVariableNames,
    variants,
    slideCount: document.querySelectorAll("section.slide").length,
  };
}
