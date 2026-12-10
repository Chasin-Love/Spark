# Browser Use MCP Integration Implementation Plan

> **Status: historical plan, not implemented.** The `automationSurface` / `browser_use` modules proposed in this document do not exist on the current branch,
> and cannot be used to judge the current browser automation capability. For the current product CUA permission boundary see
> [Spark CUA Permission Broker](../../cua-permission-broker/forge-cua-permission-broker.md)。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the model in forge-cli, once a controlled switch is on, operate the built-in browser of the z-code desktop through the built-in `browser_use` session-injected MCP, and let future visual automation instances such as the iOS Simulator and Android Emulator reuse the same session/instance management structure.

**Architecture:** Use a built-in session-injected MCP, not an ordinary official plugin. The Host/service layer creates an `AutomationSurfaceSession` per Spark task/session and injects a per-session loopback HTTP MCP on demand; desktop main only hosts the Electron WebContents/platform provider, and the UI is responsible for rendering the retained/visible view. `browser` is the first `AutomationSurfaceProvider`, and the future `ios-simulator` and `android-emulator` only add a provider and tool adapter, without redoing session management.

**Tech Stack:** TypeScript, Electron webview, React, Zustand, zod, Spark Protocol, host/main postMessage bridge, forge-cli HTTP MCP transport, Vitest, WebdriverIO/Electron e2e.

---

## Decided design

1. `browser_use` is a built-in session-injected MCP, but it must have a switch:
   - `AppSettings.automationSurface.browserUse.enabled` controls whether the built-in MCP is injected into newly created/resumed Spark sessions.
   - `AppSettings.automationSurface.browserUse.autoOpenOnToolCall` controls whether a tool call automatically shows the matching view in the side pane.
   - The initial rollout defaults to `enabled=false`, `autoOpenOnToolCall=true`; development/testing can force it on with `SPARK_BROWSER_USE_MCP=1` and force it off with `SPARK_BROWSER_USE_MCP=0`.
   - When off, the MCP HTTP server is not started, no automation instance is created, and the `browser_use` tool is not exposed.

2. Cross-session management must be generalized:
   - One Spark task/session corresponds to one `AutomationSurfaceSession`.
   - One `AutomationSurfaceSession` can hold multiple `AutomationSurfaceInstance`s; for now it holds only `kind="browser"`, and in future it can hold `kind="ios-simulator"` / `kind="android-emulator"`.
   - The isolation key must include `workspaceKey = workspaceIdentity?.trim() || workspacePath`, `taskId/sessionId`, `surface kind` and `instanceId`, and must not reuse the workspace-level side pane memory of the current human browser.

3. The direction of z-ai-pc can be migrated, but not copied as is:
   - Can be migrated: per-session HTTP MCP, a runtime Map managing sessions, partition/lastUrl persisted per session, the renderer automatically opening and attaching the webview, and the guest preload executing DOM operations.
   - To improve: drop the global `registerBrowserRuntime` style and switch to z-code DI; promote `BrowserRuntime` to a generic `AutomationSurfaceRuntime`; `active/visible` cannot go by a bare sessionID only, and must carry the workspace identity and clientMode; the Electron preload exception must be limited to the partition; the mobile `/remote` can only attach to the existing host/runtime and cannot start independently.

## Key boundaries

- `Main` only does platform scheduling: window focus, WebContents attach, webview preload allowance, screenshots and provider command dispatch. It does not own Spark task/session, stream, queue or snapshot business state.
- `Host/services` own the automation session registry, the feature policy, the MCP server lifecycle, the permission summary, workspace identity isolation and Spark Protocol MCP injection.
- `UI` does not call the Repo directly and does not touch Electron WebContents directly; the UI renders retained views, attaches webviews and subscribes to platform events through `IPlatformService`/the preload bridge.
- Desktop keeps the `desktop-continuous` main chain; the mobile `/remote` keeps `web-remote-replayable`, and uses the existing desktop host only through shared-host attachment, without starting an independent browser/simulator runtime.
- Logging follows the existing rules: the UI uses `packages/ui/src/logger.ts`; services use `createServiceLogger(scope)`; high-frequency command/event traces use `debug`, and lifecycle/switch decisions use `info`.
- `DESIGN.md` must be read before UI changes; all new UI copy must go through i18n, and be compatible with light/dark themes and desktop/phone Web layouts.
- After each implementation task is done, make a separate Conventional Commit; in the end `pnpm typecheck` and `pnpm lint` must be run.

## Current facts

- z-code already has a human Browser side pane: `packages/ui/src/EmbeddedBrowserPane.tsx` + `packages/ui/src/EmbeddedBrowserPaneParts.tsx`.
- The current Browser side pane memory is shared at the workspace level, and is not suitable for directly carrying a task/session-scoped automation instance.
- `packages/desktop/src/main/desktopWindowChrome.ts` currently removes all webview preloads and forces the sandbox; the automation webview must get a partition-scoped exception.
- The Spark app/server create/resume schema does not yet fully pass through the MCP servers injected by the UI/host.
- The browser runtime of z-ai-pc proves the direction is feasible: every method of the `BrowserRuntime` interface carries `sessionID`, the desktop runtime internally has a `Map<string, BrowserSession>`, and the MCP server is a per-session loopback HTTP.
- Browser Use cannot be handled as an ordinary MCP plugin: it needs to filter the backend by the current session/turn, and inject the session/turn metadata into every browser backend request; the UI webview is kept per conversation/tab.

## File responsibility map

### Shared Contracts

- Create: `packages/shared/src/automationSurface.ts`
  - Define `AutomationSurfaceKind`, `AutomationSurfaceSessionRef`, `AutomationSurfaceInstanceRef`, event, command/result and the feature policy schema.
- Create: `packages/shared/src/browserUse.ts`
  - Define the `browser_use` MCP server/tool constants, the browser tool input/result schema, and browser-specific DOM snapshot types.
- Modify: `packages/shared/src/protocol.ts`
  - `AppSettings` adds `automationSurface.browserUse.enabled` and `autoOpenOnToolCall`.
- Modify: `packages/shared/src/validationAppSettings.ts`
  - Add the settings schema/patch schema, with injection off by default.
- Modify: `packages/shared/src/forge-protocol/index.ts`
  - `forgeSessionCreateParamsSchema` / `forgeSessionResumeParamsSchema` add an optional `mcpServers`.
- Modify: `packages/shared/src/mcp.ts`
  - Expose the HTTP MCP server schema, for Spark Protocol runtime validation.
- Modify: `packages/shared/src/channels.ts`
  - Add renderer/main platform channels and host/main automation request/response message types.
- Modify: `packages/shared/src/platform.ts`
  - Add the automation surface platform API to `IPlatformService`.
- Modify: `packages/shared/src/index.ts`
  - Export the newly added shared types.

### Services / Host

- Create: `packages/services/src/automation-surface/automationSurface.ts`
  - Define the `IAutomationSurfaceService` descriptor.
- Create: `packages/services/src/automation-surface/automationSurfaceService.ts`
  - Manage the session/instance registry, the feature policy, the MCP server lifecycle and host/main bridge calls.
- Create: `packages/services/src/automation-surface/automationSurfaceFeaturePolicy.ts`
  - Merge env, settings and platform capability, and produce whether to inject and whether to auto-open.
