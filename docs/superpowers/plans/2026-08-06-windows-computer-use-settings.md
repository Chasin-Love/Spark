# Windows computer control settings Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** make the Windows desktop settings page show the "computer control" section, offering only the official `forge-cua` plugin master switch shared with macOS.

**Architecture:** the settings page config changes to be generated from explicit `isMacDesktop` / `isWindowsDesktop` props, avoiding the Web side leaking desktop capabilities through user agent dependence. `ComputerUseSection` keeps the shared plugin switch flow, while separating local Windows "switch capability" from the macOS-only permission, Helper and additional-settings capabilities.

**Tech Stack:** React 19、TypeScript、Zustand、Vitest、Testing Library、Tailwind CSS

## Global Constraints

- Windows and macOS must reuse `SPARK_CUA_OFFICIAL_PLUGIN_ID`, the plugin store and the `setEnabled` flow.
- Windows shows only the master switch, not picture-in-picture, background mode, Helper status or authorization content.
- The existing complete macOS settings and permission capability checks stay unchanged.
- Linux, plain Web, phone remote control and remote workspaces do not get this local settings capability.
- The UI keeps reusing `SettingsGroupCard`, `SettingsRow`, `Switch` and the existing i18n copy.
- No new protocol, settings field, runtime, local host or remote-control state.
- Write tests before all implementation code and confirm the tests fail as expected.
- Must run `pnpm typecheck` and `pnpm lint` before completion.

---

## File Structure

- Modify: `packages/ui/src/settings/settingsPageConfig.ts` - generate visible sections per desktop platform, and resolve platform-visible navigation targets.
- Modify: `packages/ui/src/settingsPageHelpers.tsx` - re-export the platform config functions to the settings page.
- Modify: `packages/ui/src/SettingsPage.tsx` - use the platform config, protect the initial target and navigation intents, and pass the Windows flag to the computer control section.
- Modify: `packages/ui/test/settingsPageConfig.test.ts` - cover macOS, Windows, non-desktop sections and invisible-target fallback.
- Modify: `packages/ui/test/settingsPageIntegratedTerminalShell.test.ts` - make the existing SettingsPage test mock provide the new config function interface.
- Modify: `packages/ui/src/settings/ComputerUseSection.tsx` - Windows reuses the master switch; macOS exclusively owns additional settings and permission side effects.
- Create: `packages/ui/test/computerUseWindowsSettings.test.ts` - render-level verification that Windows has only the master switch and calls the shared plugin toggle flow.

---

### Task 1: platform-aware settings section config

**Files:**

- Modify: `packages/ui/test/settingsPageConfig.test.ts`
- Modify: `packages/ui/src/settings/settingsPageConfig.ts`

**Interfaces:**

- Produces: `createSettingsPageConfig(options: { isMacDesktop?: boolean; isWindowsDesktop?: boolean })`
- Produces: `resolveSettingsSectionForPlatform(section, visibleSections, fallbackSection?)`
- Returns: `{ settingsSections, settingsSectionGroups }`

- [ ] **Step 1: write failing tests for platform config and target fallback**

In `packages/ui/test/settingsPageConfig.test.ts`, change to reading the config through the factory, and add these assertions:

```ts
it.each([
  ["macOS", { isMacDesktop: true }, true],
  ["Windows", { isWindowsDesktop: true }, true],
  ["Web/Linux", {}, false],
] as const)("%s 的电脑控制入口符合桌面平台边界", async (_name, options, expected) => {
  const { createSettingsPageConfig } = await loadSettingsPageConfig("test");
  const { settingsSections } = createSettingsPageConfig(options);

  expect(settingsSections.some((section) => section.id === "computerUse")).toBe(expected);
});

it("不可见的电脑控制落点回退到 general", async () => {
  const { createSettingsPageConfig, resolveSettingsSectionForPlatform } =
    await loadSettingsPageConfig("test");
  const { settingsSections } = createSettingsPageConfig({});

  expect(resolveSettingsSectionForPlatform("computerUse", settingsSections, "general")).toBe(
    "general",
  );
});
```

Also change the existing ordering test to call `createSettingsPageConfig({})`; its non-desktop expected order stays without
`computerUse`。

- [ ] **Step 2: run the tests and confirm red**

Run:

```powershell
pnpm exec vitest run packages/ui/test/settingsPageConfig.test.ts
```

Expected: FAIL, reporting `createSettingsPageConfig` or `resolveSettingsSectionForPlatform` not yet exported.

