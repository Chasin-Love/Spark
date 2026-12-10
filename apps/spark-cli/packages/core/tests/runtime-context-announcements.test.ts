import { createHash } from "node:crypto";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  CompactTrigger,
  createFileSystemError,
  createRootTraceContext,
  createSessionId,
  createToolCallId,
  ModelErrorCode,
  type ContextSourcePort,
  type ContextSourceRequest,
  type ModelRequest,
  type ModelResult,
  type SkillPort,
} from "@spark/contracts";
import { createTestAgentRuntime } from "./test-agent-runtime.js";
import { createTestModelSelection } from "./test-model-selection.js";
import { createTestSessionEventStore } from "./test-event-store.js";
import { createTestModelFactory } from "./test-runtime-model.js";
import { createRecordingMessageStore } from "./runtime-output-token-continuation-test-helpers.js";
import { createToolRegistry } from "../src/tool/registry.js";
import { createReadFileStatePathKey } from "../src/tool/read-file-state.js";
import { resolveProjectMemoryRoot } from "../src/memory/project-root.js";
import { MemoryFileSystem } from "./memory-test-utils.js";
import type { AgentDefinitionsSnapshot } from "../src/subagent/definitions.js";
import { buildProviderRequestMessages } from "../src/runtime/helpers/provider-request-messages.js";
import { systemReminderAttachmentEntry } from "../src/agent/message-history.js";
import type { AgentRuntimeInternal } from "../src/runtime/internal.js";
import {
  buildCompactLeadingAnnouncements,
  buildRequestAnnouncements,
  latestAnnouncedLanguage,
  restateContextAfterCompact,
} from "../src/runtime/methods/context-refresh.js";
import type { AgentRuntimeConfig, AgentRuntimeDeps } from "../src/runtime/types.js";
import { resolveGenUiOutputDirectory } from "../src/runtime/helpers/gen-ui-output.js";
import {
  buildEnvironmentAnnouncement,
  type EnvironmentSnapshot,
} from "../src/context/sections/env-info.js";
import { buildDesktopContextContent } from "../src/context/sections/desktop.js";
import { createInstructionFile } from "../src/context/sections/instruction-files.js";
import { createContextBuilder } from "../src/context/index.js";
import { formatWorkflowStallNotification } from "../src/runtime-task/workflow-notification-copy.js";

const snapshot = (...names: string[]): AgentDefinitionsSnapshot => ({
  activeAgents: names.map((name) => ({
    name,
    description: `Description ${name}`,
    source: "user",
    systemPrompt: "private",
  })),
});
const result = {
  finishReason: "stop" as const,
  text: "Summary of current work.",
  usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
};
let sessionId: ReturnType<typeof createSessionId>;
let store: ReturnType<typeof createRecordingMessageStore>;
let requests: ModelRequest[];
const definitions = vi.fn(() => snapshot("A"));
const respond = vi.fn<(request: ModelRequest) => Promise<ModelResult>>();
let runtime: ReturnType<typeof createTestAgentRuntime>;

function createRuntime(
  deps: Partial<AgentRuntimeDeps> = {},
  config: Partial<AgentRuntimeConfig> = {},
  { mcs = true, fold = false }: { mcs?: boolean; fold?: boolean } = {},
) {
  const modelFactory = createTestModelFactory({
    properties: { supportsMidConversationSystem: mcs },
    generateText: async (request) => {
      requests.push(request);
      return respond(request);
    },
  });
  return createTestAgentRuntime(
    sessionId,
    { mode: "yolo", compact: { enabled: false }, titleGeneration: { enabled: false }, ...config },
    {
      eventStore: createTestSessionEventStore(),
      sessionStore: store as never,
      getAgentDefinitions: definitions,
      modelFactory: fold
        ? (input) => ({
            ...modelFactory(input),
            requestCapabilities: { foldRemindersIntoToolResults: true },
          })
        : modelFactory,
      ...deps,
    },
  );
}
const entries = () =>
  (runtime as unknown as AgentRuntimeInternal).messageHistory.toRuntimeEntries();
const compact = (value: ReturnType<typeof createTestAgentRuntime>, trigger?: CompactTrigger) =>
  (value as unknown as AgentRuntimeInternal).compactActiveConversation(
    undefined,
    createRootTraceContext({ sessionId }),
    [],
    { trigger },
  );

beforeEach(() => {
  sessionId = createSessionId();
  store = createRecordingMessageStore();
  requests = [];
  definitions.mockReset().mockImplementation(() => snapshot("A"));
  respond.mockReset().mockResolvedValue(result);
  runtime = createRuntime();
});

const skillPort: SkillPort = {
  async discoverSkills() {
    return {
      skills: [
        {
          name: "search",
          description: "search things",
          path: "/workspace/.agents/skills/search/SKILL.md",
          directory: "/workspace/.agents/skills/search",
          rootPath: "/workspace/.agents/skills",
          scope: "project" as const,
          source: "agents" as const,
          safeToAutoLoad: true,
          frontmatterKeys: [],
        },
      ],
      diagnostics: [],
      totalDiscovered: 1,
    };
  },
  async loadSkill() {
    throw new Error("not needed");
  },
};

