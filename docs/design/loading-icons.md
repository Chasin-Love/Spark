# Loading Icons

Lucide loading icons in the UI uniformly import `LoaderCircle` from `lucide-react`; both direct rendering and status icon mapping use this name, never `LoaderIcon`, `Loader2`, `Loader2Icon` or `LoaderCircleIcon`.

The shared `Spinner` keeps its original interface, `role="status"`, internationalized loading copy and className merging, and switches internally to `LoaderCircle`. Callers do not need to change components.

This change only unifies the shape and import name. Sizes, strokes, semantic colors, opacity, spin animation, reduced-motion settings and display conditions everywhere are kept. Existing non-rotating status icons stay as they are. Custom working animations are not Lucide loading icons and are out of scope.

Desktop and mobile Web use the same shape; Zai Light / Zai Dark keep the existing theme colors. No platform checks or new loading states may be introduced.

## Acceptance

- The source no longer references the old names above; `Loader2` was already an alias of the circle icon, so replacing it does not change appearance.
- The shared `Spinner` renders `.lucide-loader-circle`, keeping the accessible name, size and rotation.
- Reuse SPT06 from `packages/ui/test/browser/manual-review/pending/new-task-rendering.test.mjs` to check sidebar loading at desktop/mobile widths in light and dark themes: the ring shows and spins while running and disappears when done.
- Related tests use the `.lucide-loader-circle` selector. Browser fixture verification does not equal real mobile transport or multi-OS whole-machine acceptance.
