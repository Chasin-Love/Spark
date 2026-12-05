# Official document plugins

The former `document-skills` is split by format into four independent content plugins, plus a built-in standalone `image-search` image-search plugin, all enabled by default with the client:

| Plugin        | Skill | Source directory                               |
| ------------- | ----- | ---------------------------------------------- |
| documents     | docx  | `apps/spark-cli/packages/documents-plugin`     |
| pdf           | pdf   | `apps/spark-cli/packages/pdf-plugin`           |
| presentations | pptx  | `apps/spark-cli/packages/presentations-plugin` |
| spreadsheets  | xlsx  | `apps/spark-cli/packages/spreadsheets-plugin`  |

## Provenance

Since 2026-10-29, the four document plugins use this repository as their sole source of truth: plugin changes are made directly in this repository and version-bumped per the versioning rules, no longer changed in the plugin main repository first and then imported.

Earlier production content came from the plugin main repository; the LibreOffice increment was last imported from local upstream commit `583d3759112d8350d93f58cb4848600da590d6b5` (TREE `970a9044e75d27355913f5cf01b1a43b8cfc70b6`). The provenance and the 63 per-file records are in [08-source-import.json](issues/document-tool-preinstall/08-source-import.json), kept as history only.

Viewer artifacts are still built by this repository's [office-runtime](../apps/spark-cli/packages/office-runtime/CONTRACT.md), following the [built-in viewer panels spec](plugins/2026-10-15-office-viewer-builtin-panels-spec.md).

Unmanaged environments keep the existing program discovery and installation semantics; system programs have no minimum-version threshold.

Current versions: documents, presentations, and spreadsheets are `0.2.10`; pdf is `0.2.11`. Starting from this version the visual-acceptance sub-agent is no longer provided (see below); the content differs from the earlier `0.2.9` and `0.2.10`, hence another version bump; the new version uses a new cache directory, so upgraded users no longer load the sub-agent from the old cache either. System programs keep their symlink invocation names so multi-entry dispatch does not break.

License: the four document plugins and the image-search plugin are all Apache-2.0. This round keeps the existing license files, imports no differently licensed text from the old upstream, and changes no license grant.

Display-name mapping: Documents / Word document, Presentations / presentation document, PDF / PDF, Spreadsheets / spreadsheet, Image Search / image search.

## Discovery, enablement, and upgrade

The Bootstrap official definition is the authoritative source for the built-in catalog and default enablement; the Settings default list must match it.
Startup → seed the four standalone caches → rebuild the built-in marketplace shards → existing plugin discovery reads the shards → skills and viewer panels are exposed.
The caches are `~/.spark/cli/plugins/cache/zcode-plugins-official/<plugin name>/<plugin version>/` respectively, the version taken from the consistent declaration across package/manifest and Bootstrap.
Each plugin can be enabled, disabled, uninstalled, and restored independently; the built-in `document-skills` entry is no longer published.
The old aggregate plugin cache and user configuration are not deleted; the rebuilt built-in shards no longer reference the old directory.
Marketplace plugins the user installed separately are still handled by the existing install and enablement configuration, and are not automatically rewritten or uninstalled.

The four plugins provide no sub-agents: since documents/presentations/spreadsheets `0.2.10` and pdf `0.2.11`,
`agents/visual-judge.md` is deleted, the manifest no longer declares `agents`, and the Settings sub-agent list no longer shows
`<plugin name>:visual-judge`. When generating documents, no sub-agent is dispatched for visual acceptance; when a visual check is needed, the Agent renders the artifact into an image
and inspects it once itself, without calling an external VLM. There is no separate switch for plugin sub-agents.
The former `judge` name is likewise no longer provided. Each plugin carries only its own format skill; the four plugins themselves no longer declare
the `image_search` MCP; image search is provided by the default-enabled `image-search` plugin, version `0.1.1`, accessing `${SPARK_BASE_URL}/api/v1/mcp/server/image_search` through the existing official JWT authentication; no local MCP runtime is added.
The `image-search` cache path is `~/.spark/cli/plugins/cache/zcode-plugins-official/image-search/0.1.1/`.