describe("runtime context announcements", () => {
  // The order is the announcement order: environment -> model -> (agent listing) -> skills -> instructions -> git -> date.
  const sources = new Set([
    "environment",
    "model",
    "skills_listing",
    "context_prefix",
    "session_context",
    "date",
  ]);
  // Dynamic announcements are persisted as hidden reminders: the type is recorded only in runtimeMessage.source, and no top-level source is written.
  const runtimeSourceOf = (message: { metadata?: Record<string, unknown> }) =>
    (message.metadata?.runtimeMessage as { source?: string } | undefined)?.source;
  const isAnnouncementRecord = (message: {
    semantics?: { kind?: string };
    metadata?: Record<string, unknown>;
  }) =>
    message.semantics?.kind === "system_reminder" && sources.has(runtimeSourceOf(message) ?? "");
  const contextEntries = (value: ReturnType<typeof createTestAgentRuntime>) =>
    (value as unknown as AgentRuntimeInternal).messageHistory
      .toRuntimeEntries()
      .filter((entry) => entry.kind === "attachment" && sources.has(entry.metadata.source));
  const config: Partial<AgentRuntimeConfig> = {
    workingDirectory: "/workspace",
    currentDate: "2026-10-14",
    envInfo: {
      cwd: "/workspace",
      platform: "linux",
      shell: "bash",
      osVersion: "Linux",
      nodeVersion: "24",
      isGitRepository: true,
      gitStatus: "clean",
      gitBranch: "original",
    },
  };
  const now = () => new Date(2026, 9, 14, 12);
  const instructionsPort = (): ContextSourcePort => ({
    async resolveEnvironment() {
      return config.envInfo!;
    },
    async resolveGitContext() {
      return config.envInfo!;
    },
    async resolveContextSources() {
      return {
        workingDirectory: "/workspace",
        envInfo: config.envInfo!,
        userInstructions: {
          filePath: "/workspace/AGENTS.md",
          fileName: "AGENTS.md",
          content: "Project rule.",
          bytesRead: 13,
          sizeBytes: 13,
          truncated: false,
        },
        diagnostics: [],
      };
    },
  });
  const environmentPort = () =>
    ({
      async resolveContextSources() {
        return { workingDirectory: "/workspace", envInfo: config.envInfo!, diagnostics: [] };
      },
      resolveEnvironment: vi.fn(
        async ({
          workingDirectory,
          effectiveShellDisplayName,
        }: Pick<ContextSourceRequest, "workingDirectory" | "effectiveShellDisplayName">) => ({
          ...config.envInfo!,
          cwd: workingDirectory,
          shell: effectiveShellDisplayName ?? config.envInfo!.shell,
          isGitRepository: workingDirectory.startsWith("/workspace"),
        }),
      ),
    }) satisfies ContextSourcePort;

  // Copy the current store into an independent cold store, and restore a new runtime from it.
  const coldRuntimeWith = async (
    port: SkillPort = skillPort,
    coldConfig: Partial<AgentRuntimeConfig> = config,
    coldDeps: Partial<AgentRuntimeDeps> = {},
  ) => {
    const recording = createRecordingMessageStore();
    // rewind only needs to write the branch information back to the session; the recording store has no setRevert, and updateSession carries it.
    const coldStore = Object.assign(recording, {
      async setRevert(input: { sessionID: string; revert: unknown }) {
        await recording.updateSession({ id: input.sessionID, revert: input.revert });
      },
    });
    await coldStore.createSession(await store.getSession(sessionId));
    coldStore.savedMessages.push(...structuredClone(store.savedMessages));
    coldStore.savedParts.push(...structuredClone(store.savedParts));
    const cold = createRuntime(
      {
        now,
        skillPort: port,
        contextSourcePort: instructionsPort(),
        sessionStore: coldStore as never,
        ...coldDeps,
      },
      coldConfig,
    );
    await cold.resumeFromStore();
    return { cold, coldStore };
  };

  it("announces environment and model for a custom system prompt", async () => {
    runtime = createRuntime(
      { now, contextSourcePort: environmentPort() },
      { ...config, systemPrompt: "Host override." },
    );
    await runtime.executeTurn("first task");
    // A custom prompt replaces only the system body, and the environment and model announcements are sent as usual; Git is still not sent.
    expect(contextEntries(runtime).map((entry) => entry.metadata?.source)).toEqual([
      "environment",
      "model",
      "date",
    ]);
    expect(String(requests[0]!.messages[1]!.content)).toBe("\nHost override.");
  });

  it.each([false, true])(
    "uses shared environment/model lifecycle for a specialized child (MCS=%s)",
    async (mcs) => {
      const contextSourcePort = environmentPort();
      const resolveContextSources = vi.spyOn(contextSourcePort, "resolveContextSources");
      const childConfig: Partial<AgentRuntimeConfig> = {
        ...config,
        taskType: "subagent_child",
        subagentContext: { agentPrompt: "Dedicated child identity." },
        subagents: { enabled: false },
      };
      runtime = createRuntime({ now, contextSourcePort }, childConfig, { mcs });
      await runtime.executeTurn("first child task");
      const initial = contextEntries(runtime);
      expect(initial.map((entry) => entry.metadata?.source)).toEqual([
        "environment",
        "model",
        "date",
      ]);
      expect(
        requests[0]?.messages.find((message) => String(message.content).includes("# Environment\n"))
          ?.role,
      ).toBe(mcs ? "system" : "user");
      const initialBody = requests[0]!.messages[1]!.content;
      runtime.setWorkingDirectory("/outside");
      const nextSelection = createTestModelSelection("test/child-next");
      runtime.setSessionModelSelection(nextSelection);
      await runtime.executeTurn("second child task");
      const changed = contextEntries(runtime);
      expect(
        changed.filter((entry) => entry.metadata?.source === "environment").at(-1),
      ).toMatchObject({
        content:
          "# Environment update\n - Primary working directory: /outside (was /workspace)\n - Is a git repository: false (was true)",
      });
      expect(changed.filter((entry) => entry.metadata?.source === "model").at(-1)).toMatchObject({
        content: "You are powered by the model named test/child-next.",
      });
      await runtime.executeTurn("unchanged child task");
      expect(contextEntries(runtime)).toEqual(changed);
      expect(requests.at(-1)!.messages[1]!.content).toEqual(initialBody);
      // The child's initial snapshot uses only the config passed down from the parent; the port is used only for environment probing after cd.
      expect(resolveContextSources).not.toHaveBeenCalled();
      expect(contextSourcePort.resolveEnvironment).toHaveBeenCalledTimes(1);
    },
  );

  it.each([false, true])(
    "orders the first user turn by attachment collection order (MCS=%s)",
    async (mcs) => {
      runtime = createRuntime(
        { now, skillPort, contextSourcePort: instructionsPort() },
        { ...config, outputStyle: { name: "Learning", prompt: "Explain tradeoffs." } },
        { mcs },
      );
      await runtime.executeTurn("first");
      // First produce all input attachments (including the output_style collected each time), the pre-request announcements come after them, and last is this turn's input.
      const markers = [
        ["environment", "# Environment"],
        ["model", "You are powered by"],
        ["output_style_instructions", "# Output Style: Learning"],
        ["agents", "Available agent types"],
        ["skills", "The following skills"],
        ["output_style", "Learning output style is active"],
        ["instructions", "Codebase and user instructions"],
        ["session_context", "As you answer"],
        ["date", "Today's date is"],
      ] as const;
      const messages = requests[0]!.messages.filter((message) => message.role !== "system");
      const userTexts = messages.map((message) => String(message.content));
      const promptIndex = userTexts.indexOf("first");
      const kinds = userTexts.slice(0, promptIndex).map((text) => {
        const body = text.replace(/^<system-reminder>\n/u, "");
        return markers.find(([, marker]) => body.startsWith(marker))?.[0];
      });
      const userSide = ["instructions", "session_context"];
      expect(kinds).toEqual(mcs ? userSide : markers.map(([kind]) => kind));
      if (mcs) {
        // Under MCS the remaining announcements are composed into one system at the end of the user run, with the order unchanged, and the user side has no skill list.
        const system = requests[0]!.messages.at(-1)!;
        expect(system.role).toBe("system");
        const positions = markers
          .filter(([kind]) => !userSide.includes(kind))
          .map(([, marker]) => String(system.content).indexOf(marker));
        expect(positions.every((position) => position >= 0)).toBe(true);
        expect(positions).toEqual([...positions].sort((a, b) => a - b));
        expect(userTexts.some((text) => text.includes("search things"))).toBe(false);
      }
      // The default test model does not merge adjacent user, and the block right next to the input also gets no newline added.
      expect(userTexts.slice(0, promptIndex).every((text) => !text.endsWith("\n"))).toBe(true);
    },
  );

  it("ends only the block right before the first input with a newline when the model merges adjacent user content", async () => {
    // When it declares merging adjacent user content (foldRemindersIntoToolResults), the block right next to the input ends with a newline, and the other blocks do not.
    runtime = createRuntime({ now, skillPort, contextSourcePort: instructionsPort() }, config, {
      mcs: false,
      fold: true,
    });
    await runtime.executeTurn("first");
    const userTexts = requests[0]!.messages
      .filter((message) => message.role !== "system")
      .map((message) => String(message.content));
    const promptIndex = userTexts.indexOf("first");
    expect(promptIndex).toBeGreaterThan(1);
    expect(userTexts[promptIndex - 1]).toMatch(/<\/system-reminder>\n$/u);
    expect(userTexts.slice(0, promptIndex - 1).every((text) => !text.endsWith("\n"))).toBe(true);
  });

  describe("turns started by a notification", () => {
    const marker = "NOTIFICATION_MARKER";
    const startTurn = {
      task_notification: () =>
        (runtime as any).enqueueBackgroundTaskNotification({
          text: `<task-notification><task-id>${marker}</task-id><status>completed</status></task-notification>`,
          traceContext: createRootTraceContext({ sessionId }),
        }),
      subagent_reply: () =>
        (runtime as any).enqueueSubagentMessage({
          responseId: "response",
          agentId: "agent",
          agentType: "general-purpose",
          childSessionId: createSessionId(),
          childToolCallId: "child-call",
          summary: "progress",
          message: marker,
          traceContext: createRootTraceContext({ sessionId }),
        }),
    };
    const contextMarkers = [
      "# Environment",
      "You are powered by",
      "Available agent types",
      "The following skills",
      "Codebase and user instructions",
      "Today's date is",
    ];
    const waitForRequests = (count: number) =>
      vi.waitFor(() => expect(requests.length).toBeGreaterThanOrEqual(count));
    const requestText = (request: ModelRequest) =>
      request.messages.map((message) => JSON.stringify(message.content)).join("\n");
    const createNotifiedRuntime = (mcs: boolean, deps: Partial<AgentRuntimeDeps> = {}) =>
      createRuntime({ now, skillPort, contextSourcePort: instructionsPort(), ...deps }, config, {
        mcs,
      });

    it.each([
      ["task_notification", false],
      ["task_notification", true],
      ["subagent_reply", false],
      ["subagent_reply", true],
    ] as const)(
      "skips input attachments but keeps request announcements on the first %s request (MCS=%s)",
      async (input, mcs) => {
        runtime = createNotifiedRuntime(mcs);
        await runtime.ensureSessionPersistedForExternalActivity("initial session");
        startTurn[input]();
        await waitForRequests(1);

        const messages = requests[0]!.messages;
        const indexOf = (text: string) =>
          messages.findIndex((message) => JSON.stringify(message.content).includes(text));
        const notificationIndex = indexOf(marker);
        expect(messages[notificationIndex]!.role).toBe("user");
        // When attachments are skipped only the input attachments are skipped; the pre-request announcements run as usual.
        for (const contextMarker of contextMarkers.slice(0, 4)) {
          expect(requestText(requests[0]!)).not.toContain(contextMarker);
        }
        // The announcements bubble to before the notification; the MCS text lands at the end of the user run.
        expect(indexOf("Codebase and user instructions")).toBeLessThan(notificationIndex);
        if (mcs) {
          expect(messages.at(-1)!.role).toBe("system");
          expect(indexOf("Today's date is")).toBe(messages.length - 1);
        } else {
          expect(indexOf("Today's date is")).toBeLessThan(notificationIndex);
          expect(notificationIndex).toBe(messages.length - 1);
        }
        expect(contextEntries(runtime).map((entry) => entry.metadata.source)).toEqual(
          expect.arrayContaining(["context_prefix", "date"]),
        );
        expect(
          contextEntries(runtime).some((entry) =>
            ["environment", "model", "skills_listing"].includes(entry.metadata.source),
          ),
        ).toBe(false);
      },
    );

    // Reason for the fix: an idle whole batch used to be stored as one "\n\n"-joined string, and projection guessed the boundary again from the <task-notification> opening;
    // a notification during a workflow run does not start with it, and was merged into the previous notification's wrapper. Now each notification is one text block of the same message,
    // the whole message is written in one transaction, cold restore keeps these blocks, and the blocks emitted by live and by cold restore are byte for byte identical.
    it.each([true, false])(
      "keeps each notification of an idle batch in its own block live and after a cold resume (MCS=%s)",
      async (mcs) => {
        const bundles: { messages: { info: { source?: string }; parts: unknown[] }[] }[] = [];
        Object.assign(store, {
          async commitMessageBundle(bundle: (typeof bundles)[number]) {
            bundles.push(structuredClone(bundle));
            for (const message of bundle.messages) {
              store.savedMessages.push(message.info);
              store.savedParts.push(...message.parts);
            }
          },
        });
        let releaseFirst!: () => void;
        const firstHeld = new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
        respond.mockImplementationOnce(async () => {
          await firstHeld;
          return result;
        });
        runtime = createNotifiedRuntime(mcs);
        await runtime.ensureSessionPersistedForExternalActivity("initial session");
        const enqueue = (text: string) =>
          (runtime as any).enqueueBackgroundTaskNotification({
            text,
            traceContext: createRootTraceContext({ sessionId }),
          });
        const stall = formatWorkflowStallNotification({
          runLabel: "wf",
          runId: "run_1",
          sinceMs: 600000,
        });
        enqueue("<task-notification><task-id>first</task-id></task-notification>");
        await waitForRequests(1);
        // The two that arrived while the first notification's request was in progress become the same batch at the next idle time.
        enqueue("<task-notification><task-id>bash-1</task-id></task-notification>");
        enqueue(stall);
        releaseFirst();
        await waitForRequests(2);
        await vi.waitFor(() => expect(runtime.getActiveTurnInfo()).toBeUndefined());

        const batchMessage = (request: ModelRequest) =>
          request.messages.find(
            (message) =>
              message.role === "user" &&
              Array.isArray(message.content) &&
              JSON.stringify(message.content).includes("bash-1"),
          );
        const live = batchMessage(requests[1]!)!;
        const blocks = live.content as { type: string; text: string }[];
        expect(blocks.map((block) => block.type)).toEqual(["text", "text"]);
        expect(blocks[0]!.text).toMatch(
          /^<system-reminder>\n\[SYSTEM NOTIFICATION - NOT USER INPUT\]/u,
        );
        expect(blocks[0]!.text).toContain("bash-1");
        expect(blocks[0]!.text).not.toContain("workflow-stall");
        expect(blocks[0]!.text.endsWith("</system-reminder>\n")).toBe(true);
        expect(blocks[1]!.text).toContain("<workflow-stall>");
        expect(blocks[1]!.text.endsWith("</system-reminder>")).toBe(true);
        // One transaction writes one message and two parts.
        const batchBundles = bundles.filter((bundle) =>
          bundle.messages.some((message) => message.info.source === "background_task"),
        );
        expect(batchBundles.map((bundle) => bundle.messages.map((m) => m.parts.length))).toEqual([
          [2],
        ]);

        const coldStore = createRecordingMessageStore();
        await coldStore.createSession(await store.getSession(sessionId));
        coldStore.savedMessages.push(...structuredClone(store.savedMessages));
        coldStore.savedParts.push(...structuredClone(store.savedParts));
        const cold = createRuntime(
          {
            now,
            skillPort,
            contextSourcePort: instructionsPort(),
            sessionStore: coldStore as never,
          },
          config,
          { mcs },
        );
        await cold.resumeFromStore();
        await cold.executeTurn("after resume");
        expect(batchMessage(requests.at(-1)!)?.content).toEqual(live.content);
      },
    );

    it("collects the skipped context after a tool result in the same turn", async () => {
      const registry = createToolRegistry();
      registry.register({
        inputSchema: {},
        metadata: {
          name: "Probe",
          concurrentSafe: true,
          destructive: false,
          needsApproval: false,
          readOnly: true,
          riskLevel: "low",
          sideEffectScope: "none",
        },
        handler: async () => "probed",
      });
      runtime = createNotifiedRuntime(false, { toolRegistry: registry });
      respond.mockResolvedValueOnce({
        ...result,
        text: "",
        finishReason: "tool-calls",
        toolCalls: [{ id: "probe", name: "Probe", input: {} }],
      });
      await runtime.ensureSessionPersistedForExternalActivity("initial session");
      startTurn.task_notification();
      await waitForRequests(2);

      const texts = requests[1]!.messages.map((message) => JSON.stringify(message.content));
      const notificationIndex = texts.findIndex((text) => text.includes(marker));
      const toolIndex = requests[1]!.messages.findIndex((message) => message.role === "tool");
      const environmentIndex = texts.findIndex((text) => text.includes("# Environment"));
      expect(notificationIndex).toBeLessThan(toolIndex);
      expect(environmentIndex).toBeGreaterThan(toolIndex);
    });

    it("keeps the plan-mode exit reminder pending for the next collected request", async () => {
      runtime = createNotifiedRuntime(false);
      (runtime as unknown as AgentRuntimeInternal).needsPlanModeExitReminder = true;
      await runtime.ensureSessionPersistedForExternalActivity("initial session");
      startTurn.task_notification();
      await waitForRequests(1);
      await vi.waitFor(() => expect(runtime.getActiveTurnInfo()).toBeUndefined());

      const planExit = () =>
        entries().filter((entry) => entry.metadata?.source === "plan_mode_exit");
      expect(planExit()).toHaveLength(0);
      expect((runtime as unknown as AgentRuntimeInternal).needsPlanModeExitReminder).toBe(true);

      await runtime.executeTurn("next");
      expect((runtime as unknown as AgentRuntimeInternal).needsPlanModeExitReminder).toBe(false);
      expect(planExit()).toHaveLength(1);
    });
  });

  it("announces output style instructions after the model once per change and resets when cleared", async () => {
    runtime = createRuntime(
      { now, skillPort },
      { ...config, outputStyle: { name: "Learning", prompt: "Explain tradeoffs.\n" } },
    );
    await runtime.executeTurn("first");
    await runtime.executeTurn("second");
    runtime.updateConfig({ outputStyle: { name: "Learning", prompt: "Explain briefly." } });
    await runtime.executeTurn("third");
    runtime.updateConfig({ outputStyle: undefined });
    await runtime.executeTurn("fourth");
    await runtime.executeTurn("fifth");
    const attachments = entries().filter((entry) => entry.kind === "attachment");
    expect(
      attachments
        .filter((entry) => entry.metadata.source === "output_style_instructions")
        .map((entry) => entry.content),
    ).toEqual([
      "# Output Style: Learning\nExplain tradeoffs.",
      "# Output Style: Learning\nExplain briefly.",
      "The output style was reset to the default. Respond in your usual style.",
    ]);
    // Input attachment order: environment -> model -> output style instruction.
    const order = attachments.map((entry) => entry.metadata.source);
    expect(order.indexOf("output_style_instructions")).toBe(order.indexOf("model") + 1);
    // system no longer carries the output style instruction.
    expect(
      JSON.stringify(requests[0]!.messages.slice(0, 3).map((message) => message.content)),
    ).not.toContain("# Output Style");
  });

  it("restates the latest output style after compact unless the kept tail has one or it was reset", () => {
    runtime = createRuntime({ now, skillPort }, config);
    const internal = runtime as unknown as AgentRuntimeInternal;
    // The restatement of the output style is not gated by env_info.
    internal.latestContextBuildResult = { sections: [] } as never;
    const style = systemReminderAttachmentEntry(
      "output_style_instructions",
      "# Output Style: Learning\nExplain tradeoffs.",
    );
    const reset = systemReminderAttachmentEntry(
      "output_style_instructions",
      "The output style was reset to the default. Respond in your usual style.",
    );
    expect(restateContextAfterCompact(internal, [style], []).map((entry) => entry.content)).toEqual(
      [style.content],
    );
    expect(restateContextAfterCompact(internal, [style], [style])).toEqual([]);
    expect(restateContextAfterCompact(internal, [style, reset], [])).toEqual([]);
  });

  describe("reply language", () => {
    const languageBody = (name: string) =>
      [
        "# Language",
        `Always respond in ${name}. Use ${name} for all explanations, comments, and communications with the user. Technical terms and code identifiers should remain in their original form.`,
        `Maintain full orthographic correctness for ${name}, including all required diacritical marks, accents, and special characters. Never substitute accented characters with their ASCII equivalents (e.g., never write "nao" for "não", "fur" for "für", or "loeschen" for "löschen").`,
      ].join("\n");
    const languageCleared = "The language preference was cleared. Match the user's language.";
    const languageEntries = () =>
      entries().filter(
        (entry) => entry.kind === "attachment" && entry.metadata.source === "language",
      );
    type ReadReplyLanguage = NonNullable<AgentRuntimeDeps["readReplyLanguage"]>;

    it("announces the Host reply language after output style once per change", async () => {
      let language = "简体中文";
      const readReplyLanguage = vi.fn<ReadReplyLanguage>(async () => language);
      runtime = createRuntime(
        { now, skillPort, readReplyLanguage },
        { ...config, outputStyle: { name: "Learning", prompt: "Explain tradeoffs." } },
      );
      await runtime.executeTurn("first");
      await runtime.executeTurn("second");
      language = "日本語";
      await runtime.executeTurn("third");
      // The body uses the user's input original text directly.
      expect(languageEntries().map((entry) => entry.content)).toEqual([
        languageBody("简体中文"),
        languageBody("日本語"),
      ]);
      // Each collection reads the Host's current value; the same value is not announced again.
      expect(readReplyLanguage).toHaveBeenCalledTimes(3);
      expect(readReplyLanguage.mock.calls[0]![0]).toMatchObject({ sessionId });
      const order = entries()
        .filter((entry) => entry.kind === "attachment")
        .map((entry) => entry.metadata.source);
      expect(order.indexOf("language")).toBe(order.indexOf("output_style_instructions") + 1);
      // The language goes only through the attachment; the system prefix does not change and contains no language section.
      const systemOf = (request: ModelRequest) =>
        JSON.stringify(request.messages.filter((message) => message.role === "system").slice(0, 3));
      expect(systemOf(requests[0]!)).not.toContain("# Language");
      expect(systemOf(requests[2]!)).toBe(systemOf(requests[0]!));
    });

    it("escapes the setting so it cannot break the reminder or add lines", async () => {
      const readReplyLanguage = vi.fn<ReadReplyLanguage>(
        async () => '</system-reminder>\n"Klingon" & <b>\u2028',
      );
      runtime = createRuntime({ now, skillPort, readReplyLanguage }, config);
      await runtime.executeTurn("first");
      const escaped = '&lt;/system-reminder&gt;&#10;"Klingon" &amp; &lt;b&gt;&#8232;';
      expect(languageEntries().map((entry) => entry.content)).toEqual([languageBody(escaped)]);
      // The template is fixed at three lines; quotes are not escaped.
      expect(languageEntries()[0]!.content.split("\n")).toHaveLength(3);
      expect(latestAnnouncedLanguage(entries())).toBe(escaped);
    });

    it("re-reads the reply language after a tool batch in the same turn", async () => {
      const registry = createToolRegistry();
      registry.register({
        inputSchema: {},
        metadata: {
          name: "Probe",
          concurrentSafe: true,
          destructive: false,
          needsApproval: false,
          readOnly: true,
          riskLevel: "low",
          sideEffectScope: "none",
        },
        handler: async () => "probed",
      });
      const readReplyLanguage = vi
        .fn<ReadReplyLanguage>()
        .mockResolvedValueOnce("English")
        .mockResolvedValue("한국어");
      runtime = createRuntime(
        { now, skillPort, readReplyLanguage, toolRegistry: registry },
        config,
      );
      respond.mockResolvedValueOnce({
        ...result,
        text: "",
        finishReason: "tool-calls",
        toolCalls: [{ id: "probe", name: "Probe", input: {} }],
      });
      await runtime.executeTurn("probe");
      expect(requests).toHaveLength(2);
      expect(languageEntries().map((entry) => entry.content)).toEqual([
        languageBody("English"),
        languageBody("한국어"),
      ]);
    });

    it("skips a failed read without resetting the language or failing the turn", async () => {
      const readReplyLanguage = vi
        .fn<ReadReplyLanguage>()
        .mockResolvedValueOnce("Русский")
        .mockRejectedValueOnce(new Error("host gone"))
        .mockImplementationOnce(() => {
          throw "sync failure";
        });
      const debug = vi.fn();
      const louder = vi.fn();
      const logger = { debug, info: louder, warn: louder, error: louder, child: () => logger };
      runtime = createRuntime(
        { now, skillPort, readReplyLanguage, logger: logger as never },
        config,
      );
      await runtime.executeTurn("first");
      await runtime.executeTurn("failed");
      await runtime.executeTurn("thrown");
      expect(requests).toHaveLength(3);
      expect(languageEntries().map((entry) => entry.content)).toEqual([languageBody("Русский")]);
      // It is read once on each collection: a failure is recorded only as debug (not persisted in production), and is not escalated to info/warn.
      const skipped = debug.mock.calls.filter(
        ([, context]) => context?.event === "reply_language.read_skipped",
      );
      expect(skipped.map(([, context]) => context.errorMessage)).toEqual([
        "host gone",
        "sync failure",
      ]);
      expect(
        louder.mock.calls.some(([, context]) => context?.event === "reply_language.read_skipped"),
      ).toBe(false);
    });

    it("announces the clear text once when the setting is cleared", async () => {
      const readReplyLanguage = vi
        .fn<ReadReplyLanguage>()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce("Русский")
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce("Русский");
      runtime = createRuntime({ now, skillPort, readReplyLanguage }, config);
      for (const input of ["never set", "set", "cleared", "still cleared", "set again"]) {
        await runtime.executeTurn(input);
      }
      // If never announced, null is not sent; after a language is set, null clears only once; when set back it is announced again.
      expect(languageEntries().map((entry) => entry.content)).toEqual([
        languageBody("Русский"),
        languageCleared,
        languageBody("Русский"),
      ]);
    });

    it("does not read the reply language for a subagent child", async () => {
      const readReplyLanguage = vi.fn<ReadReplyLanguage>(async () => "日本語");
      runtime = createRuntime(
        { now, contextSourcePort: environmentPort(), readReplyLanguage },
        {
          ...config,
          taskType: "subagent_child",
          subagentContext: { agentPrompt: "Dedicated child identity." },
          subagents: { enabled: false },
        },
      );
      await runtime.executeTurn("child task");
      expect(readReplyLanguage).not.toHaveBeenCalled();
      expect(languageEntries()).toEqual([]);
    });

    it("restates the latest language after compact unless the kept tail has one", () => {
      runtime = createRuntime({ now, skillPort }, config);
      const internal = runtime as unknown as AgentRuntimeInternal;
      // Like the output style, it is not gated by env_info.
      internal.latestContextBuildResult = { sections: [] } as never;
      const chinese = systemReminderAttachmentEntry("language", languageBody("简体中文"));
      const japanese = systemReminderAttachmentEntry("language", languageBody("日本語"));
      const style = systemReminderAttachmentEntry(
        "output_style_instructions",
        "# Output Style: Learning\nExplain tradeoffs.",
      );
      expect(
        restateContextAfterCompact(internal, [style, chinese, japanese], []).map((entry) => [
          entry.metadata.source,
          entry.content,
        ]),
      ).toEqual([
        ["output_style_instructions", style.content],
        ["language", japanese.content],
      ]);
      expect(restateContextAfterCompact(internal, [chinese], [japanese])).toEqual([]);
      // When the most recent one was a clearing announcement it is not restated.
      const cleared = systemReminderAttachmentEntry("language", languageCleared);
      expect(restateContextAfterCompact(internal, [chinese, cleared], [])).toEqual([]);
    });

    it("takes the title language from the latest announcement unless it was cleared", () => {
      // The language may contain periods and ". Use ": it is reverse-parsed by length and then verified by a round trip, and is not truncated at the period.
      const tricky = "Português (Brasil). Use formal tone";
      const announced = systemReminderAttachmentEntry("language", languageBody(tricky));
      const cleared = systemReminderAttachmentEntry("language", languageCleared);
      expect(latestAnnouncedLanguage([cleared, announced])).toBe(tricky);
      expect(latestAnnouncedLanguage([announced, cleared])).toBeUndefined();
      expect(latestAnnouncedLanguage([])).toBeUndefined();
      // A body not generated by the template (for example one that was rewritten) is not taken as a language.
      const tampered = systemReminderAttachmentEntry("language", `${languageBody("日本語")} extra`);
      expect(latestAnnouncedLanguage([tampered])).toBeUndefined();
    });

    it.each([
      [
        "日本語",
        "- Write the title in 日本語. Keep technical terms and code identifiers in their original form.",
      ],
      // $& / $' in the user input must not be expanded as String.replace replacement patterns.
      [
        "Español $& $'",
        "- Write the title in Español $&amp; $'. Keep technical terms and code identifiers in their original form.",
      ],
      [null, "- Use the user's primary language."],
    ] as const)(
      "writes the session title in the latest announced language (%s)",
      async (language, rule) => {
        runtime = createRuntime(
          {
            now,
            skillPort,
            readReplyLanguage: async () => language,
            // When the Host port is present the title is deferred to the end of the first round, and by then the history already has the language announcement.
            providerRuntimeHeadersPort: {
              shouldRefreshBeforeModelRequest: () => true,
              refreshBeforeModelRequest: async () => ({ headersApplied: true }),
            },
          },
          { ...config, titleGeneration: { enabled: true } },
        );
        await runtime.executeTurn("please fix the mobile login button");
        const titleSystem = () =>
          requests
            .map((request) => String(request.messages[0]?.content))
            .find((content) => content.startsWith("Generate a concise title"));
        await vi.waitFor(() => expect(titleSystem()).toBeDefined());
        expect(titleSystem()).toContain(rule);
        expect(
          titleSystem()?.match(/^- (Write the title in|Use the user's primary language)/gmu),
        ).toHaveLength(1);
      },
    );
  });

  it("derives the plan-mode exit reminder from history after resume", async () => {
    runtime = createRuntime({ now, skillPort, contextSourcePort: instructionsPort() }, config);
    const internal = runtime as unknown as AgentRuntimeInternal;
    await runtime.executeTurn("planned");
    internal.messageHistory.addEntries([
      systemReminderAttachmentEntry("runtime_mode", "Plan mode is active."),
      { message: { role: "assistant", content: "plan ready" } },
    ]);
    // After cold restore the in-memory flag is false; judge by the most recent plan reminder in the history.
    internal.needsPlanModeExitReminder = false;
    await runtime.executeTurn("build it");
    await runtime.executeTurn("again");
    const planExit = entries().filter((entry) => entry.metadata?.source === "plan_mode_exit");
    expect(planExit).toHaveLength(1);
  });

  it.each([undefined, CompactTrigger.Manual, CompactTrigger.Reactive])(
    "restores context without duplicate announcements after compact=%s",
    async (trigger) => {
      runtime = createRuntime({ now, skillPort, contextSourcePort: instructionsPort() }, config);
      await runtime.executeTurn("first");
      const initialContext = contextEntries(runtime);
      expect(initialContext.map((entry) => entry.metadata?.source)).toEqual([...sources]);
      await runtime.executeTurn("second");
      expect(contextEntries(runtime)).toEqual(initialContext);
      const announcements = store.savedMessages.filter(isAnnouncementRecord);
      expect(announcements).toHaveLength(6);
      for (const announcement of announcements) {
        // No new value is written to the top-level source: an old version App validates against a closed list and would reject the whole session.
        expect(announcement.source).toBeUndefined();
        expect(announcement.semantics?.source).toBe(runtimeSourceOf(announcement));
        expect(announcement).toMatchObject({
          semantics: {
            uiVisibility: "hidden",
            transcriptVisibility: "hidden",
            providerVisibility: "visible",
          },
        });
      }
      if (trigger) {
        const compacted = await compact(runtime, trigger);
        expect(compacted.outcome).toBe("compacted");
        await runtime.executeTurn("continue after compact");
        // Each source is still announced only once; the order follows the post-compact layout (see "lays out the post-compact context").
        const bySource = (items: ReturnType<typeof contextEntries>) =>
          [...items].sort((a, b) => a.metadata.source.localeCompare(b.metadata.source));
        expect(bySource(contextEntries(runtime))).toEqual(bySource(initialContext));
      }
      const liveContext = contextEntries(runtime);
      const { cold, coldStore } = await coldRuntimeWith(skillPort, {
        ...config,
        envInfo: { ...config.envInfo!, gitBranch: "new-probe-must-not-replace-history" },
      });
      const before = coldStore.savedMessages.filter(isAnnouncementRecord).length;
      await cold.executeTurn("resumed");
      expect(contextEntries(cold)).toEqual(liveContext);
      expect(coldStore.savedMessages.filter(isAnnouncementRecord)).toHaveLength(before);
    },
  );

  const withSkills = (
    skills: (base: Awaited<ReturnType<SkillPort["discoverSkills"]>>["skills"]) => typeof base,
  ): SkillPort => ({
    ...skillPort,
    async discoverSkills(request, options) {
      const outcome = await skillPort.discoverSkills(request, options);
      const next = skills(outcome.skills);
      return { ...outcome, skills: next, totalDiscovered: next.length };
    },
  });
  const withReviewSkill = withSkills((base) => [
    ...base,
    {
      ...base[0]!,
      name: "review",
      description: "review things",
      path: "/workspace/.agents/skills/review/SKILL.md",
      directory: "/workspace/.agents/skills/review",
    },
  ]);
  const skillsListingRecordTexts = (value: ReturnType<typeof createRecordingMessageStore>) =>
    value.savedParts
      .filter((part) => part.metadata?.runtimeMessage?.source === "skills_listing")
      .map((part) => String((part as { text?: string }).text));
  const historyIndexOfListing = (value: ReturnType<typeof createTestAgentRuntime>) =>
    (value as unknown as AgentRuntimeInternal).messageHistory
      .toRuntimeEntries()
      .findIndex(
        (entry) => entry.kind === "attachment" && entry.metadata.source === "skills_listing",
      );
  it("appends a new skill from the live catalog after a tool batch in an open session", async () => {
    // A live catalog port: each ordinary input preparation reads only the in-memory snapshot, and no longer calls discoverSkills.
    const base = (await skillPort.discoverSkills({ workingDirectory: "/workspace" })).skills;
    let catalog = { skills: base, diagnostics: [], totalDiscovered: base.length };
    const discoverSkills = vi.fn(async () => catalog);
    const livePort: SkillPort = {
      discoverSkills,
      currentCatalog: () => catalog,
      loadSkill: skillPort.loadSkill,
    };
    const registry = createToolRegistry();
    registry.register({
      inputSchema: {},
      metadata: {
        name: "WriteSkill",
        concurrentSafe: true,
        destructive: false,
        needsApproval: false,
        readOnly: true,
        riskLevel: "low",
        sideEffectScope: "none",
      },
      handler: async () => {
        const review = {
          ...base[0]!,
          name: "review",
          description: "review things",
          path: "/workspace/.agents/skills/review/SKILL.md",
          directory: "/workspace/.agents/skills/review",
        };
        catalog = { skills: [...base, review], diagnostics: [], totalDiscovered: 2 };
        return "written";
      },
    });
    // The same as the tool-batch case of agent listing: no SessionStore is carried, and tool permissions do not read project rules.
    runtime = createRuntime(
      {
        skillPort: livePort,
        toolRegistry: registry,
        sessionStore: undefined,
        contextSourcePort: instructionsPort(),
      },
      config,
    );
    respond.mockResolvedValueOnce({
      ...result,
      text: "",
      finishReason: "tool-calls",
      toolCalls: [{ id: "write", name: "WriteSkill", input: {} }],
    });
    await runtime.executeTurn("write a skill");
    await runtime.executeTurn("continue");
    const listings = contextEntries(runtime).filter(
      (entry) => entry.metadata.source === "skills_listing",
    );
    expect(listings.map((entry) => entry.metadata.skillsListingDelta?.names)).toEqual([
      ["search"],
      ["review"],
    ]);
    // The request after the tool batch carries the new skill, and later requests do not repeat it.
    expect(JSON.stringify(requests[0]!.messages)).not.toContain("- review: review things");
    expect(JSON.stringify(requests[1]!.messages).split("- review: review things")).toHaveLength(2);
    expect(JSON.stringify(requests[2]!.messages).split("- review: review things")).toHaveLength(2);
    expect(discoverSkills).toHaveBeenCalledTimes(1);
    expect(
      (await runtime.getSkillCatalog(createRootTraceContext({ sessionId }))).skills.map(
        (skill) => skill.name,
      ),
    ).toEqual(["search", "review"]);
  });

  it("keeps the restored skill listing and appends only the new skill after a cold resume", async () => {
    runtime = createRuntime({ now, skillPort, contextSourcePort: instructionsPort() }, config);
    await runtime.executeTurn("first");
    const liveIndex = historyIndexOfListing(runtime);
    const liveListing = contextEntries(runtime).find(
      (entry) => entry.metadata.source === "skills_listing",
    )!;
    const { cold, coldStore } = await coldRuntimeWith(withReviewSkill);
    const storedTexts = skillsListingRecordTexts(coldStore);
    await cold.executeTurn("resumed");
    await cold.executeTurn("again");
    // Before the fix, cold restore rewrote the old list in place by the current catalog, the bytes of the already sent prefix changed, and the prompt cache was invalidated once.
    // Now the old list is left alone, the new skill is appended once as an increment, and it is not repeated afterwards.
    const listings = contextEntries(cold).filter(
      (entry) => entry.metadata.source === "skills_listing",
    );
    expect(listings).toHaveLength(2);
    expect(listings[0]!.content).toBe(liveListing.content);
    expect(listings[1]!.content).toBe(
      "The following skills are available for use with the Skill tool:\n\n" +
        "- review: review things (file: /workspace/.agents/skills/review/SKILL.md)",
    );
    expect(historyIndexOfListing(cold)).toBe(liveIndex);
    const lastRequest = JSON.stringify(requests.at(-1)?.messages);
    expect(lastRequest.split("- review: review things")).toHaveLength(2);
    expect(lastRequest.split("- search: search things")).toHaveLength(2);
    // The increment is persisted first: the store has one more record containing only the new skill.
    expect(skillsListingRecordTexts(coldStore)).toHaveLength(storedTexts.length + 1);
    expect(storedTexts).toHaveLength(1);
  });

  it("does not announce removed skills after a cold resume", async () => {
    runtime = createRuntime({ now, skillPort, contextSourcePort: instructionsPort() }, config);
    await runtime.executeTurn("first");
    const liveListing = contextEntries(runtime).filter(
      (entry) => entry.metadata.source === "skills_listing",
    );
    const { cold, coldStore } = await coldRuntimeWith(withSkills(() => []));
    const storedTexts = skillsListingRecordTexts(coldStore);
    await cold.executeTurn("resumed");
    // Deletion sends no notification and does not rewrite the already sent list; when the model calls a deleted skill, the Skill tool returns not found.
    expect(
      contextEntries(cold).filter((entry) => entry.metadata.source === "skills_listing"),
    ).toEqual(liveListing);
    expect(skillsListingRecordTexts(coldStore)).toEqual(storedTexts);
  });

  it("replays the stored delta after a rewind reloads history from the store", async () => {
    runtime = createRuntime({ now, skillPort, contextSourcePort: instructionsPort() }, config);
    await runtime.executeTurn("first");
    const { cold, coldStore } = await coldRuntimeWith(withReviewSkill);
    await cold.executeTurn("resumed");
    await cold.executeTurn("again");
    const againPart = coldStore.savedParts.find(
      (part) => (part as { text?: string }).text === "again",
    );
    expect(againPart).toBeDefined();
    const recordsBefore = skillsListingRecordTexts(coldStore).length;
    await cold.rewindConversationToMessage({
      events: [],
      targetMessageId: againPart!.messageID,
      traceContext: createRootTraceContext({ sessionId }),
    });
    await cold.executeTurn("edited");
    // rewind reloads the history from the store: the increment's fingerprint is restored with the record, and is neither resent nor rewritten.
    const listings = contextEntries(cold).filter(
      (entry) => entry.metadata.source === "skills_listing",
    );
    expect(listings).toHaveLength(2);
    expect(skillsListingRecordTexts(coldStore)).toHaveLength(recordsBefore);
    expect(JSON.stringify(requests.at(-1)?.messages).split("- review: review things")).toHaveLength(
      2,
    );
  });

  describe("instruction announcements after a history load", () => {
    const cliStorageRoot = "/storage/cli";
    const memoryConfig: Partial<AgentRuntimeConfig> = {
      ...config,
      memory: { cliStorageRoot, enabled: true, use: true },
    };
    const indexPath = join(
      resolveProjectMemoryRoot({ cliStorageRoot, workspacePath: "/workspace" }),
      "MEMORY.md",
    );
    const oldIndex = "- [Old policy](old-policy.md) — announced before the restart";
    const newIndex = "- [New policy](new-policy.md) — written to disk after the announcement";
    const memoryType = "user's auto-memory, persists across conversations";
    const projectType = "project instructions, checked into the codebase";
    const resumedChange =
      "Instruction files were re-read when this session started; these differ from their earlier copies — each replaces its earlier copy, and the instructions preamble above still applies:";
    const instructionTexts = (value: ReturnType<typeof createTestAgentRuntime>) =>
      contextEntries(value)
        .filter((entry) => entry.metadata.source === "context_prefix")
        .map((entry) => entry.content);
    const instructionRecords = (value: ReturnType<typeof createRecordingMessageStore>) =>
      value.savedParts.filter((part) => part.metadata?.runtimeMessage?.source === "context_prefix");
    const instructionRecordTexts = (value: ReturnType<typeof createRecordingMessageStore>) =>
      instructionRecords(value).map((part) => String((part as { text?: string }).text));
    // The content of AGENTS.md can be modified in the test, and the port takes the current value on each read; when unreadable, the port reports a read-failure diagnostic.
    const agentsFile = {
      content: "Project rule." as string | undefined,
      unreadable: false,
    };
    beforeEach(() => {
      agentsFile.unreadable = false;
    });
    const agentsPort = (): ContextSourcePort => ({
      ...instructionsPort(),
      async resolveContextSources() {
        const content = agentsFile.content;
        if (agentsFile.unreadable) {
          return {
            workingDirectory: "/workspace",
            envInfo: config.envInfo!,
            diagnostics: [
              {
                code: "user_instructions_read_failed",
                message: "EACCES: permission denied",
                path: "/workspace/AGENTS.md",
              },
            ],
          };
        }
        return {
          workingDirectory: "/workspace",
          envInfo: config.envInfo!,
          ...(content === undefined
            ? {}
            : {
                userInstructions: {
                  filePath: "/workspace/AGENTS.md",
                  fileName: "AGENTS.md",
                  content,
                  bytesRead: content.length,
                  sizeBytes: content.length,
                  truncated: false,
                },
              }),
          diagnostics: [],
        };
      },
    });
    const announceOldIndexThenChangeDisk = async () => {
      agentsFile.content = "Project rule.";
      const files = new MemoryFileSystem({ [indexPath]: oldIndex });
      runtime = createRuntime(
        { now, skillPort, contextSourcePort: agentsPort(), fileSystemPort: files },
        memoryConfig,
      );
      await runtime.executeTurn("first");
      expect(instructionTexts(runtime)).toEqual([expect.stringContaining(oldIndex)]);
      files.files[indexPath] = newIndex;
      return files;
    };
    const resumeWith = (
      files: MemoryFileSystem,
      coldConfig = memoryConfig,
      coldDeps: Partial<AgentRuntimeDeps> = {},
    ) =>
      coldRuntimeWith(skillPort, coldConfig, {
        fileSystemPort: files,
        contextSourcePort: agentsPort(),
        ...coldDeps,
      });
    // A permission error: the file exists, but cannot be read.
    const denyReads = (files: MemoryFileSystem, path: string) => {
      const read = files.readTextFile.bind(files);
      files.readTextFile = async (request) => {
        if (request.path !== path) return read(request);
        throw createFileSystemError({
          code: "permission_denied",
          path,
          message: `Permission denied for path: ${path}`,
        });
      };
      return files;
    };
    const warningLogger = () => {
      const warnings: unknown[] = [];
      const logger = {
        debug() {},
        info() {},
        warn: (_message: string, context?: unknown) => warnings.push(context),
        error() {},
        child: () => logger,
      };
      return { logger: logger as never, warnings };
    };

    it("keeps the sent announcement and appends a delta for the Memory index read on resume", async () => {
      const files = await announceOldIndexThenChangeDisk();
      const { cold, coldStore } = await resumeWith(files);
      const [firstRecord] = instructionRecordTexts(coldStore);
      await cold.executeTurn("resumed");

      // Reason for the fix: on restore the already sent announcement was rewritten in place and the prefix bytes changed; now the original announcement is left alone, and changes are appended at the end.
      const texts = instructionTexts(cold);
      expect(texts).toEqual([
        firstRecord,
        `${resumedChange}\n\nContents of ${indexPath} (${memoryType}):\n\n${newIndex}`,
      ]);
      expect(firstRecord).toContain(oldIndex);
      const lastRequest = JSON.stringify(requests.at(-1)?.messages);
      expect(lastRequest).toContain(oldIndex);
      expect(lastRequest.split(newIndex)).toHaveLength(2);
      expect(lastRequest).not.toContain("runtimeMessage");
      // The increment is persisted, carrying the file record meant only for the runtime.
      const records = instructionRecords(coldStore);
      expect(records).toHaveLength(2);
      expect(records[1]!.metadata?.runtimeMessage?.instructions).toEqual({
        files: [{ path: indexPath, type: memoryType, hash: expect.any(String) }],
        reason: "session_start",
      });
      // The read-file state records the new index on disk, that is, what the model was most recently told; Write checks against it.
      const readState = (cold as unknown as AgentRuntimeInternal).readFileState.get(
        createReadFileStatePathKey(indexPath),
      );
      expect(readState?.content).toBe(newIndex);
      Object.assign(coldStore, { getProjectPermission: async () => null });
      const write = await cold.getToolExecutor().execute({
        id: createToolCallId("write-memory-index-after-resume"),
        input: { content: `${newIndex}\n- [Added](added.md) — added`, file_path: indexPath },
        name: "Write",
      });
      expect(write.success).toBe(true);

      // Later requests and the next cold restore no longer repeat the announcement.
      await cold.executeTurn("again");
      expect(instructionTexts(cold)).toHaveLength(2);
      files.files[indexPath] = newIndex;
      store = coldStore;
      const { cold: second } = await resumeWith(files);
      await second.executeTurn("second resume");
      expect(instructionTexts(second)).toEqual(texts);
    });

    it("appends nothing when the files are unchanged on resume", async () => {
      const files = await announceOldIndexThenChangeDisk();
      files.files[indexPath] = oldIndex;
      const { cold, coldStore } = await resumeWith(files);
      const stored = instructionRecordTexts(coldStore);
      await cold.executeTurn("resumed");
      expect(instructionTexts(cold)).toEqual(stored);
      expect(instructionRecordTexts(coldStore)).toEqual(stored);
    });

    it("announces only the changed instruction file", async () => {
      const files = await announceOldIndexThenChangeDisk();
      files.files[indexPath] = oldIndex;
      agentsFile.content = "Updated project rule.";
      const { cold } = await resumeWith(files);
      await cold.executeTurn("resumed");
      expect(instructionTexts(cold).at(-1)).toBe(
        `${resumedChange}\n\nContents of /workspace/AGENTS.md (${projectType}):\n\nUpdated project rule.`,
      );
    });

    it("compares against a legacy record without file metadata", async () => {
      const files = await announceOldIndexThenChangeDisk();
      // A full announcement written before the upgrade has no metadata: files are split out by the title lines, and an unchanged AGENTS.md is no longer announced.
      for (const part of instructionRecords(store)) {
        delete (part.metadata!.runtimeMessage as Record<string, unknown>).instructions;
      }
      const { cold } = await resumeWith(files);
      await cold.executeTurn("resumed");
      expect(instructionTexts(cold).at(-1)).toBe(
        `${resumedChange}\n\nContents of ${indexPath} (${memoryType}):\n\n${newIndex}`,
      );
    });

    it("re-announces a delta after a rewind removes it from history", async () => {
      const files = await announceOldIndexThenChangeDisk();
      const { cold, coldStore } = await resumeWith(files);
      await cold.executeTurn("resumed");
      const resumedPart = coldStore.savedParts.find(
        (part) => (part as { text?: string }).text === "resumed",
      );
      expect(resumedPart).toBeDefined();
      await cold.rewindConversationToMessage({
        events: [],
        targetMessageId: resumedPart!.messageID,
        traceContext: createRootTraceContext({ sessionId }),
      });
      await cold.executeTurn("edited");
      // An already announced file is derived only from the remaining history: the increment leaves the history with the rollback, and is appended once more at the next request.
      const texts = instructionTexts(cold);
      expect(texts).toHaveLength(2);
      expect(texts[0]).toContain(oldIndex);
      expect(texts[1]).toContain(newIndex);
    });

    it("announces files that are no longer present", async () => {
      await announceOldIndexThenChangeDisk();
      agentsFile.content = undefined;
      const { cold } = await resumeWith(new MemoryFileSystem({}), config);
      await cold.executeTurn("resumed");
      // There is currently no instruction file or Memory index: the original announcement is left alone, and a retraction note is appended.
      const texts = instructionTexts(cold);
      expect(texts).toHaveLength(2);
      expect(texts[0]).toContain(oldIndex);
      expect(texts[1]).toBe(
        [
          "Instruction files were re-read when this session started.",
          "Instructions no longer present: /workspace/AGENTS.md",
          `Instructions no longer present: ${indexPath}`,
        ].join("\n\n"),
      );
    });

    it("announces a file that the earlier announcement did not have", async () => {
      agentsFile.content = undefined;
      const files = new MemoryFileSystem({ [indexPath]: oldIndex });
      runtime = createRuntime(
        { now, skillPort, contextSourcePort: agentsPort(), fileSystemPort: files },
        memoryConfig,
      );
      await runtime.executeTurn("first");
      agentsFile.content = "Project rule.";
      const { cold } = await resumeWith(files);
      await cold.executeTurn("resumed");
      expect(instructionTexts(cold).at(-1)).toBe(
        `${resumedChange}\n\nContents of /workspace/AGENTS.md (${projectType}):\n\nProject rule.`,
      );
    });

    it("puts changed and removed files in one delta", async () => {
      await announceOldIndexThenChangeDisk();
      agentsFile.content = "Updated project rule.";
      const { cold } = await resumeWith(new MemoryFileSystem({}));
      await cold.executeTurn("resumed");
      expect(instructionTexts(cold).at(-1)).toBe(
        `${resumedChange}\n\nContents of /workspace/AGENTS.md (${projectType}):\n\nUpdated project rule.\n\nInstructions no longer present: ${indexPath}`,
      );
    });

    it("compares a later change against the latest delta", async () => {
      const files = await announceOldIndexThenChangeDisk();
      const { cold, coldStore } = await resumeWith(files);
      await cold.executeTurn("resumed");
      // The second cold restore: the baseline is the full announcement plus one increment, and only new changes relative to the increment are announced.
      const thirdIndex = "- [Third policy](third-policy.md) — written after the first delta";
      files.files[indexPath] = thirdIndex;
      store = coldStore;
      const { cold: second } = await resumeWith(files);
      await second.executeTurn("second resume");
      const texts = instructionTexts(second);
      expect(texts).toHaveLength(3);
      expect(texts[2]).toBe(
        `${resumedChange}\n\nContents of ${indexPath} (${memoryType}):\n\n${thirdIndex}`,
      );
    });

    it("announces a file again after a delta removed it", async () => {
      await announceOldIndexThenChangeDisk();
      agentsFile.content = undefined;
      const { cold, coldStore } = await resumeWith(new MemoryFileSystem({}), config);
      await cold.executeTurn("resumed");
      agentsFile.content = "Project rule.";
      store = coldStore;
      const { cold: second } = await resumeWith(new MemoryFileSystem({}), config);
      await second.executeTurn("second resume");
      expect(instructionTexts(second).at(-1)).toBe(
        `${resumedChange}\n\nContents of /workspace/AGENTS.md (${projectType}):\n\nProject rule.`,
      );
    });

    // Reason for the fix: any read error was treated as the file not existing, and temporary errors such as permission or being in use were announced as "Instructions no longer present".
    it("does not announce an unreadable file as removed on resume", async () => {
      const files = await announceOldIndexThenChangeDisk();
      agentsFile.unreadable = true;
      const { logger, warnings } = warningLogger();
      const { cold } = await resumeWith(files, memoryConfig, { logger });
      await cold.executeTurn("resumed");
      // AGENTS.md cannot be read: this does not count as deletion, the model keeps the copy already announced; MEMORY.md is compared as usual.
      expect(instructionTexts(cold).at(-1)).toBe(
        `${resumedChange}\n\nContents of ${indexPath} (${memoryType}):\n\n${newIndex}`,
      );
      expect(warnings).toContainEqual(
        expect.objectContaining({
          event: "context.instructions.read_failed",
          path: "/workspace/AGENTS.md",
        }),
      );
    });

    it("does not announce an unreadable Memory index as removed on resume", async () => {
      const files = await announceOldIndexThenChangeDisk();
      const { logger, warnings } = warningLogger();
      const { cold } = await resumeWith(denyReads(files, indexPath), memoryConfig, { logger });
      await cold.executeTurn("resumed");
      expect(instructionTexts(cold)).toHaveLength(1);
      expect(warnings).toContainEqual(
        expect.objectContaining({ event: "context.instructions.read_failed", path: indexPath }),
      );
    });

    it("drops the compaction re-read when a held file cannot be read", async () => {
      const files = await announceOldIndexThenChangeDisk();
      agentsFile.unreadable = true;
      const compacted = await compact(runtime, CompactTrigger.Manual);
      expect(compacted.outcome).toBe("compacted");
      await runtime.executeTurn("after compact");
      // AGENTS.md is a file the runtime holds: the whole re-read is voided and the original content is kept, and the MEMORY.md change is left to the next read.
      const texts = instructionTexts(runtime);
      expect(texts).toHaveLength(1);
      expect(texts[0]).toContain("Project rule.");
      expect(texts[0]).toContain(oldIndex);
      expect((runtime as unknown as AgentRuntimeInternal).instructionRefreshReason).toBeUndefined();
      expect(texts[0]).not.toContain(newIndex);
      expect(files.readRequests.filter((request) => request.path === indexPath)).toHaveLength(2);
    });

    it("drops the compaction re-read when the held Memory index cannot be read", async () => {
      const files = await announceOldIndexThenChangeDisk();
      denyReads(files, indexPath);
      agentsFile.content = "Rule changed during the session.";
      const compacted = await compact(runtime, CompactTrigger.Manual);
      expect(compacted.outcome).toBe("compacted");
      await runtime.executeTurn("after compact");
      const texts = instructionTexts(runtime);
      expect(texts).toHaveLength(1);
      expect(texts[0]).toContain("Project rule.");
      expect(texts[0]).toContain(oldIndex);
    });

    it("adopts the compaction re-read when the unreadable file is not held", async () => {
      agentsFile.unreadable = true;
      const files = new MemoryFileSystem({ [indexPath]: oldIndex });
      runtime = createRuntime(
        { now, skillPort, contextSourcePort: agentsPort(), fileSystemPort: files },
        memoryConfig,
      );
      await runtime.executeTurn("first");
      files.files[indexPath] = newIndex;
      const compacted = await compact(runtime, CompactTrigger.Manual);
      expect(compacted.outcome).toBe("compacted");
      await runtime.executeTurn("after compact");
      // An AGENTS.md that has never been readable is not in what the runtime holds, and does not block the re-read; the MEMORY.md change is adopted as usual.
      const texts = instructionTexts(runtime);
      expect(texts).toHaveLength(1);
      expect(texts[0]).toContain(newIndex);
      expect(texts[0]).not.toContain("AGENTS.md");
      expect((runtime as unknown as AgentRuntimeInternal).instructionRefreshReason).toBe(
        "compaction",
      );
    });

    it("keeps the earlier instructions when the compaction re-read fails", async () => {
      const warnings: unknown[] = [];
      const logger = {
        debug() {},
        info() {},
        warn: (_message: string, context?: unknown) => warnings.push(context),
        error() {},
        child: () => logger,
      };
      agentsFile.content = "Project rule.";
      let failReads = false;
      const port = agentsPort();
      runtime = createRuntime(
        {
          now,
          skillPort,
          logger: logger as never,
          contextSourcePort: {
            ...port,
            async resolveContextSources(input, options) {
              if (failReads) throw new Error("disk busy");
              return port.resolveContextSources(input, options);
            },
          },
        },
        config,
      );
      await runtime.executeTurn("first");
      failReads = true;
      agentsFile.content = "Rule changed during the session.";
      const compacted = await compact(runtime, CompactTrigger.Manual);
      expect(compacted.outcome).toBe("compacted");
      expect(warnings).toContainEqual(
        expect.objectContaining({
          event: "context.instructions.reread_failed",
          error: "disk busy",
        }),
      );
      await runtime.executeTurn("after compact");
      const texts = instructionTexts(runtime);
      expect(texts).toHaveLength(1);
      expect(texts[0]).toContain("Project rule.");
      expect(texts[0]).not.toContain("Rule changed during the session.");
      // A compaction with no re-read result does not change the reason of the instruction increment.
      expect((runtime as unknown as AgentRuntimeInternal).instructionRefreshReason).toBeUndefined();
    });

    it("cancels the compaction when it is aborted during the instruction re-read", async () => {
      agentsFile.content = "Project rule.";
      const controller = new AbortController();
      let abortOnRead = false;
      const port = agentsPort();
      runtime = createRuntime(
        {
          now,
          skillPort,
          contextSourcePort: {
            ...port,
            async resolveContextSources(input, options) {
              if (abortOnRead) {
                controller.abort();
                throw new Error("read aborted");
              }
              return port.resolveContextSources(input, options);
            },
          },
        },
        config,
      );
      await runtime.executeTurn("first");
      const before = entries();
      abortOnRead = true;
      agentsFile.content = "Rule changed during the session.";
      await expect(
        (runtime as unknown as AgentRuntimeInternal).compactActiveConversation(
          undefined,
          createRootTraceContext({ sessionId }),
          [],
          { abortSignal: controller.signal, trigger: CompactTrigger.Manual },
        ),
      ).rejects.toThrow();
      // On cancel the re-read content is not adopted, and the history stays as it was before compact.
      expect(entries()).toEqual(before);
      expect(
        (
          runtime as unknown as AgentRuntimeInternal
        ).latestContextBuildResult?.metaUserAttachments.find(
          (item) => item.source === "context_prefix",
        )?.content,
      ).toContain("Project rule.");
    });

    it("re-reads instruction files at the end of a compaction", async () => {
      const files = await announceOldIndexThenChangeDisk();
      agentsFile.content = "Rule changed during the session.";
      const compacted = await compact(runtime, CompactTrigger.Manual);
      expect(compacted.outcome).toBe("compacted");
      // Reason for the fix: compaction used to reuse the content from when the runtime started; now it re-reads at the end, and the new content enters the new window.
      const readState = (runtime as unknown as AgentRuntimeInternal).readFileState.get(
        createReadFileStatePathKey(indexPath),
      );
      expect(readState?.content).toBe(newIndex);
      await runtime.executeTurn("after compact");
      const texts = instructionTexts(runtime);
      expect(texts).toHaveLength(1);
      expect(texts[0]).toContain("Rule changed during the session.");
      expect(texts[0]).toContain(newIndex);
      expect(texts[0]).not.toContain(oldIndex);
      expect(files.readRequests.filter((request) => request.path === indexPath)).toHaveLength(2);
    });

    it("places only a full block before the summary, and only when the kept tail has no full block", () => {
      runtime = createRuntime({ now, skillPort, contextSourcePort: instructionsPort() }, config);
      const internal = runtime as unknown as AgentRuntimeInternal;
      const built = (content: string, body: string) =>
        ({
          sections: [],
          metaUserAttachments: [
            {
              source: "context_prefix",
              content,
              files: [{ path: "/workspace/AGENTS.md", type: projectType, body }],
            },
          ],
        }) as never;
      internal.latestContextBuildResult = built("held full", "Project rule.");
      const reread = built("re-read full", "Rule changed during the session.");
      const oldFull = systemReminderAttachmentEntry(
        "context_prefix",
        `Preamble\n\nContents of /workspace/AGENTS.md (${projectType}):\n\nOld rule.`,
      );
      const done = { message: { role: "assistant" as const, content: "Done." } };
      const leadingInstructions = (
        kept: Parameters<typeof buildCompactLeadingAnnouncements>[1],
        source?: Parameters<typeof buildCompactLeadingAnnouncements>[3],
      ) =>
        buildCompactLeadingAnnouncements(internal, kept, undefined, source)
          .filter((entry) => entry.metadata.source === "context_prefix")
          .map((entry) => entry.content);
      // The kept segment has a full block: nothing is placed before the summary, and a content change is appended as an increment by the next request.
      // Reason for the fix: the increment used to be placed before the summary, so it came before the kept segment's old announcement, and the next request appended it once more.
      expect(leadingInstructions([oldFull, done], reread)).toEqual([]);
      // The kept segment has only an increment: an increment does not count as a baseline, so the full block of the re-read content is placed.
      const keptDelta = {
        ...systemReminderAttachmentEntry("context_prefix", "delta"),
        metadata: {
          source: "context_prefix" as const,
          instructions: {
            files: [{ path: "/workspace/AGENTS.md", type: projectType, hash: "h" }],
            reason: "session_start" as const,
          },
        },
      };
      expect(leadingInstructions([keptDelta, done], reread)).toEqual(["re-read full"]);
      // The kept segment has no instruction announcement: place the full block; when there is no re-read result use the content the runtime holds.
      expect(leadingInstructions([done], reread)).toEqual(["re-read full"]);
      expect(leadingInstructions([done])).toEqual(["held full"]);
    });

    it("uses the reason held by the runtime for request deltas", () => {
      runtime = createRuntime({ now, skillPort, contextSourcePort: instructionsPort() }, config);
      const internal = runtime as unknown as AgentRuntimeInternal;
      internal.latestContextBuildResult = {
        sections: [],
        metaUserAttachments: [
          {
            source: "context_prefix",
            content: "full",
            files: [createInstructionFile("/workspace/AGENTS.md", projectType, "Project rule.")],
          },
        ],
      } as never;
      const history = [
        systemReminderAttachmentEntry(
          "context_prefix",
          `Preamble\n\nContents of /workspace/AGENTS.md (${projectType}):\n\nOld rule.`,
        ),
      ];
      const delta = () =>
        buildRequestAnnouncements(internal, history).find(
          (entry) => entry.metadata.source === "context_prefix",
        );
      expect(delta()?.content).toBe(
        `${resumedChange}\n\nContents of /workspace/AGENTS.md (${projectType}):\n\nProject rule.`,
      );
      internal.instructionRefreshReason = "compaction";
      expect(delta()?.content).toBe(
        `Instruction files were re-read after the conversation was compacted; these differ from their earlier copies — each replaces its earlier copy, and the instructions preamble above still applies:\n\nContents of /workspace/AGENTS.md (${projectType}):\n\nProject rule.`,
      );
      expect(delta()?.metadata).toMatchObject({ instructions: { reason: "compaction" } });
      // The same body with a changed type (the same path going from user-level to project-level) also counts as a change.
      const retyped = [
        systemReminderAttachmentEntry(
          "context_prefix",
          `Preamble\n\nContents of /workspace/AGENTS.md (user's private global instructions for all projects):\n\nProject rule.`,
        ),
      ];
      expect(
        buildRequestAnnouncements(internal, retyped).filter(
          (entry) => entry.metadata.source === "context_prefix",
        ),
      ).toHaveLength(1);
    });

    // Reason for the optimization: held files change only on a read, and sha256 used to be recomputed for every file before every request.
    it("hashes the held files once when they are built, and compares stored hashes on requests", () => {
      const rule = "\n\nProject rule.\n\n";
      const built = createContextBuilder({
        workingDirectory: "/workspace",
        envInfo: config.envInfo!,
        userInstructions: {
          filePath: "/workspace/AGENTS.md",
          fileName: "AGENTS.md",
          content: rule,
          bytesRead: rule.length,
          sizeBytes: rule.length,
          truncated: false,
        },
      }).build();
      const [file] =
        built.metaUserAttachments.find((item) => item.source === "context_prefix")?.files ?? [];
      // Leading and trailing whitespace is removed at build time and the hash is computed.
      expect(file).toEqual({
        path: "/workspace/AGENTS.md",
        type: projectType,
        body: "Project rule.",
        hash: createHash("sha256").update("Project rule.").digest("hex"),
      });

      // At request time only the stored hashes are compared: if a held file's hash equals the history record it is not announced, and it is not recomputed from the body.
      runtime = createRuntime({ now, skillPort, contextSourcePort: instructionsPort() }, config);
      const internal = runtime as unknown as AgentRuntimeInternal;
      const held = { ...file!, hash: "stored-hash" };
      internal.latestContextBuildResult = {
        sections: [],
        metaUserAttachments: [{ source: "context_prefix", content: "full", files: [held] }],
      } as never;
      const history = [
        {
          ...systemReminderAttachmentEntry("context_prefix", "full"),
          metadata: {
            source: "context_prefix" as const,
            instructions: { files: [{ path: held.path, type: held.type, hash: "stored-hash" }] },
          },
        },
      ];
      expect(
        buildRequestAnnouncements(internal, history).filter(
          (entry) => entry.metadata.source === "context_prefix",
        ),
      ).toEqual([]);
    });

    it("adopts the re-read only when the compaction commits", async () => {
      let failCommit = true;
      Object.assign(store, {
        async commitMessageBundle(bundle: { messages: { info: never; parts: never[] }[] }) {
          if (failCommit) throw new Error("disk full");
          for (const message of bundle.messages) {
            store.savedMessages.push(message.info);
            store.savedParts.push(...message.parts);
          }
        },
      });
      agentsFile.content = "Project rule.";
      runtime = createRuntime({ now, skillPort, contextSourcePort: agentsPort() }, config);
      const internal = runtime as unknown as AgentRuntimeInternal;
      const held = () =>
        internal.latestContextBuildResult?.metaUserAttachments.find(
          (item) => item.source === "context_prefix",
        )?.content;
      await runtime.executeTurn("first");
      await runtime.executeTurn("second");
      agentsFile.content = "Rule changed during the session.";
      await expect(compact(runtime, CompactTrigger.Reactive)).rejects.toThrow("disk full");
      // Reason for the fix: the re-read result used to be handed to the runtime before being stored; after a store write failure the runtime already held the new content,
      // and the next request announced it with session_start as the reason. Now on a write failure both the content and the reason stay unchanged.
      expect(held()).toContain("Project rule.");
      expect(held()).not.toContain("Rule changed during the session.");
      expect(internal.instructionRefreshReason).toBeUndefined();

      failCommit = false;
      await compact(runtime, CompactTrigger.Reactive);
      expect(held()).toContain("Rule changed during the session.");
      expect(internal.instructionRefreshReason).toBe("compaction");
      await runtime.executeTurn("after compact");
      // The kept segment has no full block: the full block of the re-read content is placed before the summary, and later requests no longer append an increment.
      const texts = instructionTexts(runtime);
      expect(texts).toHaveLength(1);
      expect(texts[0]).toContain("Rule changed during the session.");
    });

    it("announces a change found when the same runtime resumes with the session-start reason", async () => {
      agentsFile.content = "Project rule.";
      runtime = createRuntime({ now, skillPort, contextSourcePort: agentsPort() }, config);
      const internal = runtime as unknown as AgentRuntimeInternal;
      await runtime.executeTurn("first");
      await runtime.executeTurn("second");
      agentsFile.content = "Rule changed before the compaction.";
      await compact(runtime, CompactTrigger.Reactive);
      expect(internal.instructionRefreshReason).toBe("compaction");

      // When the same runtime is restored again (bootstrap reuses the runtime), the files re-read at startup are what this restore read,
      // and not what the compaction re-read.
      agentsFile.content = "Rule changed before the resume.";
      await runtime.resumeFromStore();
      expect(internal.instructionRefreshReason).toBeUndefined();
      await runtime.executeTurn("after resume");
      const latest = instructionTexts(runtime).at(-1);
      expect(latest).toContain("Rule changed before the resume.");
      expect(latest?.startsWith(resumedChange)).toBe(true);
    });
  });

  it.each([CompactTrigger.Reactive, CompactTrigger.Manual])(
    "lays out the post-compact context in announcement order after compact=%s",
    async (trigger) => {
      runtime = createRuntime({ now, skillPort, contextSourcePort: instructionsPort() }, config);
      await runtime.executeTurn("first");
      await runtime.executeTurn("second");
      const compacted = await compact(runtime, trigger);
      expect(compacted.outcome).toBe("compacted");
      const layout = (value: ReturnType<typeof createTestAgentRuntime>) =>
        (value as unknown as AgentRuntimeInternal).messageHistory
          .toRuntimeEntries()
          .filter((entry) => entry.kind === "attachment" || entry.message.role !== "system")
          .map((entry) =>
            entry.kind === "attachment"
              ? entry.metadata.source
              : String(entry.message.content).startsWith("This session is being continued")
                ? "summary"
                : entry.message.role,
          );
      const live = layout(runtime);
      const summaryIndex = live.indexOf("summary");
      const tail = live.slice(summaryIndex + 1);
      // When the kept segment is non-empty, the pre-request announcements are placed before the summary, and do not repeat the sources the kept segment already has.
      const leading = live.slice(0, summaryIndex);
      const requestSources = ["context_prefix", "session_context", "date"];
      if (trigger === CompactTrigger.Reactive) {
        expect(leading).toEqual(requestSources.filter((source) => !tail.includes(source)));
      } else {
        expect(leading).toEqual([]);
      }
      // The end of the compaction attachments: agent listing -> skill list -> environment -> model.
      // compaction must produce the skill list, otherwise the first request after compact cannot see the skill roster.
      expect(tail.slice(-4)).toEqual([
        "agent_listing_delta",
        "skills_listing",
        "environment",
        "model",
      ]);
      for (const source of ["skills_listing", "environment", "model"]) {
        expect(tail.filter((item) => item === source)).toHaveLength(1);
      }

      // The storage order is consistent with live: the announcements are written before the summary and declared by the summary's compaction part.
      const summaryRow = store.savedMessages.findIndex(
        (message) => message.semantics?.kind === "compact_summary",
      );
      const declared =
        store.savedParts.find((part) => part.type === "compaction" && part.compactBoundary)
          ?.metadata?.compactLeadingMessageIds ?? [];
      expect(declared).toHaveLength(leading.length);
      expect(
        store.savedMessages
          .slice(summaryRow - declared.length, summaryRow)
          .map((message) => message.id),
      ).toEqual(declared);

      // Cold restore gets the same layout.
      const { cold } = await coldRuntimeWith();
      expect(layout(cold)).toEqual(live);
    },
  );

  it("does not place a date before the summary when the kept tail already has one", () => {
    // When the kept segment already has an announcement of the date type (even if expired), no date is placed before the summary;
    // later requests take the old date in the kept segment as the baseline, and announce the date change once at the end.
    runtime = createRuntime(
      { now: () => new Date(2026, 9, 15, 0, 10), skillPort, contextSourcePort: instructionsPort() },
      config,
    );
    const internal = runtime as unknown as AgentRuntimeInternal;
    const kept = [
      { message: { role: "assistant" as const, content: "Working on it." } },
      systemReminderAttachmentEntry("date", "Today's date is 2026-10-14."),
      { message: { role: "assistant" as const, content: "Done." } },
    ];
    const leading = buildCompactLeadingAnnouncements(internal, kept);
    expect(leading.map((entry) => entry.metadata.source)).not.toContain("date");
    // Ordinary pre-request announcements are not affected: the same history still announces the date change.
    expect(
      buildRequestAnnouncements(internal, kept).map((entry) => entry.metadata.source),
    ).toContain("date");
  });

  it("does not invent environment or model notices after compact when history has none", () => {
    // Restate only the announcements the pre-compact history really has; when the history has none, the next request's collection adds them.
    runtime = createRuntime({ now, skillPort, contextSourcePort: instructionsPort() }, config);
    const internal = runtime as unknown as AgentRuntimeInternal;
    internal.latestContextBuildResult = {
      sections: [{ source: "env_info" }],
    } as never;
    const restated = restateContextAfterCompact(
      internal,
      [{ message: { role: "user", content: "legacy history" }, metadata: { source: "real_user" } }],
      [],
    );
    expect(restated).toEqual([]);
  });

  it("commits announcements, summary and attachments in one store transaction", async () => {
    const bundles: { messages: { info: { id: string }; parts: unknown[] }[] }[] = [];
    const saveMessage = vi.spyOn(store, "saveMessage");
    Object.assign(store, {
      async commitMessageBundle(bundle: (typeof bundles)[number]) {
        bundles.push(structuredClone(bundle));
        for (const message of bundle.messages) {
          store.savedMessages.push(message.info);
          store.savedParts.push(...message.parts);
        }
      },
    });
    runtime = createRuntime({ now, skillPort, contextSourcePort: instructionsPort() }, config);
    await runtime.executeTurn("first");
    await runtime.executeTurn("second");
    const savedBefore = saveMessage.mock.calls.length;
    const compacted = await compact(runtime, CompactTrigger.Reactive);
    expect(compacted.outcome).toBe("compacted");
    expect(bundles).toHaveLength(1);
    const bundleIds = bundles[0]!.messages.map((message) => message.info.id);
    const committed = new Set(bundleIds);
    // The whole group of records goes only through the transaction entry, and is no longer written one by one.
    expect(
      saveMessage.mock.calls.slice(savedBefore).filter(([info]) => committed.has(info.id)),
    ).toEqual([]);
    const summaryIndex = bundles[0]!.messages.findIndex((message) =>
      message.parts.some((part) => (part as { type?: string }).type === "compaction"),
    );
    const declared = (
      bundles[0]!.messages[summaryIndex]!.parts.find(
        (part) => (part as { type?: string }).type === "compaction",
      ) as { metadata?: { compactLeadingMessageIds?: string[] } }
    ).metadata?.compactLeadingMessageIds;
    expect(declared?.length).toBeGreaterThan(0);
    expect(bundleIds.slice(0, summaryIndex)).toEqual(declared);
    expect(bundleIds.length).toBeGreaterThan(summaryIndex + 1);
  });

  it.each([CompactTrigger.Reactive, CompactTrigger.Manual])(
    "re-reads Git for the session context re-announced after compact=%s",
    async (trigger) => {
      const resolveGitContext = vi.fn(async () => ({
        ...config.envInfo!,
        gitBranch: "after-compact",
      }));
      runtime = createRuntime(
        { now, skillPort, contextSourcePort: { ...instructionsPort(), resolveGitContext } },
        config,
      );
      await runtime.executeTurn("first");
      await runtime.executeTurn("second");
      expect(resolveGitContext).not.toHaveBeenCalled();
      await compact(runtime, trigger);
      await runtime.executeTurn("after compact");
      // When the history has no session_context, git is read again, and the post-compact snapshot is the latest.
      expect(resolveGitContext).toHaveBeenCalledTimes(1);
      const gitContext = contextEntries(runtime).filter(
        (entry) => entry.metadata.source === "session_context",
      );
      expect(gitContext).toHaveLength(1);
      expect(gitContext[0]!.content).toContain("after-compact");
      expect(gitContext[0]!.content).not.toContain("original");
      // Only the session context is refreshed; the system prefix contains no Git facts, and its bytes do not change.
      const prefix = (request: ModelRequest) =>
        request.messages.slice(
          0,
          request.messages.findIndex((message) => message.role !== "system"),
        );
      expect(prefix(requests.at(-1)!)).toEqual(prefix(requests[0]!));
    },
  );

  it("keeps the re-read Git only inside the compacted history, so a failed compaction leaves none", async () => {
    const resolveGitContext = vi.fn(async () => ({
      ...config.envInfo!,
      gitBranch: "after-compact",
    }));
    let failCommit = true;
    Object.assign(store, {
      async commitMessageBundle(bundle: { messages: { info: never; parts: never[] }[] }) {
        if (failCommit) throw new Error("disk full");
        for (const message of bundle.messages) {
          store.savedMessages.push(message.info);
          store.savedParts.push(...message.parts);
        }
      },
    });
    runtime = createRuntime(
      { now, skillPort, contextSourcePort: { ...instructionsPort(), resolveGitContext } },
      config,
    );
    await runtime.executeTurn("first");
    await runtime.executeTurn("second");
    const internal = runtime as unknown as {
      config: { envInfo?: { gitBranch?: string } };
      contextSourceSnapshot?: { envInfo: { gitBranch?: string } };
    };
    const announcedGit = () =>
      contextEntries(runtime)
        .filter((entry) => entry.metadata.source === "session_context")
        .map((entry) => entry.content);
    await expect(compact(runtime, CompactTrigger.Reactive)).rejects.toThrow("disk full");
    // Store write failure: the history is not replaced and is still the original announcement; the runtime has no new Git facts.
    expect(resolveGitContext).toHaveBeenCalledTimes(1);
    expect(announcedGit()).toEqual([expect.stringContaining("original")]);
    expect(internal.contextSourceSnapshot?.envInfo.gitBranch).toBe("original");
    expect(internal.config.envInfo?.gitBranch).toBe("original");

    failCommit = false;
    await compact(runtime, CompactTrigger.Reactive);
    expect(announcedGit()).toEqual([expect.stringContaining("after-compact")]);
    // The new Git exists only in the post-compact announcement; the session snapshot keeps the session start value.
    expect(internal.contextSourceSnapshot?.envInfo.gitBranch).toBe("original");
    expect(internal.config.envInfo?.gitBranch).toBe("original");
  });

  describe("Git session context decided once per window, only by history", () => {
    const nonRepository = { ...config.envInfo!, isGitRepository: false, gitStatus: "not_repo" };
    const repositories = new Set<string>();
    const resolveGitContext = vi.fn(
      async ({ workingDirectory }: Pick<ContextSourceRequest, "workingDirectory">) =>
        repositories.has(workingDirectory)
          ? { ...config.envInfo!, gitBranch: `repo:${workingDirectory}` }
          : { isGitRepository: false, gitStatus: "not_repo" as const },
    );
    const resolveEnvironment = vi.fn(
      async ({ workingDirectory }: Pick<ContextSourceRequest, "workingDirectory">) => ({
        ...config.envInfo!,
        cwd: workingDirectory,
        isGitRepository: repositories.has(workingDirectory),
      }),
    );
    const portStartingIn = (
      envInfo: NonNullable<AgentRuntimeConfig["envInfo"]>,
    ): ContextSourcePort => ({
      ...instructionsPort(),
      async resolveContextSources() {
        return { workingDirectory: "/workspace", envInfo, diagnostics: [] };
      },
      resolveEnvironment,
      resolveGitContext,
    });
    const announcedGit = (value = runtime) =>
      contextEntries(value)
        .filter((entry) => entry.metadata.source === "session_context")
        .map((entry) => entry.content);
    const environments = (value: ReturnType<typeof createTestAgentRuntime>) =>
      contextEntries(value)
        .filter((entry) => entry.metadata.source === "environment")
        .map((entry) => entry.content);
    const cd = (value: ReturnType<typeof createTestAgentRuntime>, directory: string) => {
      (value as unknown as AgentRuntimeInternal).workingDirectory = directory;
    };

    beforeEach(() => {
      repositories.clear();
      resolveGitContext.mockClear();
      resolveEnvironment.mockClear();
    });

    it("decides once per window: a non-repository start reads nothing later, also after moving into a repository", async () => {
      runtime = createRuntime({ now, contextSourcePort: portStartingIn(nonRepository) }, config);
      await runtime.executeTurn("first");
      await runtime.executeTurn("second");
      await runtime.executeTurn("third");
      // Reason for the fix: the start snapshot comes from a file system lookup, and "not a repository" is a definite conclusion; it used to not be remembered, and the second request
      // had to check again. Now the first request uses the snapshot and remembers the directory, and the same directory is no longer checked afterwards.
      expect(resolveGitContext).not.toHaveBeenCalled();
      expect(announcedGit()).toEqual([]);

      repositories.add("/workspace/repo");
      cd(runtime, "/workspace/repo");
      await runtime.executeTurn("fourth");
      await runtime.executeTurn("fifth");
      // This window already decided at the first request (no Git), and entering a repository is no longer read; the environment announcement still reports the new directory.
      expect(resolveGitContext).not.toHaveBeenCalled();
      expect(announcedGit()).toEqual([]);
      expect(environments(runtime).at(-1)).toContain("Is a git repository: true (was false)");

      await compact(runtime, CompactTrigger.Manual);
      await runtime.executeTurn("next window");
      // compaction starts a new window, and the new window's first request reads by the current directory.
      expect(resolveGitContext).toHaveBeenCalledTimes(1);
      expect(announcedGit()).toEqual([expect.stringContaining("repo:/workspace/repo")]);
    });

    it("reads Git again in a new window and remembers a directory that is not a repository", async () => {
      runtime = createRuntime({ now, contextSourcePort: portStartingIn(config.envInfo!) }, config);
      await runtime.executeTurn("first");
      expect(announcedGit()).toEqual([expect.stringContaining("original")]);

      await compact(runtime, CompactTrigger.Manual);
      cd(runtime, "/scratch");
      await runtime.executeTurn("outside repository");
      await runtime.executeTurn("still outside");
      // compaction deleted the old announcement; the new window's first request checks once, and a non-repository directory is remembered.
      expect(resolveGitContext).toHaveBeenCalledTimes(1);
      expect(announcedGit()).toEqual([]);

      await compact(runtime, CompactTrigger.Manual);
      await runtime.executeTurn("outside again");
      // A remembered directory is no longer checked in later windows either.
      expect(resolveGitContext).toHaveBeenCalledTimes(1);

      repositories.add("/workspace");
      cd(runtime, "/workspace");
      await runtime.executeTurn("back in repository");
      expect(resolveGitContext).toHaveBeenCalledTimes(1);
      expect(announcedGit()).toEqual([]);

      await compact(runtime, CompactTrigger.Manual);
      await runtime.executeTurn("repository window");
      expect(resolveGitContext).toHaveBeenCalledTimes(2);
      expect(announcedGit()).toEqual([expect.stringContaining("repo:/workspace")]);
    });

    it("lets a compaction that keeps a tail decide again although the tail holds a date announcement", async () => {
      let today = new Date(2026, 9, 14, 12);
      runtime = createRuntime(
        { now: () => today, contextSourcePort: portStartingIn(nonRepository) },
        { ...config, compact: { enabled: true } },
      );
      await runtime.executeTurn("first");
      await runtime.executeTurn("second");
      repositories.add("/workspace/repo");
      cd(runtime, "/workspace/repo");
      today = new Date(2026, 9, 15, 12);
      // The third input's pre-request announcement (a date change) is written to the history first, then the model reports the context exceeded, triggering reactive compaction.
      // The kept segment is what follows the last assistant, and carries this date change announcement.
      respond.mockRejectedValueOnce(
        Object.assign(new Error("provider context window exceeded"), {
          code: ModelErrorCode.ModelContextExceeded,
        }),
      );
      await runtime.executeTurn("third");

      // date only means decided before the request; compaction decides again for the compressed history, still reading by the current directory.
      expect(
        contextEntries(runtime)
          .filter((entry) => entry.metadata.source === "date")
          .map((entry) => entry.content),
      ).toEqual([expect.stringContaining("The date has changed")]);
      expect(resolveGitContext).toHaveBeenCalledTimes(1);
      expect(announcedGit()).toEqual([expect.stringContaining("repo:/workspace/repo")]);
    });

    it("continues the restored window after a cold resume: membership is re-read for the environment, Git waits for the next window", async () => {
      runtime = createRuntime({ now, contextSourcePort: portStartingIn(nonRepository) }, config);
      await runtime.executeTurn("first");
      expect(announcedGit()).toEqual([]);

      // git init in the middle of a session: the live runtime no longer checks, and both the environment and Git stay unchanged.
      repositories.add("/workspace");
      await runtime.executeTurn("live after git init");
      expect(resolveEnvironment).not.toHaveBeenCalled();
      expect(resolveGitContext).not.toHaveBeenCalled();
      expect(environments(runtime)).toHaveLength(1);

      const coldStore = createRecordingMessageStore();
      await coldStore.createSession(await store.getSession(sessionId));
      coldStore.savedMessages.push(...structuredClone(store.savedMessages));
      coldStore.savedParts.push(...structuredClone(store.savedParts));
      const cold = createRuntime(
        { now, contextSourcePort: portStartingIn(nonRepository), sessionStore: coldStore as never },
        config,
      );
      await cold.resumeFromStore();
      await cold.executeTurn("after resume");
      await cold.executeTurn("again");
      // Reason for the fix: a non-repository window has no Git announcement, and "not a repository" used to be remembered only in runtime memory; the new
      // runtime after cold restore did not have that memory, read Git again and announced it, while the environment announcement still wrote "Is a git repository: false".
      // Now the restored window follows the history and does not read Git; the new runtime re-reads only once whether it is a repository, and reports the change in the environment announcement.
      expect(resolveGitContext).not.toHaveBeenCalled();
      expect(announcedGit(cold)).toEqual([]);
      expect(resolveEnvironment).toHaveBeenCalledTimes(1);
      expect(environments(cold).slice(1)).toEqual([
        "# Environment update\n - Is a git repository: true (was false)",
      ]);

      await compact(cold, CompactTrigger.Manual);
      await cold.executeTurn("next window");
      expect(resolveGitContext).toHaveBeenCalledTimes(1);
      expect(announcedGit(cold)).toEqual([expect.stringContaining("repo:/workspace")]);
    });

    it("does not use a resumed session's stored snapshot as the prefetch when the restored window has not decided", async () => {
      runtime = createRuntime({ now, contextSourcePort: portStartingIn(nonRepository) }, config);
      await runtime.executeTurn("first");
      repositories.add("/workspace");
      // The restored history has not yet made a decision (no date announcement, for example history written by an old version).
      const coldStore = createRecordingMessageStore();
      await coldStore.createSession(await store.getSession(sessionId));
      const undecided = store.savedMessages.filter(
        (message) => runtimeSourceOf(message) !== "date",
      );
      const kept = new Set(undecided.map((message) => message.id));
      coldStore.savedMessages.push(...structuredClone(undecided));
      coldStore.savedParts.push(
        ...structuredClone(store.savedParts.filter((part) => kept.has(part.messageID))),
      );
      const cold = createRuntime(
        { now, contextSourcePort: portStartingIn(nonRepository), sessionStore: coldStore as never },
        config,
      );
      await cold.resumeFromStore();
      await cold.executeTurn("after resume");
      // The snapshot in storage was not just read and cannot be treated as a prefetch; the first request after restore reads Git once.
      expect(resolveGitContext).toHaveBeenCalledTimes(1);
      expect(announcedGit(cold)).toEqual([expect.stringContaining("repo:/workspace")]);
      expect(environments(cold).at(-1)).toBe(
        "# Environment update\n - Is a git repository: true (was false)",
      );
    });
  });

  it("appends changed cwd once and keeps the initial Git snapshot", async () => {
    runtime = createRuntime({ now }, config);
    await runtime.executeTurn("first");
    (runtime as unknown as AgentRuntimeInternal).workingDirectory = "/workspace/subdir";
    await runtime.executeTurn("second");
    await runtime.executeTurn("third");
    const all = contextEntries(runtime);
    const environments = all.filter((entry) => entry.metadata?.source === "environment");
    expect(environments).toHaveLength(2);
    expect(environments[1]).toMatchObject({
      content:
        "# Environment update\n - Primary working directory: /workspace/subdir (was /workspace)",
    });
    expect(all.filter((entry) => entry.metadata?.source === "session_context")).toHaveLength(1);
    expect(requests[1]?.messages.map(({ role, content }) => ({ role, content }))).toEqual(
      requests[2]?.messages.slice(0, -2).map(({ role, content }) => ({ role, content })),
    );
  });

  it("lists additional working directories and announces only their change after cold resume", async () => {
    const environmentEntries = (value: ReturnType<typeof createTestAgentRuntime>) =>
      contextEntries(value).filter((entry) => entry.metadata?.source === "environment");
    runtime = createRuntime(
      { now },
      { ...config, additionalDirectories: ["/work/backend", "C:\\work\\shared folder"] },
    );
    await runtime.executeTurn("first");
    const [full] = environmentEntries(runtime);

    // The directory does not change within a running instance; cold restore compares the most recent announcement against the new run config, appends only an increment, and does not rewrite the original block.
    const cold = createRuntime(
      { now },
      { ...config, additionalDirectories: ["/work/backend", "/work/docs"] },
    );
    await cold.resumeFromStore();
    await cold.executeTurn("resumed");
    const environments = environmentEntries(cold);
    expect(environments).toHaveLength(2);
    expect(environments[0]).toEqual(full);
    expect(environments[1]).toMatchObject({
      content:
        "# Environment update\n - Additional working directories added:\n  - /work/docs\n - Additional working directories removed:\n  - C:\\work\\shared folder",
      metadata: {
        environment: {
          full: false,
          snapshot: { additionalWorkingDirectories: ["/work/backend", "/work/docs"] },
        },
      },
    });
    const visible = (request: ModelRequest) =>
      request.messages.map(({ role, content }) => ({ role, content }));
    expect(visible(requests.at(-1)!).slice(0, requests[0]!.messages.length)).toEqual(
      visible(requests[0]!),
    );
  });

  it("announces the Spark Desktop part and the Gen UI directory in the environment, not in the system prompt", async () => {
    const environmentEntries = (value: ReturnType<typeof createTestAgentRuntime>) =>
      contextEntries(value).filter((entry) => entry.metadata?.source === "environment");
    const desktopConfig = (genUiOutputRoot: string): Partial<AgentRuntimeConfig> => ({
      ...config,
      presentationSurface: "forge_desktop",
      genUiOutputRoot,
    });
    const directoryOf = (value: ReturnType<typeof createTestAgentRuntime>) =>
      resolveGenUiOutputDirectory(value as unknown as AgentRuntimeInternal)!;
    const noLongerDesktop =
      "The Spark Desktop Context above no longer applies: this session is not shown in Spark Desktop.";
    // Without MCS: the environment announcement stays on the user side, and the system message has only the prefix.
    const system = (request: ModelRequest) =>
      request.messages.filter((message) => message.role === "system");
    runtime = createRuntime(
      { now, fileSystemPort: new MemoryFileSystem({}) as never },
      desktopConfig("/data/visualizations"),
      { mcs: false },
    );
    await runtime.executeTurn("first");
    const directory = directoryOf(runtime);
    // Reason for the fix: the Desktop section and directory used to be written in system; system is frozen by the prompt snapshot, so after a fork the child session kept sending the parent session's directory,
    // and when the gray release flipped or a terminal restore happened it kept sending the old Desktop section. Now both are sent with the environment announcement.
    const systemText = JSON.stringify(system(requests[0]!));
    expect(systemText).not.toContain("Spark Desktop Context");
    expect(systemText).not.toContain(directory);
    const [full] = environmentEntries(runtime);
    expect(full!.content).toContain(
      ` - Is a git repository: true\n - Visualization directory for this session: ${directory}\n - Platform: linux`,
    );
    expect(full!.content.endsWith(`\n\n${buildDesktopContextContent(true)}`)).toBe(true);
    expect(full!.metadata).toMatchObject({
      environment: {
        full: true,
        snapshot: { desktopContext: true, visualizationDirectory: directory },
      },
    });

    // Directory change (the fork changed the session id, or the output root directory changed): the form is unchanged, only a directory line is appended, and the system bytes do not change.
    const cold = createRuntime(
      { now, fileSystemPort: new MemoryFileSystem({}) as never },
      desktopConfig("/other/visualizations"),
      { mcs: false },
    );
    await cold.resumeFromStore();
    await cold.executeTurn("resumed");
    const next = directoryOf(cold);
    expect(environmentEntries(cold)).toHaveLength(2);
    expect(environmentEntries(cold)[1]).toMatchObject({
      content: `# Environment update\n - Visualization directory for this session: ${next} (was ${directory})`,
      metadata: { environment: { full: false, snapshot: { visualizationDirectory: next } } },
    });
    expect(system(requests.at(-1)!)).toEqual(system(requests[0]!));

    // The environment metadata from before the upgrade has no Desktop form or directory: add the directory line, and then add the whole Desktop text.
    for (const part of store.savedParts) {
      const environment = (
        part.metadata?.runtimeMessage as { environment?: { snapshot: Record<string, unknown> } }
      )?.environment;
      delete environment?.snapshot.visualizationDirectory;
      delete environment?.snapshot.desktopContext;
    }
    const legacy = createRuntime(
      { now, fileSystemPort: new MemoryFileSystem({}) as never },
      desktopConfig("/other/visualizations"),
      { mcs: false },
    );
    await legacy.resumeFromStore();
    await legacy.executeTurn("after upgrade");
    expect(environmentEntries(legacy).at(-1)!.content).toBe(
      `# Environment update\n - Visualization directory for this session: ${next}\n\n${buildDesktopContextContent(true)}`,
    );

    // Restoring in terminal: append a sentence that the Desktop section no longer applies, and system is still unchanged.
    const terminal = createRuntime(
      { now, fileSystemPort: new MemoryFileSystem({}) as never },
      config,
      { mcs: false },
    );
    await terminal.resumeFromStore();
    await terminal.executeTurn("in the terminal");
    expect(environmentEntries(terminal).at(-1)!.content).toBe(
      `# Environment update\n - Visualization directory for this session: none (was ${next})\n\n${noLongerDesktop}`,
    );
    expect(system(requests.at(-1)!)).toEqual(system(requests[0]!));

    // Still in Desktop, but there is no longer a directory: omit the whole Gen UI section, and no longer inject the unavailable hint or the control description.
    const previous = environmentEntries(legacy).at(-1)!.metadata as {
      environment: { snapshot: EnvironmentSnapshot };
    };
    const { visualizationDirectory: _removed, ...withoutDirectory } = previous.environment.snapshot;
    expect(
      buildEnvironmentAnnouncement(withoutDirectory, previous.environment.snapshot, true)?.content,
    ).toBe(
      `# Environment update\n - Visualization directory for this session: none (was ${next})\n\n${buildDesktopContextContent(false)}`,
    );
    expect(buildDesktopContextContent(false)).not.toMatch(/Interactive views|Gen UI|modelContent/);
    // Only the Desktop section changed: the update is that text itself, with no title.
    const { desktopContext: _desktop, ...terminalSnapshot } = withoutDirectory;
    expect(buildEnvironmentAnnouncement(withoutDirectory, terminalSnapshot, true)?.content).toBe(
      buildDesktopContextContent(false),
    );
  });

  it("refreshes repository membership, deduplicates, and compares the return trip with the latest snapshot", async () => {
    const contextSourcePort = environmentPort();
    runtime = createRuntime({ now, contextSourcePort }, config);
    await runtime.executeTurn("first");
    const initialGit = contextEntries(runtime).find(
      (entry) => entry.metadata?.source === "session_context",
    );
    runtime.setWorkingDirectory("/outside");
    await runtime.executeTurn("leave repo");
    await runtime.executeTurn("same directory");
    const updates = contextEntries(runtime).filter(
      (entry) => entry.metadata?.source === "environment",
    );
    expect(updates).toHaveLength(2);
    expect(updates[1]).toMatchObject({
      content:
        "# Environment update\n - Primary working directory: /outside (was /workspace)\n - Is a git repository: false (was true)",
      metadata: {
        environment: { full: false, snapshot: { cwd: "/outside", isGitRepository: false } },
      },
    });
    expect(contextSourcePort.resolveEnvironment).toHaveBeenCalledTimes(1);
    expect(requests[1]?.messages.at(-1)).toMatchObject({
      role: "system",
      content: updates[1]?.kind === "attachment" ? updates[1].content : "",
    });
    runtime.setWorkingDirectory("/workspace");
    await runtime.executeTurn("return to repo");
    expect(
      contextEntries(runtime)
        .filter((entry) => entry.metadata?.source === "environment")
        .at(-1),
    ).toMatchObject({
      content:
        "# Environment update\n - Primary working directory: /workspace (was /outside)\n - Is a git repository: true (was false)",
    });
    expect(
      contextEntries(runtime).filter((entry) => entry.metadata?.source === "session_context"),
    ).toEqual([initialGit]);
  });

  it("re-reads only repository membership once after a cold resume and announces a change as an update", async () => {
    runtime = createRuntime({ now, contextSourcePort: environmentPort() }, config);
    await runtime.executeTurn("first");
    const environmentsOf = (value: ReturnType<typeof createTestAgentRuntime>) =>
      contextEntries(value)
        .filter((entry) => entry.metadata?.source === "environment")
        .map((entry) => entry.content);
    const gitOf = (value: ReturnType<typeof createTestAgentRuntime>) =>
      contextEntries(value).filter((entry) => entry.metadata?.source === "session_context");

    // Whether it is a repository did not change: the new runtime reads once, and no announcement is appended.
    const unchanged = environmentPort();
    const { cold: same } = await coldRuntimeWith(skillPort, config, {
      contextSourcePort: unchanged,
    });
    await same.executeTurn("resumed");
    await same.executeTurn("again");
    expect(unchanged.resolveEnvironment).toHaveBeenCalledTimes(1);
    expect(environmentsOf(same)).toEqual(environmentsOf(runtime));

    // .git has been deleted: take only whether it is a repository, the platform and system version follow the history, and no full block is produced; the Git announcement follows the history.
    const changed = environmentPort();
    changed.resolveEnvironment.mockImplementation(async ({ workingDirectory }) => ({
      ...config.envInfo!,
      cwd: workingDirectory,
      platform: "darwin",
      osVersion: "Darwin",
      isGitRepository: false,
    }));
    const { cold } = await coldRuntimeWith(skillPort, config, { contextSourcePort: changed });
    await cold.executeTurn("resumed");
    await cold.executeTurn("again");
    expect(changed.resolveEnvironment).toHaveBeenCalledTimes(1);
    expect(environmentsOf(cold)).toEqual([
      ...environmentsOf(runtime),
      "# Environment update\n - Is a git repository: false (was true)",
    ]);
    expect(gitOf(cold)).toEqual(gitOf(runtime));
  });

  it("restores environment snapshot metadata and emits a full block when its original block is removed", async () => {
    const contextSourcePort = environmentPort();
    runtime = createRuntime({ now, contextSourcePort }, config);
    await runtime.executeTurn("first");
    runtime.setWorkingDirectory("/outside");
    await runtime.executeTurn("leave repo");
    const cold = createRuntime({ now, contextSourcePort }, config);
    await cold.resumeFromStore();
    cold.setWorkingDirectory("/outside");
    await cold.executeTurn("resume here");
    expect(contextEntries(cold)).toEqual(contextEntries(runtime));
    const internal = cold as unknown as AgentRuntimeInternal;
    internal.messageHistory.replaceMessages(
      internal.messageHistory
        .toRuntimeEntries()
        .filter(
          (entry) =>
            !(
              entry.kind === "attachment" &&
              entry.metadata.source === "environment" &&
              entry.metadata.environment?.full
            ),
        ),
    );
    await cold.executeTurn("after history reduction");
    expect(
      contextEntries(cold)
        .filter((entry) => entry.metadata?.source === "environment")
        .at(-1),
    ).toMatchObject({
      content: expect.stringContaining("# Environment\n"),
      metadata: {
        environment: { full: true, snapshot: { cwd: "/outside", isGitRepository: false } },
      },
    });
  });

  it("announces a shell change as an update, replaces the full block on a platform change and catches up a directory moved during the probe", async () => {
    const contextSourcePort = environmentPort();
    runtime = createRuntime({ now, contextSourcePort }, config);
    await runtime.executeTurn("first");
    contextSourcePort.resolveEnvironment.mockImplementationOnce(async () => {
      runtime.setWorkingDirectory("/latest");
      return { ...config.envInfo!, cwd: "/probed", shell: "fish", isGitRepository: true };
    });
    contextSourcePort.resolveEnvironment.mockImplementationOnce(async ({ workingDirectory }) => ({
      ...config.envInfo!,
      cwd: workingDirectory,
      platform: "darwin",
      isGitRepository: false,
    }));
    const latestEnvironment = () =>
      contextEntries(runtime)
        .filter((entry) => entry.metadata?.source === "environment")
        .at(-1);
    runtime.setWorkingDirectory("/probed");
    await runtime.executeTurn("move during probe");
    // The announcement uses the directory read before the probe and its facts, with no retry; a directory change during the IO is left to the next request.
    // shell, like the directory, appends only the changed line, and no longer resends the whole block.
    expect(latestEnvironment()).toMatchObject({
      content:
        "# Environment update\n - Primary working directory: /probed (was /workspace)\n - Shell: fish (was bash)",
      metadata: {
        environment: { full: false, snapshot: { cwd: "/probed", shell: "fish" } },
      },
    });
    expect(contextSourcePort.resolveEnvironment).toHaveBeenCalledTimes(1);

    await runtime.executeTurn("next");
    expect(latestEnvironment()).toMatchObject({
      content: expect.stringContaining("# Environment\n"),
      metadata: {
        environment: {
          full: true,
          snapshot: { cwd: "/latest", platform: "darwin", isGitRepository: false },
        },
      },
    });
    expect(contextSourcePort.resolveEnvironment).toHaveBeenCalledTimes(2);
  });

  describe("CMD rule in the environment notice", () => {
    // The English translation of a Chinese rule verified by experiment; changing the words requires re-verification.
    const cmdRule =
      "Bash tool commands are parsed by cmd.exe. Do not use Unix commands such as ls, cat, head, tail, grep, or wc; prefer the dedicated file tools for listing directories and reading files, and use dir, type, or findstr when you need a shell command.";
    const cmdSelection = {
      dialect: "cmd",
      display: { name: "cmd.exe" },
      id: "auto:cmd",
      path: "C:\\Windows\\System32\\cmd.exe",
      source: "auto-detected",
    } as const;
    const windows: EnvironmentSnapshot = {
      cwd: "C:\\work",
      platform: "win32",
      shell: "cmd.exe",
      osVersion: "Windows 11",
      isGitRepository: true,
      additionalWorkingDirectories: [],
    };
    const environmentNotices = (value: ReturnType<typeof createTestAgentRuntime>) =>
      contextEntries(value).filter((entry) => entry.metadata?.source === "environment");

    it("puts the rule in the Shell bullet of the first notice of a CMD session", async () => {
      runtime = createRuntime(
        { now, contextSourcePort: environmentPort() },
        { ...config, bashShellSelection: cmdSelection },
      );
      await runtime.executeTurn("first");
      const [notice] = environmentNotices(runtime);
      // The rule is only inside the parentheses of the Shell line, with no other paragraph before the title; with no old value, was is not written.
      expect(notice?.content).toMatch(/^# Environment\n/);
      expect(notice?.content).toContain(`\n - Shell: cmd.exe (${cmdRule})\n`);
      expect(notice?.content.split(cmdRule)).toHaveLength(2);
      // A shell that is not cmd.exe carries no rule.
      expect(
        buildEnvironmentAnnouncement({ ...windows, shell: "Git Bash" }, undefined, false)?.content,
      ).toContain("\n - Shell: Git Bash\n");
    });

    it("puts the rule in the Shell bullet when an update changes to cmd.exe and only writes was otherwise", () => {
      // An old session announced the system shell or CMD, and at the next cold restore when it changes to cmd.exe the rule is added.
      for (const old of ["system shell", "CMD", "Git Bash"]) {
        expect(
          buildEnvironmentAnnouncement(windows, { ...windows, shell: old }, true)?.content,
        ).toBe(`# Environment update\n - Shell: cmd.exe (was ${old}; ${cmdRule})`);
      }
      // An old Windows session's Shell may be empty: the parentheses contain only the rule.
      expect(buildEnvironmentAnnouncement(windows, { ...windows, shell: "" }, true)?.content).toBe(
        `# Environment update\n - Shell: cmd.exe (${cmdRule})`,
      );
      // Leaving cmd.exe writes only a mechanical was.
      expect(
        buildEnvironmentAnnouncement({ ...windows, shell: "Git Bash" }, windows, true)?.content,
      ).toBe("# Environment update\n - Shell: Git Bash (was cmd.exe)");
      // When the shell is unchanged only the other changes are reported, and the rule is not repeated.
      expect(
        buildEnvironmentAnnouncement({ ...windows, cwd: "C:\\other" }, windows, true)?.content,
      ).toBe("# Environment update\n - Primary working directory: C:\\other (was C:\\work)");
    });

    it("marks leaving cmd.exe on the Shell line when the full block is sent again", () => {
      // When the platform/system version changes (or there is no full block after compact) the full block is resent; when the last one was cmd.exe the Shell line carries was.
      const upgraded = { ...windows, shell: "Git Bash", osVersion: "Windows 12" };
      const leaving = buildEnvironmentAnnouncement(upgraded, windows, true)!;
      expect(leaving.environment.full).toBe(true);
      expect(leaving.content).toMatch(/^# Environment\n/);
      expect(leaving.content).toContain("\n - Shell: Git Bash (was cmd.exe)\n");
      // When it is still cmd.exe, or changes from another shell to cmd.exe, the parentheses of the full block's Shell line contain only the rule.
      for (const previousShell of ["cmd.exe", "Git Bash"]) {
        const toCmd = buildEnvironmentAnnouncement(
          { ...windows, osVersion: "Windows 12" },
          { ...windows, shell: previousShell },
          true,
        )!;
        expect(toCmd.content).toMatch(/^# Environment\n/);
        expect(toCmd.content).toContain(`\n - Shell: cmd.exe (${cmdRule})\n`);
      }
      // The full block between other shells is unchanged.
      expect(
        buildEnvironmentAnnouncement(
          { ...upgraded, shell: "zsh" },
          { ...windows, shell: "bash" },
          true,
        )?.content,
      ).toContain("\n - Shell: zsh\n");
    });
  });

  it("republishes a full block for legacy metadata and does not leak snapshot metadata on MCS downgrade", async () => {
    runtime = createRuntime({ now, contextSourcePort: environmentPort() }, config);
    await runtime.executeTurn("first");
    const internal = runtime as unknown as AgentRuntimeInternal;
    const legacy = internal.messageHistory.toRuntimeEntries();
    for (const entry of legacy) {
      if (entry.metadata?.source === "environment") delete entry.metadata.environment;
    }
    internal.messageHistory.replaceMessages(legacy);
    await runtime.executeTurn("legacy history");
    expect(
      contextEntries(runtime).filter((entry) => entry.metadata?.source === "environment"),
    ).toHaveLength(2);
    runtime.setWorkingDirectory("/outside");
    await runtime.executeTurn("leave");
    const returnedEntries = internal.messageHistory.toRuntimeEntries();
    const returnedEnvironment = returnedEntries
      .filter((entry) => entry.metadata?.source === "environment")
      .at(-1)!;
    returnedEnvironment.metadata!.environment!.snapshot.cwd = "/mutated-entry";
    expect(contextEntries(runtime).at(-1)).not.toEqual(returnedEnvironment);
    const projected = buildProviderRequestMessages({
      entries: internal.messageHistory.toRuntimeEntries(),
      useMidConversationSystem: false,
    }).messages;
    expect(JSON.stringify(projected)).not.toMatch(/"(?:metadata|snapshot|environment)"/u);
    expect(
      projected.some(
        (message) =>
          message.role === "user" &&
          String(message.content).includes("<system-reminder>\n# Environment update\n"),
      ),
    ).toBe(true);
  });

  it("does not commit a failed context write and retries the missing sources", async () => {
    runtime = createRuntime({ now, skillPort, contextSourcePort: instructionsPort() }, config);
    const savePart = store.savePart;
    store.savePart = async (part) => {
      if (part.metadata?.runtimeMessage?.source === "environment")
        throw new Error("context write failed");
      await savePart(part);
    };
    await expect(runtime.executeTurn("first")).rejects.toThrow();
    expect(respond).not.toHaveBeenCalled();
    // environment is the first announcement; when its write fails, none of the later sources is committed.
    expect(contextEntries(runtime).map((entry) => entry.metadata?.source)).toEqual([]);
    store.savePart = savePart;
    await runtime.executeTurn("retry");
    expect(contextEntries(runtime).map((entry) => entry.metadata?.source)).toEqual([...sources]);
  });
});
