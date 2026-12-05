# Preinstalled tools contract

- \`contract.ts\` provides browser-safe strict schemas; \`node.ts\` provides publish paths and the pure-byte rewrite algorithm, no IO.
- The catalog is an ordered list of tool descriptions. Resources use \`platforms\`, \`binaryArch\`, \`archive\`, \`requiredFiles\`, \`entries\`, \`runtimeChecks\`, with no tool-specific fields.
- The catalog stores only \`archive.path\` relative paths. Main picks the resource by platform and joins the path onto the ordered, deduped download-base list; default bases sort by region preference, override bases are used in config order. The Host does not receive the catalog.
- The catalog rejects duplicate tools, overlapping platform resources, entries shared across tools, missing entry targets, external runtime checks, full download URLs, explicit download lists, and region groups.
- A tool with no published resource keeps its description with a null target; the UI does not maintain another tool list.
- When a download base is invalid, the assembled result still keeps all tool descriptions with null targets and returns the base error for Main to log; it does not fall back to other bases. Only an invalid catalog itself fails wholesale.
- \`tools\` null in the init message means the manifest is unavailable, distinct from a legal empty list; the preinstall process uses this to skip all catalog-owned reclamation.
- In-resource paths are relative paths with no empty segments, \`.\`, \`..\`, drive letters, backslashes, or NUL. Extraction/file validation must also ensure real paths stay in bounds.
- A resource may declare rewrites: each item has a safe relative path, a non-empty NUL-free placeholder, and a text/binary/binary-dir-prefix mode. Rewrites run only against this run's staging and are never written into the published install record.
- The install record is fixed at \`tools/<toolId>/installation.json\`, storing the published required files and entry definitions; the preinstall process is the only writer.
- Record reads check tool/platform/arch, version directory, and required files. Entries are derived from the record; old entries are not rebuilt by reading current target fields.
- Commands prepare/cancel/delete carry toolId; the full snapshot is \`{autoInstallEnabled, tools[]}\`, and the prepare phase includes queued.
- Runtime validation on all three sides: preload, Main, utilityProcess; a command receipt only means the request completed and is not a second copy of UI state.
- Install records no longer contain installationId, call markers, delete gates, or delete intent records; the actual process occupancy probe is deletion's external check.
- \`preinstalledToolArtifactSchema\` and the archive identity schema are consumed by the shared build and publish chain in \`scripts/preinstalled-tools/\`; the resource format uses the same contract as the App runtime.

- 04: installed in state is a projection of a valid install record's resource identity, version, and size, independent of the current target. When target is empty but installed exists it is still ready; a different target is not-installed, shown as updatable by the UI.
- Each tool's state carries \`agentEnabled\`; \`set-agent-enabled\` must carry toolId and a boolean. The disabled ID list is written only by the local preinstall process; default is all enabled.

- entryOutOfSync is independent of prepare errors; sync-entries carries only toolId, meaning rebuild entries from saved facts, not re-download.

- Directory prefix mode keeps the placeholder slot's byte width, padding with /, rejecting every occurrence whose successor is not /, NUL, or EOF. The shared Node byte algorithm serves both the build check and the installer; error code unsupported means only an over-long UTF-8 path, and install ownership, cancel, and re-signing remain the desktop module's job. Windows resources cannot declare directory prefix mode.
