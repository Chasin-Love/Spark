# office-runtime

The viewer panels of the built-in document plugins (documents, pdf, presentations, spreadsheets) share this one runtime. Each plugin declares its panel title and format with the `office` field in its own package.json, and points its `build` script to this package's `scripts/build.mjs`; the build keeps only the parser and viewer of that plugin's format, and outputs to `dist/` in the plugin root. For the panel, MCP tools and anchor syntax see [src/CONTRACT.md](src/CONTRACT.md).

Invariants:

- The plugin name comes from the plugin's `.forge-plugin/plugin.json`, and it is at the same time the MCP service name, the panel surface id and the `ui://<name>/` resource prefix; it cannot be derived from the directory name (the directory name carries a `-plugin` suffix).
- The build always produces the `OFFICE_RUNTIME_OUTPUTS` of `contract.ts`. The official plugin definitions, the SEA manifest, desktop packaging and remote assets all list them as required assets, so when the artifact paths change these places must change together.
- Artifacts are self-contained: `dist/server.mjs` and the panel script are bundled with all dependencies by esbuild, and nothing is read from `node_modules` at run time; third-party licenses are written into the artifacts as `dist/THIRD_PARTY_NOTICES.txt`.
- 查看器只读：面板和工具从不写工作区文件。
