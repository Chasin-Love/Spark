import { defineConfig } from "tsup";

// A declaration package for plugin authors outside the repo (docs/plugins/extension-host.md §17.9):
// tsup's dts uses rollup-plugin-dts internally, inlining the protocol modules' and session-control's declarations into dist, leaving zod the only external dependency.
// Inlined sources resolve per their own package conventions: shared's `#src/*` and session-control's `#session-control/*` are mapped here,
// or rollup would treat them as external modules and leave them in the output, unresolvable outside the package.
export default defineConfig({
  entry: {
    index: "src/contract.ts",
    manifest: "src/manifest.ts",
    sessions: "src/sessions.ts",
    "protocol-v4": "src/protocol-v4.ts",
  },
  format: ["esm"],
  outDir: "dist",
  clean: true,
  dts: {
    only: true,
    resolve: [/^@forge\//, /^#/],
    compilerOptions: {
      // tsup sets baseUrl internally, which TypeScript 6 reports as deprecated.
      ignoreDeprecations: "6.0",
      composite: false,
      declarationMap: false,
      // Inlined sources live all over packages/, so rootDir points at the repo root.
      rootDir: "../..",
      // The inlined v4 protocol sources contain runtime code using DOM and Node global types; the output keeps only the declarations the exports use.
      lib: ["es2024", "dom"],
      types: ["node"],
      paths: {
        "@spark/shared/extension-host": ["../shared/src/extension-host/index.ts"],
        "@spark/shared/forge-protocol-v4": ["../shared/src/forge-protocol-v4/index.ts"],
        "@spark/session-control/contracts": ["../session-control/src/contract.ts"],
        "#src/*": ["../shared/src/*"],
        "#session-control/*": ["../session-control/src/*"],
      },
    },
  },
});