- [ ] **Step 3: implement the minimal platform config factory**

In `packages/ui/src/settings/settingsPageConfig.ts`, remove the `IS_MACOS_DESKTOP` dependency and implement:

```ts
export interface SettingsPageConfigOptions {
  isMacDesktop?: boolean;
  isWindowsDesktop?: boolean;
}

export function createSettingsPageConfig({
  isMacDesktop = false,
  isWindowsDesktop = false,
}: SettingsPageConfigOptions = {}) {
  const showComputerUse = isMacDesktop || isWindowsDesktop;
  const settingsSections = BASE_SETTINGS_SECTIONS.filter((section) => {
    if (section.id === "computerUse" && !showComputerUse) return false;
    return isSettingsSectionEnabled(section.id);
  });
  const settingsSectionGroups = BASE_SETTINGS_SECTION_GROUPS.map((group) => ({
    ...group,
    sections: settingsSections.filter((section) => section.groupId === group.id),
  })).filter((group) => group.sections.length > 0);

  return { settingsSectionGroups, settingsSections };
}

export function resolveSettingsSectionForPlatform(
  section: SettingsSectionId,
  visibleSections: ReadonlyArray<Pick<SettingsSectionDefinition, "id">>,
  fallbackSection: SettingsSectionId = "general",
): SettingsSectionId {
  if (visibleSections.some((candidate) => candidate.id === section)) return section;
  if (visibleSections.some((candidate) => candidate.id === fallbackSection)) {
    return fallbackSection;
  }
  return visibleSections[0]?.id ?? "general";
}
```

- [ ] **Step 4: run the config tests and confirm green**

Run:

```powershell
pnpm exec vitest run packages/ui/test/settingsPageConfig.test.ts
```

Expected: PASS; all settings ordering, platform entry and target fallback assertions pass.

---

### Task 2: SettingsPage uses platform config and routes safely

**Files:**

- Modify: `packages/ui/src/settingsPageHelpers.tsx`
- Modify: `packages/ui/src/SettingsPage.tsx`
- Modify: `packages/ui/test/settingsPageIntegratedTerminalShell.test.ts`
- Test: `packages/ui/test/settingsPageConfig.test.ts`

**Interfaces:**

- Consumes: Task 1's `createSettingsPageConfig` and `resolveSettingsSectionForPlatform`
- Produces: SettingsPage's single current-platform `settingsSections` / `settingsSectionGroups`
- Produces: `ComputerUseSection.isWindowsDesktop`

- [ ] **Step 1: extend the existing SettingsPage test mock, exposing the new interface gap first**

Change the `settingsPageHelpers.js` mock in
`packages/ui/test/settingsPageIntegratedTerminalShell.test.ts` to a factory returning a fixed config:

```ts
const settingsSections = [
  {
    id: "general",
    titleId: "settings.general",
    navLabelId: "settings.general",
    icon: () => null,
  },
];
const settingsSectionGroups = [
  {
    id: "basics",
    titleId: "settings.general",
    sections: settingsSections,
  },
];

vi.mock("../src/settingsPageHelpers.js", () => ({
  createSettingsPageConfig: () => ({ settingsSectionGroups, settingsSections }),
  resolveSettingsSectionForPlatform: (section: string) => section,
  GeneralSectionContent: (props: Record<string, unknown>) => {
    generalSectionCapture.props = props;
    return createElement("div", null, "general");
  },
  GeneralSectionHeader: () => null,
}));
```

Run the tests while the real `settingsPageHelpers.tsx` has not re-exported the new interface yet, confirming the test
environment still clearly exposes the export mismatch before SettingsPage switches interfaces.

- [ ] **Step 2: re-export the platform config functions at the helper layer**

In `packages/ui/src/settingsPageHelpers.tsx`, change to:

```ts
import {
  createSettingsPageConfig,
  resolveSettingsSectionForPlatform,
  type SettingsSectionId,
} from "@/settings/settingsPageConfig.js";

export type { SettingsSectionId };
export { createSettingsPageConfig, resolveSettingsSectionForPlatform };
```

- [ ] **Step 3: SettingsPage generates the current-platform config and protects the initial target**

At the top of the component in `packages/ui/src/SettingsPage.tsx`, generate the config:

```ts
const { settingsSectionGroups, settingsSections } = useMemo(
  () =>
    createSettingsPageConfig({
      isMacDesktop: Boolean(isMacDesktop),
      isWindowsDesktop: Boolean(isWindowsDesktop),
    }),
  [isMacDesktop, isWindowsDesktop],
);
```