- Create: `packages/services/src/automation-surface/automationSurfaceMcpServer.ts`
  - A per-session loopback HTTP MCP server, handling token, JSON-RPC, timeout and dispose.
- Create: `packages/services/src/automation-surface/browserUseTool.ts`
  - The `browser_use.browser` tool adapter: parse arguments, request permission, and call `AutomationSurfaceService.executeBrowserCommand()`.
- Create: `packages/services/src/automation-surface/automationSurfaceHostBridge.ts`
  - The host process sends platform requests to desktop main through `parentPort`, and waits for the response matching the requestId.
- Modify: `packages/services/src/node.ts`
  - Register `IAutomationSurfaceService` and inject `parentPort` into the host bridge; when remote/web is unsupported, return a disabled policy.
- Modify: `packages/services/src/accessor.ts`
  - Expose `automationSurfaceService`.
- Modify: `packages/services/src/index.ts`
  - Export the service factory and types.
- Modify: `packages/services/src/spark-agent/forgeTaskServiceAdapter.ts`
  - Before create/resume, prepare the built-in MCP servers by the feature policy, and inject them with the Spark Protocol params.
- Modify: `packages/services/src/session/forgeTaskService.ts`
  - Keep the `mcpServers?: ForgeAgentMcpServer[]` contract, and add a Chinese comment stating that the built-in MCP can only be injected by the host.

### forge-cli Runtime

- Modify: `apps/spark-cli/packages/bootstrap/src/forge-protocol/server-operations.ts`
  - Receive `mcpServers` and merge them into the runtimeConfig.
- Modify: `apps/spark-cli/packages/bootstrap/src/app/runtime-config.ts`
  - The MCP merge order is fixed as `plugin/config < explicit injected`, to make sure the built-in per-session server takes priority.
- Test: `apps/spark-cli/packages/bootstrap/tests/forge-protocol-session-mcp.test.ts`
  - Cover create/resume injecting the HTTP MCP.

### Desktop Main / Platform

- Create: `packages/desktop/src/main/automationSurface/runtime.ts`
  - A generic runtime, managing active, visible and provider dispatch by `surfaceSessionId` / `instanceId`.
- Create: `packages/desktop/src/main/automationSurface/browser/browserProvider.ts`
  - Browser provider: manages partition, WebContents attach, navigation, screenshots and DOM commands.
- Create: `packages/desktop/src/main/automationSurface/browser/browserSession.ts`
  - The state machine of a single browser instance, migrating the `BrowserSession` idea of z-ai-pc.
- Create: `packages/desktop/src/main/automationSurface/browser/browserStore.ts`
  - Persist partition/lastUrl per instance.
- Create: `packages/desktop/src/main/automationSurface/browser/guestChannel.ts`
  - main <-> webview guest preload request/reply。
- Create: `packages/desktop/src/main/automationSurface/security.ts`
  - Partition parsing, URL protocol allowlist and request ownership validation.
- Modify: `packages/desktop/src/main/desktopWindowChrome.ts`
  - Make a controlled preload exception for the automation partition.
- Modify: `packages/desktop/src/main/desktopHostProcess.ts`
  - Handle the host/main automation platform request and return the response.
- Modify: `packages/desktop/src/main/index.ts`
  - Create the automation surface runtime and inject it into the host process / IPC handlers.
- Modify: `packages/desktop/src/preload/index.ts`
  - Expose `window.forge.automationSurface.*` to the renderer.
- Modify: `packages/desktop/src/renderer/src/main.tsx`
  - `desktopPlatform` implements the automation surface API.

### Desktop Webview Preload

- Create: `packages/desktop/src/preload/automation-surface-browser-webview.ts`
  - Browser guest preload, executing snapshot/click/fill/type/press/wait/get.
- Create: `packages/desktop/src/preload/automationSurfaceBrowserDom.ts`
  - DOM helper, for easy unit testing.
- Modify: desktop preload build config
  - Output a stable `automation-surface-browser-webview.js`.

### UI

- Modify: `packages/ui/src/lib/workspaceSidePane.ts`
  - Add `AutomationSurfaceSidePaneTab`, and do not mix the automation tab into the human `BrowserSidePaneTab`.
- Modify: `packages/ui/src/lib/taskSidePaneMemory.ts`
  - The automation surface tab is restored or filtered by the task/session ref, to avoid workspace-level memory mixing sessions.
- Create: `packages/ui/src/automation-surface/AutomationSurfaceHost.tsx`
  - Retained host: a controlled webview can be mounted even when the side pane is not shown; when autoOpen=false it stays hidden.
- Create: `packages/ui/src/automation-surface/BrowserAutomationPane.tsx`
  - Browser provider UI, reusing the existing Browser toolbar/content logic or extracting a hook from `EmbeddedBrowserPane`.
- Modify: `packages/ui/src/EmbeddedBrowserPane.tsx`
  - Extract the navigation state logic shared by the human browser and the controlled browser, to avoid stuffing automation props in directly.
- Modify: `packages/ui/src/EmbeddedBrowserPaneParts.tsx`
  - Support a controlled partition parameter; keep the default partition of the human browser.
- Modify: `packages/ui/src/hooks/useAppPanels.ts`
  - Listen to the automation surface open/focus event, and decide by policy whether to retain only or expand the side pane.
- Modify: `packages/ui/src/app-shell/AnimatedSidePanePanel.tsx`
  - Render the `automation-surface` tab.
- Modify: `packages/web/src/main.tsx`
  - The Web/mobile fallback returns unsupported, and does not start a local runtime.

### Docs

- Create: `docs/browser-use-mcp.md`
  - Record the architecture, switch, permissions, session/instance isolation, desktop/phone remote control boundary and verification method.
- Modify: `docs/web-remote-control/task-realtime-sync.md`
  - Add that browser_use does not change the continuous/replayable semantics.

---

## Task 0: Pre-read and baseline confirmation

**Files:**
- Read: `DESIGN.md`
- Read: `docs/web-remote-control/web-remote-control-architecture.md`
- Read: `docs/web-remote-control/task-realtime-sync.md`
- Read: `docs/web-remote-control-task-command-queue.md`
- Read: `packages/shared/src/platform.ts`
- Read: `packages/desktop/src/main/desktopWindowChrome.ts`

- [ ] **Step 1: Read the UI / remote control / platform boundary docs**

Run:

```bash
sed -n '1,260p' DESIGN.md
sed -n '1,260p' docs/web-remote-control/web-remote-control-architecture.md
sed -n '1,260p' docs/web-remote-control/task-realtime-sync.md
sed -n '1,260p' docs/web-remote-control-task-command-queue.md
sed -n '180,260p' packages/shared/src/platform.ts
sed -n '180,230p' packages/desktop/src/main/desktopWindowChrome.ts
```

Expected: confirm the UI design rules, the desktop continuous / mobile replayable boundary, that `IPlatformService` holds only platform operations, and that the current webview preload is removed uniformly.

- [ ] **Step 2: Confirm the workspace state**

Run:

```bash
git status --short
```

Expected: see only changes related to the current task; at implementation time the user's uncommitted changes must not be overwritten.

---

## Task 1: Add the switch and the shared automation surface contract

