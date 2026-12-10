# 02 - Documents plugin: the font list is absolute paths, so CDN download URLs may be misjoined

Status: needs-triage

## Symptoms

- Every line in `apps/spark-cli/packages/documents-plugin/skills/docx/env_setup/font_list.txt` is an absolute path, e.g. `/usr/share/fonts/truetype/chinese/SarasaMonoSC-Regular.ttf`.
- `apps/spark-cli/packages/documents-plugin/skills/docx/env_setup/setup_mac_linux.sh:186` sets the CDN root, and `:221` appends each line directly after the root. The resulting URL looks like `<CDN root>//usr/share/fonts/...`.
- The example URL in setup.md is `<CDN root>/chinese/...`; the two do not match.

Inference: with the current script, all font downloads may fail. Not verified online. The pdf and xlsx plugins' font lists and scripts need checking together.

## Related issues

- setup.md says 78 fonts and lists emoji, Calibri and Japanese Gothic; the list actually has 80 lines and 77 distinct file names, none of those three. The pdf plugin's list has 82 lines with 2 duplicates.

## Background

Found while sorting out preinstalled dependencies. This round of preinstalling does not preinstall standalone font resources and the plugins' font install flow is unchanged, so this issue still affects users. The fix timing is to be decided.