When initializing `activeSection`, resolve through platform visibility:

```ts
const [activeSection, setActiveSection] = useState<SettingsSectionId>(() => {
  const initialSection = resolveSettingsSectionForPlatform(
    consumeInitialSettingsSection("general"),
    settingsSections,
    "general",
  );
  writeLastSettingsSectionPreference(initialSection);
  return initialSection;
});
```

Update the navigation callback so a runtime intent cannot jump to an invisible page either:

```ts
const setActiveSettingsSection = useCallback(
  (section: SettingsSectionId, fallbackSection: SettingsSectionId = activeSection) => {
    const globallyResolved = resolveSettingsSection(section, fallbackSection);
    const resolvedSection = resolveSettingsSectionForPlatform(
      globallyResolved,
      settingsSections,
      fallbackSection,
    );
    setActiveSection(resolvedSection);
    writeLastSettingsSectionPreference(resolvedSection);
  },
  [activeSection, settingsSections],
);
```

Change the sidebar and active meta to use `settingsSectionGroups` and `settingsSections` respectively, and pass to the component:

```tsx
<ComputerUseSection
  isWindowsDesktop={Boolean(isWindowsDesktop)}
  workspacePath={activeWorkspacePath}
  workspaceIdentity={activeWorkspaceIdentity}
  remoteSessionId={activeWorkspaceTab?.remoteSessionId}
  remoteTarget={activeWorkspaceTab?.remoteTarget}
  localWorkspacePath={activeWorkspaceTab?.localWorkspacePath}
/>
```

- [ ] **Step 4: run the SettingsPage-related tests**

Run:

```powershell
pnpm exec vitest run packages/ui/test/settingsPageConfig.test.ts packages/ui/test/settingsPageIntegratedTerminalShell.test.ts
```

Expected: PASS; platform config ordering, invisible-target fallback and the existing Windows terminal settings tests all pass.

---

### Task 3: Windows renders only the shared master switch

**Files:**

- Create: `packages/ui/test/computerUseWindowsSettings.test.ts`
- Modify: `packages/ui/src/settings/ComputerUseSection.tsx`

**Interfaces:**

- Consumes: `ComputerUseSectionProps.isWindowsDesktop?: boolean`
- Consumes: `SPARK_CUA_OFFICIAL_PLUGIN_ID`
- Preserves: `usePluginManagementStore.setEnabled(pluginId, next, pluginManagementService)`

- [ ] **Step 1: write failing tests for Windows rendering and switch behavior**

Create `packages/ui/test/computerUseWindowsSettings.test.ts`, mocking platform, services, permission hooks, settings
hooks, i18n and the plugin store. Core cases:

```tsx
it("Windows 只展示共享总开关", () => {
  render(
    <ComputerUseSection
      isWindowsDesktop
      workspacePath="C:\\workspace"
      workspaceIdentity="local-workspace"
    />,
  );

  expect(screen.getByText("settings.computerUse.toggleLabel")).toBeTruthy();
  expect(screen.queryByText("settings.computerUse.pipModeLabel")).toBeNull();
  expect(screen.queryByText("settings.computerUse.backgroundModeLabel")).toBeNull();
  expect(screen.queryByText("settings.computerUse.helperLabel")).toBeNull();
  expect(screen.queryByText("cuaPermission.perm.accessibility")).toBeNull();
  expect(screen.queryByText("cuaPermission.perm.screenRecording")).toBeNull();
});

it("Windows 总开关复用官方 forge-cua 启停流程", async () => {
  render(
    <ComputerUseSection
      isWindowsDesktop
      workspacePath="C:\\workspace"
      workspaceIdentity="local-workspace"
    />,
  );

  fireEvent.click(screen.getByRole("switch", { name: "settings.computerUse.toggleLabel" }));

  await waitFor(() => {
    expect(setEnabled).toHaveBeenCalledWith(
      SPARK_CUA_OFFICIAL_PLUGIN_ID,
      false,
      pluginManagementService,
    );
  });
});
```

Also add a macOS regression case confirming PiP, background mode and the two permission rows still render when the plugin is enabled.

- [ ] **Step 2: run the new tests and confirm red**

Run:

```powershell
pnpm exec vitest run packages/ui/test/computerUseWindowsSettings.test.ts
```

Expected: FAIL; the current component has no `isWindowsDesktop` capability and is wholly hidden by the macOS-only gate.