**Files:**
- Create: `packages/shared/src/automationSurface.ts`
- Create: `packages/shared/src/browserUse.ts`
- Modify: `packages/shared/src/protocol.ts`
- Modify: `packages/shared/src/validationAppSettings.ts`
- Modify: `packages/shared/src/index.ts`
- Test: `packages/shared/test/automationSurfaceSettings.test.ts`
- Test: `packages/shared/test/automationSurfaceRefs.test.ts`

- [ ] **Step 1: Write the settings failing test**

Create `packages/shared/test/automationSurfaceSettings.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { appSettingsPatchSchema, appSettingsSchema } from "../src/validation.js";

describe("automation surface settings", () => {
  it("defaults browser_use injection off and auto-open on", () => {
    const settings = appSettingsSchema.parse({});
    expect(settings.automationSurface?.browserUse?.enabled).toBe(false);
    expect(settings.automationSurface?.browserUse?.autoOpenOnToolCall).toBe(true);
  });

  it("accepts explicit browser_use settings patches", () => {
    const patch = appSettingsPatchSchema.parse({
      automationSurface: {
        browserUse: {
          enabled: true,
          autoOpenOnToolCall: false,
        },
      },
    });
    expect(patch.automationSurface?.browserUse?.enabled).toBe(true);
    expect(patch.automationSurface?.browserUse?.autoOpenOnToolCall).toBe(false);
  });
});
```

Run:

```bash
pnpm vitest run packages/shared/test/automationSurfaceSettings.test.ts --runInBand
```

Expected: FAIL because settings schema does not contain `automationSurface`.

- [ ] **Step 2: Add `AppSettings.automationSurface`**

In `packages/shared/src/protocol.ts`, add:

```ts
export interface AutomationSurfaceSettings {
  browserUse?: {
    /** 是否给 Spark session 注入内置 browser_use MCP。 */
    enabled?: boolean;
    /** tool call 触发时是否自动展开对应可视化实例。 */
    autoOpenOnToolCall?: boolean;
  };
}

export interface AppSettings {
  // existing fields...
  /** 内置可视化自动化实例开关；关闭时不启动 per-session MCP/runtime。 */
  automationSurface?: AutomationSurfaceSettings;
}
```

In `packages/shared/src/validationAppSettings.ts`, add schema:

```ts
const automationSurfaceSettingsSchema = z
  .object({
    browserUse: z
      .object({
        enabled: z.boolean().default(false),
        autoOpenOnToolCall: z.boolean().default(true),
      })
      .default({}),
  })
  .default({});
```

Add `automationSurface: automationSurfaceSettingsSchema` to `appSettingsObjectSchema`, and optional version to `appSettingsPatchSchema`.

- [ ] **Step 3: Add generic automation surface shared types**

Create `packages/shared/src/automationSurface.ts`:

```ts
import { z } from "zod";

export const automationSurfaceKindSchema = z.enum([
  "browser",
  "ios-simulator",
  "android-emulator",
]);
export type AutomationSurfaceKind = z.infer<typeof automationSurfaceKindSchema>;

export const automationSurfaceClientModeSchema = z.enum([
  "desktop-continuous",
  "web-remote-replayable",
]);
export type AutomationSurfaceClientMode = z.infer<typeof automationSurfaceClientModeSchema>;

export const automationSurfaceSessionRefSchema = z
  .object({
    surfaceSessionId: z.string().min(1),
    sparkSessionId: z.string().min(1),
    taskId: z.string().min(1),
    workspacePath: z.string().min(1),
    workspaceIdentity: z.string().optional(),
    clientMode: automationSurfaceClientModeSchema,
  })
  .strict();
export type AutomationSurfaceSessionRef = z.infer<typeof automationSurfaceSessionRefSchema>;

export const automationSurfaceInstanceRefSchema = z
  .object({
    instanceId: z.string().min(1),
    kind: automationSurfaceKindSchema,
    session: automationSurfaceSessionRefSchema,
  })
  .strict();
export type AutomationSurfaceInstanceRef = z.infer<typeof automationSurfaceInstanceRefSchema>;

export function getAutomationSurfaceWorkspaceKey(input: {
  workspacePath: string;
  workspaceIdentity?: string;
}): string {
  return input.workspaceIdentity?.trim() || input.workspacePath;
}

export function buildAutomationSurfaceSessionId(input: {
  workspacePath: string;
  workspaceIdentity?: string;
  taskId: string;
}): string {
  const workspaceKey = getAutomationSurfaceWorkspaceKey(input);
  return `${encodeURIComponent(workspaceKey)}:${encodeURIComponent(input.taskId)}`;
}

export function buildAutomationSurfaceInstanceId(input: {
  surfaceSessionId: string;
  kind: AutomationSurfaceKind;
  ordinal?: number;
}): string {
  return `${input.kind}:${input.surfaceSessionId}:${input.ordinal ?? 0}`;
}

export const automationSurfaceEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("open"), instance: automationSurfaceInstanceRefSchema }).strict(),
  z.object({ type: z.literal("focus"), instance: automationSurfaceInstanceRefSchema }).strict(),
  z
    .object({
      type: z.literal("state"),
      instance: automationSurfaceInstanceRefSchema,
      title: z.string().optional(),
      url: z.string().optional(),
      loading: z.boolean().optional(),
      lastError: z.string().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("warning"),
      instance: automationSurfaceInstanceRefSchema.optional(),
      message: z.string(),
    })
    .strict(),
]);
export type AutomationSurfaceEvent = z.infer<typeof automationSurfaceEventSchema>;
```

- [ ] **Step 4: Add browser_use shared constants**

Create `packages/shared/src/browserUse.ts`:

```ts
import { z } from "zod";

export const BROWSER_USE_MCP_SERVER_NAME = "browser_use";
export const BROWSER_USE_MCP_TOOL_NAME = "browser";
export const BROWSER_USE_MCP_TOKEN_HEADER = "X-Forge-Browser-MCP-Token";
export const BROWSER_USE_PARTITION_HINT_PREFIX = "forge-browser-use:";

export const browserUseActionSchema = z.enum([
  "open",
  "goto",
  "snapshot",
  "click",
  "fill",
  "type",
  "press",
  "wait",
  "get",
  "screenshot",
  "visibility",
]);

export const browserUseToolInputSchema = z
  .object({
    action: browserUseActionSchema,
    url: z.string().optional(),
    ref: z.string().optional(),
    selector: z.string().optional(),
    value: z.string().optional(),
    text: z.string().optional(),
    key: z.string().optional(),
    timeoutMs: z.number().int().positive().optional(),
    visible: z.boolean().optional(),
  })
  .strict();
export type BrowserUseToolInput = z.infer<typeof browserUseToolInputSchema>;
```

- [ ] **Step 5: Add ref tests and export**

Create `packages/shared/test/automationSurfaceRefs.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import {
  buildAutomationSurfaceInstanceId,
  buildAutomationSurfaceSessionId,
  getAutomationSurfaceWorkspaceKey,
} from "../src/automationSurface.js";

describe("automation surface refs", () => {
  it("uses workspaceIdentity for isolation when present", () => {
    expect(getAutomationSurfaceWorkspaceKey({
      workspacePath: "/repo",
      workspaceIdentity: "ssh://host/repo",
    })).toBe("ssh://host/repo");
  });

  it("builds session and instance ids with task isolation", () => {
    const surfaceSessionId = buildAutomationSurfaceSessionId({
      workspacePath: "/repo",
      workspaceIdentity: "ssh://host/repo",
      taskId: "task-1",
    });
    expect(surfaceSessionId).toContain("task-1");
    expect(buildAutomationSurfaceInstanceId({ surfaceSessionId, kind: "browser" })).toContain("browser");
  });
});
```

