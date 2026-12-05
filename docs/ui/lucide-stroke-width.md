# packages/ui Unified lucide Stroke Width

`packages/ui` imports icons directly from `lucide-react` and uses the official `LucideProvider` at the app root to set a unified default stroke width.

Current default:

- `DEFAULT_LUCIDE_STROKE_WIDTH = 1.5`

Conventions:

- `packages/ui/src/Root.tsx` injects the default with `LucideProvider`, keeping stroke thickness consistent across the whole UI.
- An icon with special visual needs can still pass `strokeWidth` explicitly to override the default.
- New icons are imported directly from `lucide-react`; no project-internal icon forwarding wrapper is maintained anymore.
- The custom window icons live in `components/icons/windowIcons.ts`, created through the official `createLucideIcon`, inheriting `currentColor` and the global stroke width; the maximize/restore shapes reuse the provided SVG paths and contain no white backplate.
- Window icons use a 24×24 viewBox with the shape kept inside the 5–19 coordinate range; the restore icon's front layer is a 10×10 rounded rect starting at `(5, 9)`. Button sizes do not change with the shape path.
