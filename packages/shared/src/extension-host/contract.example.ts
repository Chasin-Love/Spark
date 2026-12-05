import {
  applyContributionMessage,
  resolvePluginManifest,
  validateExtensionManifest,
  type ContributionSnapshot,
} from "#src/extension-host/contract.js";

// Two-step manifest validation: a newer-version plugin installed on an older host gets incompatible, not invalid.
export const incompatibleExample = validateExtensionManifest({
  engines: { zcode: "^2.0.0" },
  unknownField: true,
});

export const invalidExample = validateExtensionManifest({
  engines: { zcode: "^1.0.0" },
  contributes: { commands: [{ id: "open", titel: "typo" }] },
});

// After reading plugin.json the Window Host generates one static table item and the extension declaration: entries of the top-level slots use target to point at the object to open;
// an unknown slot id only records a diagnostic, and an entry referencing an undeclared view makes only that entry unavailable.
export const staticEntryExample = resolvePluginManifest(
  { pluginId: "demo@local", name: "demo", rootPath: "/Users/dev/plugins/demo" },
  {
    status: "ok",
    manifest: {
      name: "demo",
      extension: {
        engines: { zcode: "^1.0.0" },
        main: "./dist/extension.js",
        contributes: { views: [{ id: "panel", title: "Demo" }] },
      },
      slots: {
        "sidePane.launcher": [
          { id: "open-panel", target: { view: "panel" } },
          { id: "broken", target: { view: "missing" } },
        ],
        "future.slot": [{ id: "later", target: { view: "panel" } }],
      },
    },
  },
);

// The receiver keeps only the latest snapshot: a delta's rev must be larger with the same gen, otherwise it is discarded (returns null).
const base: ContributionSnapshot = {
  kind: "snapshot",
  gen: 1,
  rev: 1,
  extensions: [{ pluginId: "demo@local", state: "active" }],
  values: {},
};
export const afterDelta = applyContributionMessage(base, {
  kind: "delta",
  gen: 1,
  rev: 2,
  itemId: "demo@local/status",
  scopeKey: "app",
  value: { text: "ready" },
});
