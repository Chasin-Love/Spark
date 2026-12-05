# 04 - pdf plugin: auto-installs missing dependencies without asking the user

Status: needs-triage

## Symptoms

The plugin convention is: large or optional dependencies ask the user first, then install. The two places below install directly:

- `apps/spark-cli/packages/pdf-plugin/skills/pdf/scripts/html2pdf-next.js:89`: runs `npx playwright install chromium` when Chromium is not found. Only `PDF_SKIP_BROWSER_INSTALL=1` skips it (`:562`).
- `apps/spark-cli/packages/pdf-plugin/skills/pdf/scripts/pdf.py:1909-1912`: when `_pdf_stats` lacks pypdf, it tries `pip install`, `--break-system-packages` and `--user` in turn.

## Impact

- The Chromium download is large and the user gets no chance to decline.
- `--break-system-packages` bypasses the system Python's protection. Once the preinstalled Python lands, this code running under it would install pypdf into the preinstalled Python's extra area (pypdf itself is preinstalled, so it should not trigger normally).

## Background

Found while sorting out preinstalled dependencies. The fix timing is to be decided.
