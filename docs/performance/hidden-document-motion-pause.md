# Page Visibility and CSS Animations

2026-11-03: Reverted the policy of globally disabling CSS animations and transitions when the page goes to the background.

- Removed the visibility animation listeners, shared utilities and exports from the desktop and Web (including mobile `/remote`) entries.
- Removed the animation and transition overrides for all elements and pseudo-elements under `html[data-document-hidden]`.
- `animation: none` / `transition: none` cancels animations and may rebuild them on returning to the foreground,
  interfering with component lifecycles. Users reported clear side effects, so this change removes the global policy outright with no restore logic.
- Component-level visibility handling, reduced-motion preferences and browser background throttling keep their existing behavior.

```text
visible → hidden → visible
             └─ The browser manages scheduling; components manage animations; the App does not globally override animation styles
```

Acceptance passed: macOS Electron launch page, 390px Web login page, real hide and restore, covering dark and light themes.
At the entry-layer CSS probes, element and pseudo-element animations kept their original objects with no cancel events, and transition declarations remained;
the old build showed 3 animation cancels and object rebuilds in the same scenario. Run record:
`desktop-e2e-20261103120018850-p11234-98dc3116b27be36f` (2 items passed).
Full business screens, native Windows/Linux windows, real phones and background memory stress tests were not covered.

The original policy mitigated background animations holding unloaded DOM. In the 2026-09-29 historical stress test record,
after GC while hidden there were 235,382 DOM nodes, dropping to 45,297 one second after becoming visible again.
That is not a measurement of the current baseline; reverting the policy does not mean the memory problem is solved, and follow-up should retest per specific component.