## Packaging and acceptance

filesystem seed, SEA, Electron Node bundle, remote prebuild, server remote deployment, and container evaluation
must use the five directories. The four document plugins must also keep `scripts/zcode_libreoffice.py` and the complete `scripts/libreoffice-profile/`; the four copies must be byte-identical, checked by the engineering gate. Each release unit must validate its own `skills/<format>/SKILL.md`
and `skills/<format>-viewer/SKILL.md`; missing any required asset must not be marked a complete cache. The four document plugins no longer carry `agents/`, and no longer list sub-agent files as required assets.
All version authorities (package, manifest, Bootstrap, SEA) and cache paths must agree, and any content change must bump the version.

Acceptance coverage: the four plugins are discovered by default and can be disabled independently; the old aggregate entry is no longer built in; the four skill categories are each discoverable;
the Settings sub-agent list shows none of the four `<plugin name>:visual-judge`; filesystem/SEA integrity rejects missing skill or panel assets;
the desktop and remote packaging manifests omit none of the plugins.
This round changes only plugin content and distribution manifests, not desktop continuous or mobile replayable session semantics.

## Dependency boundary

Built-in skills and viewer panels being available does not mean the document conversion and recalculation environment is ready.

The contract since 2026-10-29 is in [Preinstalled tools](preinstalled-tools/README.md); below is the plugin-side summary. The preinstall pipeline and plugin invocation are implemented; resource publication of the formal catalog and acceptance on some platforms are still incomplete, so a complete preinstalled environment has not yet been delivered to users.

The local desktop preinstalls five tools: Python (including the packages the plugins' main flows use), qpdf, Pandoc, Poppler, and LibreOffice. Plugins do not replace the tools and libraries they depend on; they only change "where to find the tools" and the guidance when they are missing:

| Tool                  | How the plugin invokes it                                                                                                        | When not ready or switch off     |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| Poppler, Pandoc, qpdf | The original command name, e.g. `pdftoppm`. The preinstalled entries come first in the Agent PATH                                | Falls back to the program the user installed |
| Python                | Looks for `zcode-python` first, then `python3`; both run scripts and installed packages are written this way, see the [Python spec](preinstalled-tools/python.md#plugin-calling-rules) | Falls back to the user's `python3` |
| LibreOffice           | Unified entry `scripts/zcode_libreoffice.py`, which looks for `zcode-soffice` first                                              | Uses the system version (any version, including Dev) |

- Packages installed under the preinstalled Python go into its add-on area and do not modify the preinstalled bundle. When installation fails or the preinstalled Python cannot run, the Agent explains why first, then the user chooses whether to use their own Python instead.
- When the preinstalled LibreOffice version fails to start or run, the unified entry cleans up first, then retries once with the system version; a system failure is reported directly, and a cancel does not rerun. Each invocation uses its own profile; recalculation uses this run's macro receipt; the user's default configuration is not modified.
- When none of the tools is available (same for all five): a desktop with `SPARK_PREINSTALLED_TOOLS_AVAILABLE` first explains that the preinstalled versions are not ready or are turned off and points to "Help → Preinstalled tools", letting the user choose to wait, turn on the switch, or continue the plugin's original way (e.g. install per setup.md); other environments keep the original installation guidance.
- Not preinstalled: Node.js and npm packages, tectonic, Chromium, Ghostscript, tesseract, pytesseract, markitdown, adjustText, PyMuPDF. They are still handled by the plugins' existing environment checks and installation instructions.
- Web server, standalone CLI, container, and remote environments have no entry directory or variable and behave the same as now. Preinstall is local only and is not deployed to SSH, WSL, Docker, or other remote workspaces.

Script relative paths are based on the base directory returned by the Skill tool. The four format Skills live at `skills/<format>/`, the unified entry resolves from that directory as `../../scripts/zcode_libreoffice.py`, and the configuration templates live in `libreoffice-profile/` under the same script directory.
