import { build } from "esbuild";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { writeNotices } from "../../office-runtime/scripts/licenses.mjs";

// Build the plugin MCP server and panel page into dist/: server.mjs is self-contained (it does not read node_modules at runtime),
// and the panel script is inlined into panel.html (far below the host's single resource read limit, so no chunking).
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
await rm(dist, { recursive: true, force: true });
await mkdir(join(dist, "ui"), { recursive: true });

const server = await build({
  metafile: true,
  entryPoints: [join(root, "src/server/main.ts")],
  outfile: join(dist, "server.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  legalComments: "none",
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module"; const require=__createRequire(import.meta.url);',
  },
});

const panel = await build({
  metafile: true,
  entryPoints: [join(root, "src/ui/main.tsx")],
  jsx: "automatic",
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2022",
  minify: true,
  legalComments: "none",
  define: { "process.env.NODE_ENV": '"production"' },
  write: false,
});
const html = (await readFile(join(root, "src/ui/panel.html"), "utf8")).replace(
  "/*__SCRIPT__*/",
  () => panel.outputFiles[0].text.replaceAll("</script", "<\\/script"),
);
await writeFile(join(dist, "ui", "panel.html"), html);
await writeNotices([server.metafile, panel.metafile], join(dist, "THIRD_PARTY_NOTICES.txt"));