- [ ] **Step 3: split local platform capabilities and render the minimal Windows UI**

Add to `ComputerUseSectionProps`:

```ts
isWindowsDesktop?: boolean;
```

Split the platform boundary in the component:

```ts
const isLocalWorkspace =
  !remoteSessionId &&
  !remoteTarget &&
  !(workspaceIdentity?.trim() && isRemoteWorkspaceIdentity(workspaceIdentity.trim()));
const supportsLocalMacWorkspace =
  !isWindowsDesktop && supportsLocalMacCuaPermissionOnboarding(platform) && isLocalWorkspace;
const supportsLocalWindowsWorkspace = Boolean(isWindowsDesktop) && isLocalWorkspace;
const supportsComputerUseSettings = supportsLocalMacWorkspace || supportsLocalWindowsWorkspace;
const path = supportsLocalMacWorkspace ? (localWorkspacePath ?? workspacePath) : null;
```

The plugin-initialization effect switches to `supportsComputerUseSettings`, and the component return gate uses the same variable. Give the master switch the
existing copy as its accessible name:

```tsx
<Switch
  aria-label={intl.formatMessage({ id: "settings.computerUse.toggleLabel" })}
  checked={cuaEnabled}
  disabled={cuaToggling || !workspacePath}
  onCheckedChange={(checked) => void onTogglePlugin(checked)}
/>
```

macOS additional content renders only under these conditions:

```tsx
{
  cuaEnabled && supportsLocalMacWorkspace ? (
    <>{/* 保留现有 PiP、后台模式、Helper 和权限内容 */}</>
  ) : null;
}
```

After a successful plugin toggle, only refresh the permission and Helper display state when `supportsLocalMacWorkspace`; Windows only relies on the
shared plugin store to confirm the new state.

- [ ] **Step 4: run the new tests and confirm green**

Run:

```powershell
pnpm exec vitest run packages/ui/test/computerUseWindowsSettings.test.ts
```

Expected: PASS; Windows has only the master switch, the shared toggle calls are correct, and macOS additional settings still exist.

---

### Task 4: regression verification, review and commit

**Files:**

- Verify: `docs/superpowers/specs/2026-08-06-windows-computer-use-settings-design.md`
- Verify: all code and test files of Tasks 1-3

**Interfaces:**

- Consumes: all prior task results
- Produces: one Conventional Commit passing the repo gates

- [ ] **Step 1: run focused regression tests**

Run:

```powershell
pnpm exec vitest run packages/ui/test/settingsPageConfig.test.ts packages/ui/test/settingsPageIntegratedTerminalShell.test.ts packages/ui/test/computerUseWindowsSettings.test.ts packages/ui/test/computerUseNoAutoPermissionModal.test.ts
```

Expected: PASS, zero failures across the four test files.

- [ ] **Step 2: run affected tests**

Run:

```powershell
pnpm test:unit:affected
```

Expected: PASS; if pre-existing branch failures unrelated to this change appear, record the test names and evidence; failures related to this change must not be ignored.

- [ ] **Step 3: run the mandatory type and static checks**

Run:

```powershell
pnpm typecheck
pnpm lint
```

Expected: both commands finish with exit code 0.

- [ ] **Step 4: check the diff, platform boundaries and doc consistency**

Run:

```powershell
git diff --check
git diff --stat
git status --short
```

Confirm item by item: Windows has only the shared master switch; macOS additional settings kept; non-desktop shows no entry; remote workspace
still rejected; no protocol, runtime or remote-control state modified.

- [ ] **Step 5: request code review and fix Critical/Important issues**

The review scope runs from the baseline after the design spec commit to the current working tree, focusing on whether the platform config could leak the entry on Web,
whether Windows triggers macOS permission side effects, and whether plugin toggling still uses the official plugin id.

- [ ] **Step 6: commit the implementation**

```powershell
git add -- packages/ui/src/settings/settingsPageConfig.ts packages/ui/src/settingsPageHelpers.tsx packages/ui/src/SettingsPage.tsx packages/ui/src/settings/ComputerUseSection.tsx packages/ui/test/settingsPageConfig.test.ts packages/ui/test/settingsPageIntegratedTerminalShell.test.ts packages/ui/test/computerUseWindowsSettings.test.ts docs/superpowers/plans/2026-08-06-windows-computer-use-settings.md
git commit -m "feat(cua): add Windows computer control setting"
```

Expected: the Conventional Commit is created successfully, containing no `.pnpm-store/`, `.tmp/` or other unrelated files.
