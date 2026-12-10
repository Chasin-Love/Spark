import plugin from "tailwindcss/plugin";
import flattenColorPalette from "tailwindcss/lib/util/flattenColorPalette";

// The color class also carries icon drawing info, ensuring the parent button, nested colors and Tailwind states use the same inheritance chain.
export default plugin(({ matchUtilities, theme, addBase, addUtilities }) => {
  matchUtilities(
    {
      text: (value) => {
        if (
          [
            "inherit",
            "currentColor",
            "currentcolor",
            "var(--color-inherit)",
            "var(--color-current)",
          ].includes(value)
        ) {
          return { "--lucide-stroke": "inherit", "--lucide-filter": "inherit" };
        }
        // Tailwind passes color modifiers like /50 as color-mix; keep its extra alpha.
        const mixed = value.match(
          /^color-mix\(in oklab, (var\(--color-foreground-subt(?:le|lest)\)) ([\d.]+)%, transparent\)$/,
        );
        const color = mixed?.[1] ?? value;
        const tone =
          color === "var(--color-foreground-subtle)"
            ? "0.6"
            : color === "var(--color-foreground-subtlest)"
              ? "var(--lucide-subtlest-opacity)"
              : null;
        const alpha = mixed ? `calc(${tone} * ${Number(mixed[2]) / 100})` : tone;
        return {
          "--lucide-stroke": tone ? "rgb(from currentColor r g b / 1)" : "currentColor",
          "--lucide-filter": tone ? `opacity(${alpha})` : "initial",
        };
      },
    },
    {
      // Judge the level by token identity, not by comparing build-time expanded color values: the dark/light theme overrides them at runtime.
      values: Object.fromEntries(
        Object.keys(flattenColorPalette(theme("colors"))).map((name) => [
          name,
          `var(--color-${name})`,
        ]),
      ),
      type: "color",
    },
  );
  const relativeColorSupport = "@supports (color: rgb(from red r g b / 1))";
  addBase({
    [relativeColorSupport]: {
      // The stroke must first be drawn opaque, then composited over the whole SVG. filter opacity multiplies independently with any existing opacity-*.
      // Limited to Lucide's default stroke entry; other SVGs / custom strokes do not take part.
      'svg.lucide[stroke="currentColor"]': {
        stroke: "var(--lucide-stroke, currentColor)",
        filter: "var(--lucide-filter, none)",
      },
      'svg.lucide[stroke="currentColor"][fill="currentColor"]': {
        fill: "var(--lucide-stroke, currentColor)",
      },
    },
  });
  // Solid status dots and stop buttons must also be filled opaque first; non-Lucide fill-current keeps its original value.
  addUtilities({
    ".fill-current": {
      [relativeColorSupport]: {
        '&:is(.lucide):where(svg[stroke="currentColor"])': {
          fill: "var(--lucide-stroke, currentColor)",
        },
      },
    },
  });
});
