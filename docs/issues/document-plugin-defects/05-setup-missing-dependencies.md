# 05 - Document plugins: install scripts miss dependencies the code uses

Status: needs-triage

## Symptom

The code uses the following dependencies, but the plugins' install scripts do not install them:

| Dependency        | Used at                                                                                       | Install script                                              |
| ----------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| python-docx, lxml | `documents-plugin/skills/docx/scripts/add_toc_placeholders.py:49`, `:453`; always runs when generating a TOC | `docx/env_setup/setup_mac_linux.sh:156-158` installs only defusedxml |
| pdf-lib (npm)     | `pdf-plugin/skills/pdf/scripts/html2pdf-next.js:58`, required on every run                    | No script installs it                                       |
| pdfplumber        | used by the xlsx plugin's `scenes/convert.md`                                                | The xlsx install script does not install it                 |

There is also the reverse problem: xlsx installs and checks XlsxWriter, which the code never uses; pptx lists playwright, sharp and markitdown as required, with no call in SKILL.md.

## Impact

After the local desktop ships preinstalled Python, python-docx, lxml and pdfplumber come from the preinstalled resources and desktop is no longer affected. Remote, Web server, standalone CLI and container environments remain affected. pdf-lib is a Node package and stays affected in every environment until the next round.

## Background

Found while inventorying preinstalled dependencies. Fix timing to be decided separately.
