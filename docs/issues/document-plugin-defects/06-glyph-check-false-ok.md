# 06 - pdf plugin: the missing-glyph check reports "no problem" when PyMuPDF is missing

Status: needs-triage

## Symptoms

- When `check_missing_glyphs` at `apps/spark-cli/packages/pdf-plugin/skills/pdf/scripts/pdf.py:2538` fails to import PyMuPDF, it only prints a warning to stderr and then returns an empty list (`:2544-2548`).
- The caller `font.check` (`:2602`) reports the empty list as `"status": "ok"`.

So when PyMuPDF is missing, the missing-glyph check never runs, yet the result shows a pass.

## Impact

PyMuPDF is not preinstalled (legal did not approve it). When the user has not installed PyMuPDF themselves, this false positive appears in every environment, including desktops where the preinstalled Python is ready.

## To confirm

- Whether a missing dependency should report "not executed" or a non-zero exit code instead of "passed".

## Background

Found while sorting out preinstalled dependencies. The fix timing is to be decided.