Export from `packages/shared/src/index.ts`.

Run:

```bash
pnpm vitest run packages/shared/test/automationSurfaceSettings.test.ts packages/shared/test/automationSurfaceRefs.test.ts --runInBand
```

Expected: PASS.

- [ ] **Step 6: Commit Task 1**

```bash
git add packages/shared/src/automationSurface.ts packages/shared/src/browserUse.ts packages/shared/src/protocol.ts packages/shared/src/validationAppSettings.ts packages/shared/src/index.ts packages/shared/test/automationSurfaceSettings.test.ts packages/shared/test/automationSurfaceRefs.test.ts
git commit -m "feat: add automation surface settings and contracts"
```

---

## Task 2: Connect the injected MCP server chain of Spark Protocol

**Files:**
- Modify: `packages/shared/src/mcp.ts`
- Modify: `packages/shared/src/forge-protocol/index.ts`
- Modify: `apps/spark-cli/packages/bootstrap/src/forge-protocol/server-operations.ts`
- Modify: `apps/spark-cli/packages/bootstrap/src/app/runtime-config.ts`
- Test: `apps/spark-cli/packages/bootstrap/tests/forge-protocol-session-mcp.test.ts`

- [ ] **Step 1: Add failing bootstrap test**

Create `apps/spark-cli/packages/bootstrap/tests/forge-protocol-session-mcp.test.ts` with a create/resume operation fixture that includes:

```ts
const mcpServers = [
  {
    name: "browser_use",
    type: "http" as const,
    url: "http://127.0.0.1:43210/mcp",
    headers: [{ name: "X-Forge-Browser-MCP-Token", value: "secret" }],
  },
];
```

Assert runtime config contains:

```ts
expect(runtimeConfig.mcp?.servers.browser_use).toMatchObject({
  type: "http",
  url: "http://127.0.0.1:43210/mcp",
  headers: { "X-Forge-Browser-MCP-Token": "secret" },
});
```

Run:

```bash
pnpm vitest run apps/spark-cli/packages/bootstrap/tests/forge-protocol-session-mcp.test.ts --runInBand
```

Expected: FAIL because create/resume params do not accept `mcpServers`.

- [ ] **Step 2: Add shared MCP server schema**

In `packages/shared/src/mcp.ts`, add/export a zod schema for stdio/http/sse MCP servers. For HTTP:

```ts
export const sparkAgentMcpHeaderSchema = z.object({
  name: z.string().min(1),
  value: z.string(),
});

export const sparkAgentHttpMcpServerSchema = z.object({
  name: z.string().min(1),
  type: z.literal("http"),
  url: z.string().url(),
  headers: z.array(sparkAgentMcpHeaderSchema).optional(),
  timeoutMs: z.number().int().positive().optional(),
  enabled: z.boolean().optional(),
});
```

Include existing stdio/sse shapes if they already exist; do not duplicate type names.

- [ ] **Step 3: Extend Spark Protocol schemas**

In `packages/shared/src/forge-protocol/index.ts`, add:

```ts
mcpServers: z.array(sparkAgentMcpServerSchema).optional(),
```

to both `forgeSessionCreateParamsSchema` and `forgeSessionResumeParamsSchema`.

- [ ] **Step 4: Merge injected MCP into runtime config**

In `apps/spark-cli/packages/bootstrap/src/forge-protocol/server-operations.ts`, convert array headers to runtime config object:

```ts
function headerArrayToRecord(headers: { name: string; value: string }[] | undefined) {
  return headers ? Object.fromEntries(headers.map((entry) => [entry.name, entry.value])) : undefined;
}
```

Then merge into runtime config.

In `apps/spark-cli/packages/bootstrap/src/app/runtime-config.ts`, enforce:

```ts
// 内置 session-injected MCP 必须最后合并，避免被用户全局 MCP 配置覆盖 token/url。
const mergedMcpServers = {
  ...pluginMcpServers,
  ...configuredMcpServers,
  ...explicitInjectedMcpServers,
};
```

- [ ] **Step 5: Run and commit**

Run:

```bash
pnpm vitest run apps/spark-cli/packages/bootstrap/tests/forge-protocol-session-mcp.test.ts --runInBand
```

Expected: PASS.

Commit:

```bash
git add packages/shared/src/mcp.ts packages/shared/src/forge-protocol/index.ts apps/spark-cli/packages/bootstrap/src/forge-protocol/server-operations.ts apps/spark-cli/packages/bootstrap/src/app/runtime-config.ts apps/spark-cli/packages/bootstrap/tests/forge-protocol-session-mcp.test.ts
git commit -m "feat: support injected mcp servers in spark protocol"
```

---

## Task 3: Implement the generic AutomationSurfaceService on the services side

**Files:**
- Create: `packages/services/src/automation-surface/automationSurface.ts`
- Create: `packages/services/src/automation-surface/automationSurfaceFeaturePolicy.ts`
- Create: `packages/services/src/automation-surface/automationSurfaceHostBridge.ts`
- Create: `packages/services/src/automation-surface/automationSurfaceMcpServer.ts`
- Create: `packages/services/src/automation-surface/browserUseTool.ts`
- Create: `packages/services/src/automation-surface/automationSurfaceService.ts`
- Modify: `packages/services/src/node.ts`
- Modify: `packages/services/src/accessor.ts`
- Modify: `packages/services/src/index.ts`
- Test: `packages/services/test/automationSurfaceFeaturePolicy.test.ts`
- Test: `packages/services/test/automationSurfaceMcpServer.test.ts`

- [ ] **Step 1: Feature policy tests**

Create `packages/services/test/automationSurfaceFeaturePolicy.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { resolveAutomationSurfaceFeaturePolicy } from "../src/automation-surface/automationSurfaceFeaturePolicy.js";

describe("automation surface feature policy", () => {
  it("keeps browser_use disabled by default", () => {
    expect(resolveAutomationSurfaceFeaturePolicy({ settings: {}, env: {} }).browserUse.enabled).toBe(false);
  });

  it("lets env force-enable browser_use for dev and tests", () => {
    expect(resolveAutomationSurfaceFeaturePolicy({
      settings: {},
      env: { SPARK_BROWSER_USE_MCP: "1" },
    }).browserUse.enabled).toBe(true);
  });

  it("lets env force-disable browser_use", () => {
    expect(resolveAutomationSurfaceFeaturePolicy({
      settings: { automationSurface: { browserUse: { enabled: true } } },
      env: { SPARK_BROWSER_USE_MCP: "0" },
    }).browserUse.enabled).toBe(false);
  });
});
```

- [ ] **Step 2: Implement feature policy**

Create `packages/services/src/automation-surface/automationSurfaceFeaturePolicy.ts`:

