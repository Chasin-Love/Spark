# Local fonts and scripts

Skeleton pages link `fonts/fonts.css` (local copies of the common Google Fonts, latin subset only) and
`scripts/` (Chart.js, GSAP) from `design-resources/`. Nothing is loaded from the internet.

When you copy a page out of `design-resources/`, copy `fonts/` and `scripts/` next to it and keep the relative
link. Do not add Google Fonts or CDN links. Chinese text: `fonts-sc.css` (loaded by `fonts.css`) adds Noto Sans SC and Noto Serif SC, weights 400 and 700, from `files-sc/` (SIL Open Font License, licence texts included). If a page needs another font that is not in `fonts.css`,
use a system font stack.
