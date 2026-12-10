# 01 - pdf plugin: convert.html and convert.blueprint cannot find the rendering script

Status: needs-triage

## Symptoms

`pdf.py`'s `convert.html` (`convert_html`) and `convert.blueprint` (`convert_blueprint`) both require `scripts/html2pdf.js`:

- `apps/spark-cli/packages/pdf-plugin/skills/pdf/scripts/pdf.py:1838`: raises `DependencyMissing` when it is not found.
- `apps/spark-cli/packages/pdf-plugin/skills/pdf/scripts/pdf.py:2044`: also uses `html2pdf.js`.

`scripts/` only has `html2pdf-next.js` and `html2poster.js`, no `html2pdf.js`. So these two commands always fail.

Evidence comes from reading code and listing directories; the commands were not actually run.

## Background

Found while sorting out preinstalled dependencies, see [preinstalled tools](../../preinstalled-tools/README.md). By agreement it is not fixed in the preinstall rework; the fix timing is to be decided.

## To confirm

- Whether these two commands should switch to `html2pdf-next.js`, or are already deprecated and should be removed from SKILL.md and the command table.