```ts
import type { AppSettings } from "@spark/shared";

export interface AutomationSurfaceFeaturePolicy {
  browserUse: {
    enabled: boolean;
    autoOpenOnToolCall: boolean;
    reason?: "setting-disabled" | "env-disabled" | "unsupported-platform";
  };
}

export function resolveAutomationSurfaceFeaturePolicy(input: {
  settings: Partial<AppSettings>;
  env: Record<string, string | undefined>;
  platformSupported?: boolean;
}): AutomationSurfaceFeaturePolicy {
  const forced = input.env.SPARK_BROWSER_USE_MCP;
  const browserUse = input.settings.automationSurface?.browserUse;
  const platformSupported = input.platformSupported ?? true;

  if (!platformSupported) {
    return { browserUse: { enabled: false, autoOpenOnToolCall: false, reason: "unsupported-platform" } };
  }
  if (forced === "0") {
    return { browserUse: { enabled: false, autoOpenOnToolCall: false, reason: "env-disabled" } };
  }
  if (forced === "1") {
    return { browserUse: { enabled: true, autoOpenOnToolCall: browserUse?.autoOpenOnToolCall ?? true } };
  }
  return {
    browserUse: {
      enabled: browserUse?.enabled ?? false,
      autoOpenOnToolCall: browserUse?.autoOpenOnToolCall ?? true,
      reason: browserUse?.enabled ? undefined : "setting-disabled",
    },
  };
}
```

- [ ] **Step 3: Define service descriptor and registry API**

Create `packages/services/src/automation-surface/automationSurface.ts`:

```ts
import { createServiceDescriptor } from "../collection.js";
import type { AutomationSurfaceInstanceRef, AutomationSurfaceSessionRef } from "@spark/shared";

export interface PrepareAutomationSurfaceSessionResult {
  mcpServers: Array<{
    name: string;
    type: "http";
    url: string;
    headers: { name: string; value: string }[];
  }>;
  instances: AutomationSurfaceInstanceRef[];
}

export interface IAutomationSurfaceService {
  prepareSession(input: {
    session: AutomationSurfaceSessionRef;
    requestedKinds: Array<"browser">;
  }): Promise<PrepareAutomationSurfaceSessionResult>;
  disposeSession(session: AutomationSurfaceSessionRef): Promise<void>;
}

export const IAutomationSurfaceService =
  createServiceDescriptor<IAutomationSurfaceService>("automationSurfaceService");
```

- [ ] **Step 4: Implement host/main bridge**

Create `packages/services/src/automation-surface/automationSurfaceHostBridge.ts` with a requestId map over `parentPort`.

Required request shape:

```ts
{
  type: HostResponseTypes.AutomationSurfacePlatformRequest,
  requestId,
  command: "ensure" | "execute" | "dispose",
  instance,
  payload,
}
```

Required response shape:

```ts
{
  type: HostMessageTypes.AutomationSurfacePlatformResponse,
  requestId,
  ok,
  result,
  error,
}
```

Add timeout default `30_000ms` and `debug` logs only.

- [ ] **Step 5: Implement per-session MCP server**

Create `automationSurfaceMcpServer.ts` modeled after z-ai-pc's per-session server:

- bind to `127.0.0.1` port `0`
- require `X-Forge-Browser-MCP-Token`
- support `initialize`, `tools/list`, `tools/call`, `ping`
- expose one tool: `{ name: "browser", title: "Browser Use" }`
- timeout `30_000ms`
- return screenshots as MCP image blocks

Add test `packages/services/test/automationSurfaceMcpServer.test.ts` for token rejection, `tools/list`, invalid tool, and screenshot image block.

- [ ] **Step 6: Implement service factory and register**

Create `automationSurfaceService.ts`:

- read settings via `ISettingService`
- resolve policy
- if disabled, return empty `mcpServers`
- create one browser instance ref for the session
- start per-session MCP server and retain dispose handle in a `Map<surfaceSessionId, Handle>`
- call host bridge `ensure` so desktop can prepare retained view

Modify `packages/services/src/node.ts`, `accessor.ts`, and `index.ts` to register/export service.

- [ ] **Step 7: Run and commit**

Run:

```bash
pnpm vitest run packages/services/test/automationSurfaceFeaturePolicy.test.ts packages/services/test/automationSurfaceMcpServer.test.ts --runInBand
pnpm typecheck
```

Expected: PASS.

Commit:

```bash
git add packages/services/src/automation-surface packages/services/src/node.ts packages/services/src/accessor.ts packages/services/src/index.ts packages/services/test/automationSurfaceFeaturePolicy.test.ts packages/services/test/automationSurfaceMcpServer.test.ts
git commit -m "feat: add automation surface service"
```

---

## Task 4: Implement the host/main generic platform bridge and the desktop runtime

**Files:**
- Modify: `packages/shared/src/channels.ts`
- Create: `packages/desktop/src/main/automationSurface/runtime.ts`
- Create: `packages/desktop/src/main/automationSurface/security.ts`
- Modify: `packages/desktop/src/main/desktopHostProcess.ts`
- Modify: `packages/desktop/src/main/index.ts`
- Test: `packages/desktop/test/automationSurfaceRuntime.test.ts`

- [ ] **Step 1: Add host/main message types**

In `packages/shared/src/channels.ts`, add:

```ts
AutomationSurfacePlatformRequest: "automation-surface-platform-request",
AutomationSurfacePlatformEvent: "automation-surface-platform-event",
```

to `HostResponseTypes`, and:

```ts
AutomationSurfacePlatformResponse: "automation-surface-platform-response",
```

to `HostMessageTypes`.

Add comments in Chinese explaining these are host/main platform dispatch messages and do not carry Spark stream state.

- [ ] **Step 2: Add desktop runtime tests**

Create `packages/desktop/test/automationSurfaceRuntime.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import {
  isAllowedAutomationSurfaceUrl,
  parseAutomationSurfacePartitionHint,
} from "../src/main/automationSurface/security.js";

describe("automation surface desktop security", () => {
  it("only parses dedicated partition hints", () => {
    expect(parseAutomationSurfacePartitionHint("forge-browser-use:abc")).toEqual({
      kind: "browser",
      instanceId: "abc",
    });
    expect(parseAutomationSurfacePartitionHint("persist:forge-embedded-browser")).toBeNull();
  });

  it("blocks local file and script navigation for browser provider", () => {
    expect(isAllowedAutomationSurfaceUrl("about:blank")).toBe(true);
    expect(isAllowedAutomationSurfaceUrl("https://example.com")).toBe(true);
    expect(isAllowedAutomationSurfaceUrl("file:///Users/me/.ssh/id_rsa")).toBe(false);
    expect(isAllowedAutomationSurfaceUrl("javascript:alert(1)")).toBe(false);
  });
});
```

- [ ] **Step 3: Implement security helpers**

Create `packages/desktop/src/main/automationSurface/security.ts`:

```ts
import { BROWSER_USE_PARTITION_HINT_PREFIX } from "@spark/shared";

export function parseAutomationSurfacePartitionHint(raw: string | undefined) {
  if (!raw?.startsWith(BROWSER_USE_PARTITION_HINT_PREFIX)) {
    return null;
  }
  const instanceId = decodeURIComponent(raw.slice(BROWSER_USE_PARTITION_HINT_PREFIX.length));
  return instanceId ? { kind: "browser" as const, instanceId } : null;
}

export function isAllowedAutomationSurfaceUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    return url.protocol === "about:" || url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}
```

- [ ] **Step 4: Implement generic runtime skeleton**

Create `packages/desktop/src/main/automationSurface/runtime.ts`:

