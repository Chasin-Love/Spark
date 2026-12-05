# 03 - Documents plugin: FONT_DIR on Linux does not match the actual install directory

Status: needs-triage

## Symptoms

- `apps/spark-cli/packages/documents-plugin/skills/docx/env_setup/env_check.sh:25-29`: non-macOS systems set `FONT_DIR` to `/usr/share/fonts`.
- `apps/spark-cli/packages/documents-plugin/skills/docx/env_setup/setup_mac_linux.sh:192`: on Linux, fonts are actually installed to `~/.local/share/fonts`.

The two directories do not match. Also, no plugin code reads `FONT_DIR`; the code finds fonts through hardcoded absolute paths, `fc-list` or font names.

## To confirm

- Whether `FONT_DIR` still has a use; delete it if not, or align it with the install directory if it does.
- The pdf and xlsx plugins' env_check need checking together.

## Background

Found while sorting out preinstalled dependencies. The fix timing is to be decided.
