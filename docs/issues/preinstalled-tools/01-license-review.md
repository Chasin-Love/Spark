# 01 - Legal Confirmation: Distribution Obligations of Preinstalled Resources

Status: needs-info

## Parent

[Preinstalled tools](../../preinstalled-tools/README.md)

## Items Needing Confirmation

Preinstalled resources are distributed via Spark's CDN and downloaded by the App to user machines. The items below need legal conclusions before resources enter the formal catalog. Development and testing use a local loopback resource service and are not blocked by this ticket.

1. **GPL components**: Poppler (GPL-2.0-or-later), poppler-data (with GPL parts) and Pandoc (GPL-2.0-or-later) are distributed as binaries.
   - Proposed approach: the resource package ships `LICENSES/` (full license texts and NOTICE) and `SOURCES.json` (upstream source URL and digest per component); matching-version source archives are uploaded to the Spark CDN for archive.
   - GPL-2.0 section 3 requires shipping the complete corresponding source with the binary, or a written offer valid at least 3 years. Please confirm whether the proposed approach suffices and whether a written offer or other material is still needed.
2. **Other third-party components**: OpenSSL, SQLite, libffi, Tcl/Tk built into the Python interpreter; cairo (LGPL-2.1 or MPL-1.1), nss (MPL-2.0), freetype (FTL or GPL-2.0) among conda-forge dependencies; LibreOffice and the Windows VC++ runtime; the bundled Noto CJK fonts (OFL-1.1). Please confirm whether aggregating the license texts this way is enough.
3. **User-installed packages**: PyMuPDF (AGPL-3.0) is not preinstalled. When the user needs it, the Agent installs it from PyPI through the plugin flow using the preinstalled Python, writing it into a Spark-managed local directory (the preinstalled Python add-on area `tools/python/versions/<resourceId>/overlay/`); Spark does not distribute it. Compared to the plugin originally having users install it into their own Python, only the install location differs. Please confirm this carries no distribution liability.
4. **Scope of GPL obligations**: Spark's Agent and plugins invoke Poppler and Pandoc command-line programs as separate processes, without linking or modifying them. Please confirm GPL obligations apply only to those programs themselves and do not extend to Spark's own code.

## Existing Conclusions

- 2026-10-29: PyMuPDF preinstall did not pass legal and is not entering the Python resources.

## Acceptance criteria

- [ ] Items 1-4 each have a written conclusion, recorded in this ticket's Comments.
- [ ] The material the conclusions require is written into the [preinstalled tools](../../preinstalled-tools/README.md) "资源制作与发布" ("Resource production and release") section and the related tool specs.
- [ ] If any item fails, the corresponding resource does not enter the formal catalog, and the alternative is recorded in the tool spec.

## Blocked by

None (can start immediately)