- keep `instances = new Map<string, AutomationSurfaceInstanceRef>()`
- keep `activeInstanceId` and `visibleInstanceId`
- expose `ensure(instance)`, `execute(instance, command, payload)`, `setVisible(instanceId | null)`, `dispose(instance)`
- dispatch `kind="browser"` to browser provider once Task 5 lands
- emit events to renderer via platform channel and to host via `AutomationSurfacePlatformEvent`

Do not import services or Spark session modules.

- [ ] **Step 5: Route host requests in main**

In `packages/desktop/src/main/desktopHostProcess.ts`, handle `HostResponseTypes.AutomationSurfacePlatformRequest`:

```ts
const response = await automationSurfaceRuntime.handleHostRequest(result.data);
hostProcess.postMessage({
  type: HostMessageTypes.AutomationSurfacePlatformResponse,
  requestId: result.data.requestId,
  ok: true,
  result: response,
});
```

On error, return `{ ok: false, error }`. Keep logs at `debug` for per-command traffic.

- [ ] **Step 6: Run and commit**

Run:

```bash
pnpm vitest run packages/desktop/test/automationSurfaceRuntime.test.ts --runInBand
pnpm typecheck
```

Expected: PASS.

Commit:

```bash
git add packages/shared/src/channels.ts packages/desktop/src/main/automationSurface packages/desktop/src/main/desktopHostProcess.ts packages/desktop/src/main/index.ts packages/desktop/test/automationSurfaceRuntime.test.ts
git commit -m "feat: add desktop automation surface runtime"
```

---

## Task 5: Implement the Browser provider, the webview preload and the retained UI

**Files:**
- Create: `packages/desktop/src/main/automationSurface/browser/browserProvider.ts`
- Create: `packages/desktop/src/main/automationSurface/browser/browserSession.ts`
- Create: `packages/desktop/src/main/automationSurface/browser/browserStore.ts`
- Create: `packages/desktop/src/main/automationSurface/browser/guestChannel.ts`
- Create: `packages/desktop/src/preload/automation-surface-browser-webview.ts`
- Create: `packages/desktop/src/preload/automationSurfaceBrowserDom.ts`
- Modify: `packages/desktop/src/main/desktopWindowChrome.ts`
- Modify: desktop preload build config
- Test: `packages/desktop/test/browserAutomationProvider.test.ts`
- Test: `packages/desktop/test/browserAutomationPreload.test.ts`

- [ ] **Step 1: Port z-ai-pc BrowserSession with z-code constraints**

Implement browser provider with these differences from z-ai-pc:

- no global runtime registration
- key by `AutomationSurfaceInstanceRef.instanceId`, not bare `sessionID`
- persist partition/lastUrl under `automationSurface.browser.instances.${instanceId}`
- URL allowlist remains `about/http/https`
- popup and permission requests denied by default
- webview preload exception only when partition hint matches `BROWSER_USE_PARTITION_HINT_PREFIX`

- [ ] **Step 2: Add guest preload DOM dispatcher**

Create DOM helpers in `automationSurfaceBrowserDom.ts`:

```ts
export function listInteractiveElements(root: ParentNode = document): Element[] {
  return Array.from(
    root.querySelectorAll(
      'a[href],button,input,textarea,select,[role="button"],[role="link"],[tabindex],[contenteditable="true"]',
    ),
  ).filter((element) => {
    const rect = element.getBoundingClientRect();
    const style = window.getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
  });
}
```

The preload listens for `forge:automation-surface:browser-call`, executes `snapshot/click/fill/type/press/wait/get`, and replies with `forge:automation-surface:browser-reply`.

- [ ] **Step 3: Add controlled preload exception**

In `desktopWindowChrome.ts`, before the existing preload deletion:

```ts
const automationPartition = parseAutomationSurfacePartitionHint(params.partition);
if (automationPartition?.kind === "browser") {
  // 修复原因：browser_use MCP 需要受控 guest preload 执行 DOM snapshot/click/fill。
  // 只对 automation partition 开放，普通内置浏览器仍删除 preload，避免扩大页面权限面。
  webPreferences.preload = automationSurfaceBrowserPreloadPath;
  webPreferences.contextIsolation = true;
  webPreferences.nodeIntegration = false;
  webPreferences.webSecurity = true;
  webPreferences.sandbox = false;
  params.partition = browserProvider.resolvePersistPartition(automationPartition.instanceId);
  return;
}
```

If sandbox-compatible ESM preload works in current Electron version, prefer `sandbox=true`; otherwise keep `sandbox=false` only here and retain the Chinese reason comment.

- [ ] **Step 4: Add unit tests**

Run:

