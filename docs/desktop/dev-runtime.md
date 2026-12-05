# Desktop Dev Runtime Directory

## Rules and Owners

- The macOS dev launch script `packages/desktop/scripts/dev.mjs` designates
  `.zcode-runtime/desktop-dev` under the repo root as the Electron dev copy directory.
- `prepareDevElectronAppBundle` receives the directory through the existing `runtimeRoot` parameter and owns creating,
  validating and reusing `<Electron version>-<arch>/ZCode Dev.app`.
- The copy keeps the existing app identity and `zcode` protocol declaration; Windows, Linux and packaged launch logic is unchanged.
- `.zcode-runtime/` is a rebuildable local artifact and must be ignored by `.gitignore`.

## Switching and Failure Boundaries

The launch script only uses the new directory; it does not migrate or delete the old cache automatically. When the new directory is missing, the existing prepare function creates
the copy; when creation fails, the existing error propagation holds, with no fallback to the old directory.

## Acceptance

1. The directory passed by the launch script matches the one in `.gitignore`.
2. Paths are still isolated by Electron version and architecture; the prepare function's cache reuse and protocol declaration logic is unchanged.
3. Script syntax check, typecheck, lint and architecture checks pass.