```bash
pnpm vitest run packages/desktop/test/browserAutomationProvider.test.ts packages/desktop/test/browserAutomationPreload.test.ts --runInBand
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit Task 5**

```bash
git add packages/desktop/src/main/automationSurface/browser packages/desktop/src/preload/automation-surface-browser-webview.ts packages/desktop/src/preload/automationSurfaceBrowserDom.ts packages/desktop/src/main/desktopWindowChrome.ts packages/desktop/test/browserAutomationProvider.test.ts packages/desktop/test/browserAutomationPreload.test.ts
git commit -m "feat: add browser automation surface provider"
```

---

## Task 6: Connect the UI to the retained AutomationSurfaceHost and a separate side pane tab

**Files:**
- Modify: `packages/ui/src/lib/workspaceSidePane.ts`
- Modify: `packages/ui/src/lib/taskSidePaneMemory.ts`
- Create: `packages/ui/src/automation-surface/AutomationSurfaceHost.tsx`
- Create: `packages/ui/src/automation-surface/BrowserAutomationPane.tsx`
- Modify: `packages/ui/src/hooks/useAppPanels.ts`
- Modify: `packages/ui/src/app-shell/AnimatedSidePanePanel.tsx`
- Modify: `packages/desktop/src/preload/index.ts`
- Modify: `packages/desktop/src/renderer/src/main.tsx`
- Modify: `packages/web/src/main.tsx`
- Test: `packages/ui/test/automationSurfaceSidePane.test.tsx`
- Test: `packages/ui/test/automationSurfaceWebFallback.test.tsx`

- [ ] **Step 1: Read DESIGN.md**

Run:

```bash
sed -n '1,260p' DESIGN.md
```

Expected: Confirm spacing, radius, theme, responsive and i18n rules before UI edits.

- [ ] **Step 2: Add side pane tab type**

In `workspaceSidePane.ts`, add:

```ts
export interface AutomationSurfaceSidePaneTab {
  id: string;
  type: "automation-surface";
  kind: AutomationSurfaceKind;
  instanceId: string;
  surfaceSessionId: string;
  controlledByTaskId: string;
  openedAt?: number;
  title?: string | null;
}
```

Add helper `openAutomationSurfaceSidePane(current, tab)` that reuses the same `instanceId`.

In `taskSidePaneMemory.ts`, filter restored automation tabs whose `controlledByTaskId` does not match the active task. Human browser/git/code-viewer remain workspace-level memory.

- [ ] **Step 3: Add retained host**

Create `AutomationSurfaceHost.tsx`:

- subscribes to `platform.onAutomationSurfaceEvent`
- keeps a retained map of instances
- mounts hidden browser webview for `kind="browser"` even when side pane is collapsed
- if `autoOpenOnToolCall=true`, opens/focuses side pane tab on `open/focus` event
- if `autoOpenOnToolCall=false`, keeps instance hidden but attached

Do not use visible instructional text; use existing tooltips/icons when controls are visible.

- [ ] **Step 4: Add BrowserAutomationPane**

Create `BrowserAutomationPane.tsx` by extracting reusable parts from `EmbeddedBrowserPane`:

- controlled partition is `${BROWSER_USE_PARTITION_HINT_PREFIX}${encodeURIComponent(instanceId)}`
- on `dom-ready`, call `platform.attachAutomationSurfaceView({ instance, webContentsId })`
- on unmount, call `platform.detachAutomationSurfaceView(instance)`
- toolbar compactness follows existing browser toolbar
- all logs use `logger.debug/info/warn`

- [ ] **Step 5: Wire platform preload/web fallback**

Expose `window.forge.automationSurface` in desktop preload and map through `desktopPlatform`.

In `packages/web/src/main.tsx`, return unsupported:

```ts
automationSurface: {
  ensureView: async () => ({ available: false, reason: "unsupported-platform" }),
  onEvent: () => () => undefined,
}
```

Add Chinese comment:

```ts
// 手机 /remote 只 attach 桌面已有 host/runtime，不在 Web 端启动独立 automation surface。
```

- [ ] **Step 6: Run UI tests and commit**

Run:

```bash
pnpm vitest run packages/ui/test/automationSurfaceSidePane.test.tsx packages/ui/test/automationSurfaceWebFallback.test.tsx --runInBand
pnpm typecheck
```

Expected: PASS.

Commit:

```bash
git add packages/ui/src/lib/workspaceSidePane.ts packages/ui/src/lib/taskSidePaneMemory.ts packages/ui/src/automation-surface packages/ui/src/hooks/useAppPanels.ts packages/ui/src/app-shell/AnimatedSidePanePanel.tsx packages/desktop/src/preload/index.ts packages/desktop/src/renderer/src/main.tsx packages/web/src/main.tsx packages/ui/test/automationSurfaceSidePane.test.tsx packages/ui/test/automationSurfaceWebFallback.test.tsx
git commit -m "feat: render retained automation surface views"
```

---

## Task 7: Inject the browser_use MCP before Spark session create/resume

**Files:**
- Modify: `packages/services/src/spark-agent/forgeTaskServiceAdapter.ts`
- Modify: `packages/services/src/session/forgeTaskService.ts`
- Modify: `packages/ui/src/lib/forgeSessionPromptControl.ts`
- Test: `packages/services/test/forgeTaskBrowserUseInjection.test.ts`
- Test: `packages/ui/test/forgeSessionPromptControl.test.ts`

- [ ] **Step 1: Add failing service test**

Create `packages/services/test/forgeTaskBrowserUseInjection.test.ts` by copying these existing helper functions from `packages/services/test/forgeLegacyTaskCompatTaskIndex.test.ts`: `useTempDataBaseDir()`, `makeSnapshot()`, and `createAgentMock()`. The test constructs `createForgeTaskServiceAdapter()` with a fake `automationSurfaceService`, calls `service.createTask()`, and asserts the injected MCP server reaches `forgeAgentService.createSession()`.

```ts
import { afterEach, describe, expect, it, vi } from "vitest";
import { setDataBaseDir } from "../src/paths.js";
import { createForgeTaskServiceAdapter } from "../src/spark-agent/forgeTaskServiceAdapter.js";
import { createForgeTaskIndexSyncer } from "../src/spark-agent/forgeTaskIndexSyncer.js";
import { TaskIndexRepo } from "../src/session/taskIndexRepo.js";

afterEach(() => {
  setDataBaseDir(null);
});

describe("browser_use MCP injection", () => {
  it("injects browser_use only when automation surface policy enables it", async () => {
    useTempDataBaseDir();
    const createSession = vi.fn(async () => makeSnapshot({
      sessionId: "task-browser",
      workspacePath: "/repo",
      workspaceIdentity: "ssh://host/repo",
    }));
    const taskIndexRepo = new TaskIndexRepo();
    const { agent: sparkAgentService } = createAgentMock();
    vi.mocked(sparkAgentService.createSession).mockImplementation(createSession);
    const taskIndexSyncer = createForgeTaskIndexSyncer({
      agentService: sparkAgentService,
      taskIndexRepo,
    });
    const automationSurfaceService = {
      prepareSession: vi.fn(async () => ({
        mcpServers: [{
          name: "browser_use",
          type: "http" as const,
          url: "http://127.0.0.1:4567/mcp",
          headers: [{ name: "X-Forge-Browser-MCP-Token", value: "secret" }],
        }],
        instances: [],
      })),
    };

    const service = createForgeTaskServiceAdapter({
      sparkAgentService,
      taskIndexRepo,
      taskIndexSyncer,
      automationSurfaceService,
    });

    await service.createTask({
      workspacePath: "/repo",
      workspaceIdentity: "ssh://host/repo",
      provider: "glm",
    });

    expect(automationSurfaceService.prepareSession).toHaveBeenCalledWith(
      expect.objectContaining({
        requestedKinds: ["browser"],
      }),
    );
    expect(createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        workspacePath: "/repo",
        workspaceIdentity: "ssh://host/repo",
        mcpServers: [
          expect.objectContaining({
            name: "browser_use",
            type: "http",
          }),
        ],
      }),
    );
  });
});
```

- [ ] **Step 2: Inject in create/resume path**

In `forgeTaskServiceAdapter.ts`, before protocol create/resume:

```ts
const surfaceSessionId = buildAutomationSurfaceSessionId({
  workspacePath: params.workspacePath,
  workspaceIdentity: params.workspaceIdentity,
  taskId: params.taskId,
});
const automation = await automationSurfaceService.prepareSession({
  session: {
    surfaceSessionId,
    sparkSessionId: params.taskId,
    taskId: params.taskId,
    workspacePath: params.workspacePath,
    workspaceIdentity: params.workspaceIdentity,
    clientMode: params.clientMode ?? "desktop-continuous",
  },
  requestedKinds: ["browser"],
});
const mcpServers = [...(params.mcpServers ?? []), ...automation.mcpServers];
```

Do not inject for `clientMode === "web-remote-replayable"` unless the call is executing inside the already-attached desktop host. Add a Chinese comment explaining the remote boundary.

- [ ] **Step 3: Pass mcpServers through UI continuous path**

If `packages/ui/src/lib/forgeSessionPromptControl.ts` still has a direct `createSession`/`resumeSession` path, include `mcpServers` in both calls.

- [ ] **Step 4: Run and commit**

Run:

```bash
pnpm vitest run packages/services/test/forgeTaskBrowserUseInjection.test.ts packages/ui/test/forgeSessionPromptControl.test.ts --runInBand
pnpm typecheck
```

Expected: PASS.

Commit:

```bash
git add packages/services/src/spark-agent/forgeTaskServiceAdapter.ts packages/services/src/session/forgeTaskService.ts packages/ui/src/lib/forgeSessionPromptControl.ts packages/services/test/forgeTaskBrowserUseInjection.test.ts packages/ui/test/forgeSessionPromptControl.test.ts
git commit -m "feat: inject browser use mcp per spark session"
```

---

## Task 8: Permissions, logs, errors and the user switch UI

**Files:**
- Modify: `packages/services/src/automation-surface/browserUseTool.ts`
- Modify: `packages/services/src/automation-surface/automationSurfaceService.ts`
- Modify: `packages/ui/src/SettingsPage.tsx`
- Create or Modify: settings section component for automation surface
- Modify: `packages/ui/src/i18n/locales/zh-CN.ts`
- Modify: `packages/ui/src/i18n/locales/en-US.ts`
- Test: `packages/services/test/browserUsePermission.test.ts`
- Test: `packages/ui/test/automationSurfaceSettingsUi.test.tsx`

- [ ] **Step 1: Add permission tests**

Test cases:

- `goto https://example.com` produces permission summary containing origin.
- `screenshot` and `snapshot` use debug logs for high-frequency details.
- `file://` and `javascript:` are rejected before reaching provider.
- closing/dispose errors log `warn`, not `error`, when recoverable.

- [ ] **Step 2: Implement permission and logging**

In `browserUseTool.ts`, route dangerous actions through existing permission/elicitation flow. Use concise summaries:

```ts
{
  permission: "browser_use",
  patterns: [`browser:${origin}`],
  description: `Allow browser_use to navigate ${origin}`,
}
```

Do not log raw DOM snapshot or typed text at `info`.

- [ ] **Step 3: Add Settings UI switch**

Add settings rows:

- Enable Browser Use MCP
- Open controlled browser automatically

Use `SettingsRow`, existing Switch components, and i18n strings. No standalone marketing copy.

- [ ] **Step 4: Run and commit**

Run:

```bash
pnpm vitest run packages/services/test/browserUsePermission.test.ts packages/ui/test/automationSurfaceSettingsUi.test.tsx --runInBand
pnpm typecheck
```

Expected: PASS.

Commit:

```bash
git add packages/services/src/automation-surface/browserUseTool.ts packages/services/src/automation-surface/automationSurfaceService.ts packages/ui/src/SettingsPage.tsx packages/ui/src/i18n/locales/zh-CN.ts packages/ui/src/i18n/locales/en-US.ts packages/services/test/browserUsePermission.test.ts packages/ui/test/automationSurfaceSettingsUi.test.tsx
git commit -m "feat: add browser use permissions and settings"
```

---

## Task 9: Desktop end-to-end verification

**Files:**
- Create: `packages/desktop/test/browserUseMcp.e2e.test.ts` or WebdriverIO spec under current desktop e2e structure
- Modify: package test script if needed

- [ ] **Step 1: Add e2e scenario**

Scenario:

1. enable `SPARK_BROWSER_USE_MCP=1`
2. start desktop app
3. create a Spark session
4. assert injected MCP server exists in protocol request
5. call `browser` tool with `goto`
6. assert retained webview attaches
7. assert `autoOpenOnToolCall=true` opens side pane
8. call `snapshot`, `click`, `screenshot`
9. assert screenshot is non-empty PNG

- [ ] **Step 2: Verify no mobile independent runtime**

Add test or manual verification note:

- mobile `/remote` attaches shared host
- no separate browser MCP server starts from web bundle
- replayable task snapshot semantics unchanged

- [ ] **Step 3: Run focused e2e**

Run the repo's desktop e2e command. If no stable command exists, run the closest WebdriverIO/Electron command and record the exact command in `docs/browser-use-mcp.md`.

Expected: controlled browser opens and tool calls succeed.

- [ ] **Step 4: Commit Task 9**

```bash
git add packages/desktop/test/browserUseMcp.e2e.test.ts
git commit -m "test: cover browser use mcp desktop flow"
```

---

## Task 10: Docs, remote control notes and final verification

**Files:**
- Create: `docs/browser-use-mcp.md`
- Modify: `docs/web-remote-control/task-realtime-sync.md`

- [ ] **Step 1: Write architecture doc**

Create `docs/browser-use-mcp.md` with sections:

```md
# Browser Use MCP

## Summary
## Feature Switches
## Session And Instance Isolation
## Data Flow
## Permission Model
## Desktop Continuous Boundary
## Mobile Remote Replayable Boundary
## Provider Extension Guide
## Verification
```

Provider extension guide must explain how iOS/Android add a provider without changing session manager:

```text
AutomationSurfaceService
  -> AutomationSurfaceProvider(kind)
       -> platform runtime
       -> retained UI view
       -> optional MCP/tool adapter
```

- [ ] **Step 2: Update remote-control doc**

In `docs/web-remote-control/task-realtime-sync.md`, add:

- browser_use MCP is injected by the attached desktop host only
- mobile remote does not spawn independent browser/simulator runtime
- automation surface events are UI/platform events, not replayable stream source of truth

- [ ] **Step 3: Full validation**

Run:

```bash
pnpm typecheck
pnpm lint
```

Expected: PASS.

- [ ] **Step 4: Commit Task 10**

```bash
git add docs/browser-use-mcp.md docs/web-remote-control/task-realtime-sync.md
git commit -m "docs: document browser use mcp architecture"
```

---

## Data Flow

```mermaid
sequenceDiagram
  participant UI as Renderer UI
  participant Host as Host Services
  participant Agent as spark app-server
  participant MCP as per-session browser_use MCP
  participant Main as Desktop Main Runtime
  participant View as Retained Webview

  UI->>Host: create/resume Spark session
  Host->>Host: resolve feature policy
  Host->>MCP: start loopback HTTP server when enabled
  Host->>Agent: session/new or session/load with injected mcpServers
  Agent->>MCP: tools/call browser
  MCP->>Host: executeBrowserCommand(sessionRef, instanceRef)
  Host->>Main: AutomationSurfacePlatformRequest
  Main->>UI: AutomationSurfaceEvent(open/focus/state)
  UI->>View: mount retained browser webview
  UI->>Main: attachAutomationSurfaceView(webContentsId)
  Main->>View: guest preload command
  View-->>Main: guest preload reply
  Main-->>Host: AutomationSurfacePlatformResponse
  Host-->>MCP: MCP result text/image
  MCP-->>Agent: tool result
```

## z-ai-pc Migration Notes

- Keep the good shape: per-session MCP and runtime-managed sessions.
- Improve naming and extensibility: `BrowserRuntime` becomes provider under `AutomationSurfaceRuntime`.
- Replace globals with DI and typed host/main bridge.
- Replace bare `sessionID` with `AutomationSurfaceSessionRef`.
- Replace browser-only side pane state with `AutomationSurfaceSidePaneTab`.
- Preserve z-code remote-control boundaries and workspace identity rules.

## Self-Review

- Confirmed item 1: Plan uses built-in session-injected MCP and defines both enable and auto-open switches.
- Confirmed item 2: Plan introduces generic `AutomationSurfaceSession` / `AutomationSurfaceInstance` / provider structure for browser, iOS simulator, and Android emulator.
- Confirmed item 3: Plan reuses z-ai-pc's per-session/runtime shape but explicitly fixes z-code-specific gaps: DI, workspace identity, clientMode, host/main bridge, preload scope, remote-control boundaries, logging, settings, and i18n.
- Completeness scan: every task states the specific files, verification commands and expected results.
- Residual risk: Electron sandbox-compatible guest preload must be verified in Task 5. If current Electron cannot load the preload with `sandbox=true`, keep `sandbox=false` only for automation partition and document the reason in code and docs.
