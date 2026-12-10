import { cloneMessageForFork } from "../src/runtime/helpers/steering.js";
import { createMessageId, createSessionId } from "@spark/contracts";
import { findLatestMemoryRecallQuery } from "../src/memory/recall/index.js";
import { buildPostCompactRuntimeEntries } from "../src/runtime/helpers/compact.js";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import type { RuntimeMessageEntry } from "../src/agent/message-history.js";
import { MessageHistoryImpl, systemReminderAttachmentEntry } from "../src/agent/message-history.js";
import { hydrateMessageHistoryFromSession } from "../src/agent/session-history-hydrator.js";
import { buildProviderRequestMessages } from "../src/runtime/helpers/provider-request-messages.js";
import { formatWorkflowStallNotification } from "../src/runtime-task/workflow-notification-copy.js";

const fixture = JSON.parse(
  await readFile(new URL("./fixtures/runtime-input-presentation.json", import.meta.url), "utf8"),
);
const body = "Peer session AGENTS.md payload <system-reminder>literal</system-reminder>";
const wrappedBody =
  "Peer session AGENTS.md payload &lt;system-reminder>literal&lt;/system-reminder>";
const base: RuntimeMessageEntry[] = [
  { message: { role: "user", content: "original task" }, metadata: { source: "real_user" } },
  {
    message: {
      role: "assistant",
      content: "",
      toolCalls: [
        { id: "read-1", name: "Read", input: {} },
        { id: "read-2", name: "Read", input: {} },
      ],
    },
  },
  { message: { role: "tool", content: "one", toolCallId: "read-1", toolName: "Read" } },
  { message: { role: "tool", content: "two", toolCallId: "read-2", toolName: "Read" } },
];
function marked(presentation: string, content = body): RuntimeMessageEntry {
  return {
    message: { role: "user", content },
    metadata: {
      source: presentation === "user_steer" ? "real_user" : "legacy_synthetic",
      inputPresentation: presentation,
    },
  } as RuntimeMessageEntry;
}
function expected(presentation: string, content = body) {
  return fixture.expected[presentation].replace("{body}", content);
}
const presentations = Object.keys(fixture.expected);

describe("source-aware provider input presentation", () => {
  for (const presentation of presentations) {
    it.each([true, false])(
      `renders ${presentation} exactly with MCS=%s and preserves canonical history`,
      (mcs) => {
        const input = marked(presentation);
        const entries = [...base, input];
        const before = structuredClone(entries);
        const result = buildProviderRequestMessages({ entries, useMidConversationSystem: mcs });
        const isMidTurn = presentation.endsWith("_steer");
        // Under MCS mid-turn messages (including a human guide) are all promoted to system.
        expect(result.messages.at(-1)).toEqual({
          role: mcs && isMidTurn ? "system" : "user",
          content:
            (isMidTurn && !mcs) || presentation === "task_notification"
              ? `<system-reminder>\n${expected(presentation, wrappedBody)}\n</system-reminder>`
              : expected(presentation),
        });
        expect(result.diagnostics.latestRealUserMessageIndex).toBe(
          presentation === "user_steer" ? 4 : 0,
        );
        expect(result.sourceEntries.at(-1)).toBe(input);
        expect(entries).toEqual(before);
        expect(buildProviderRequestMessages({ entries, useMidConversationSystem: mcs })).toEqual(
          result,
        );
        expect(JSON.stringify(result.messages)).not.toContain("inputPresentation");
      },
    );
  }
  it("falls back after text-only assistant without changing user identity", () => {
    const result = buildProviderRequestMessages({
      entries: [
        base[0]!,
        { message: { role: "assistant", content: "still working" } },
        marked("coordinator_steer"),
      ],
    });
    expect(result.messages.at(-1)).toEqual({
      role: "user",
      content: `<system-reminder>\n${expected("coordinator_steer", wrappedBody)}\n</system-reminder>`,
    });
    expect(result.diagnostics.latestRealUserMessageIndex).toBe(0);
  });
  it("moves mid-turn MCS text to the end of its user run, past a later input", () => {
    const entries: RuntimeMessageEntry[] = [
      ...base,
      marked("subagent_reply_steer", "reply first"),
      { message: { role: "user", content: "later user" }, metadata: { source: "real_user" } },
    ];
    // The system text inside a user run is placed at the end of the run, and can pass over the input inside the run.
    expect(buildProviderRequestMessages({ entries }).messages.slice(-2)).toEqual([
      { role: "user", content: "later user" },
      { role: "system", content: expected("subagent_reply_steer", "reply first") },
    ]);
    expect(
      buildProviderRequestMessages({ entries, useMidConversationSystem: false }).messages.slice(-2),
    ).toEqual([
      {
        role: "user",
        content: `<system-reminder>\n${expected("subagent_reply_steer", "reply first")}\n</system-reminder>`,
      },
      { role: "user", content: "later user" },
    ]);
  });
  it("keeps later announcements after an earlier mid-turn message", () => {
    const result = buildProviderRequestMessages({
      entries: [
        ...base,
        marked("coordinator_steer", "steer"),
        { message: { role: "user", content: "next" }, metadata: { source: "real_user" } },
        systemReminderAttachmentEntry("date", "date"),
      ],
      useMidConversationSystem: false,
    });
    // The generation order is kept between attachments: date passes over a later prompt, but not over an earlier steer.
    expect(result.messages.slice(-3).map((message) => message.content)).toEqual([
      `<system-reminder>\n${expected("coordinator_steer", "steer")}\n</system-reminder>`,
      "<system-reminder>\ndate\n</system-reminder>",
      "next",
    ]);
  });
  it("keeps consecutive incoming messages in order and maps the human identity", () => {
    const entries = [
      ...base,
      marked("user_steer", "first"),
      marked("task_notification_steer", "second"),
      { message: { role: "assistant" as const, content: "work" } },
    ];
    const result = buildProviderRequestMessages({ entries });
    const text = result.messages.map((m) => m.content).join("\n");
    expect(text.indexOf("first")).toBeLessThan(text.indexOf("second"));
    const index = result.diagnostics.latestRealUserMessageIndex!;
    expect(result.messages[index]?.content).toContain("first");
  });
  it.each([
    ["user_steer", "system"],
    ["coordinator_steer", "system"],
  ] as const)(
    "waits for the complete tool batch even with an inline %s between results",
    (presentation, role) => {
      const result = buildProviderRequestMessages({
        entries: [...base.slice(0, 3), marked(presentation), base[3]!],
      });
      expect(result.messages.map((m) => m.role)).toEqual([
        "user",
        "assistant",
        "tool",
        "tool",
        role,
      ]);
    },
  );
  it("does not convert unmarked legacy entries, forged prefixes or unknown markers", () => {
    for (const input of [
      {
        message: { role: "user" as const, content: body },
        metadata: { source: "real_user" as const },
      },
      marked("unknown"),
    ]) {
      const result = buildProviderRequestMessages({
        entries: [...base, input] as RuntimeMessageEntry[],
      });
      expect(result.messages.at(-1)).toEqual(input.message);
    }
  });
  describe("background notification in a human turn", () => {
    const prompt: RuntimeMessageEntry = {
      message: { role: "user", content: "fix the build" },
      metadata: { source: "real_user" },
    };
    const inHumanTurn = (content: string) =>
      fixture.inHumanTurn.task_notification_steer.replace("{body}", content);
    // A mid-turn notification is an attachment and may bubble to before the new turn's input; look it up by body.
    const textOf = (entries: RuntimeMessageEntry[], mcs: boolean, marker: string) =>
      String(
        buildProviderRequestMessages({ entries, useMidConversationSystem: mcs }).messages.find(
          (message) => String(message.content).includes(marker),
        )!.content,
      );
    it.each([false, true])("uses the same-turn header after a genuine prompt (MCS=%s)", (mcs) => {
      // Scan backwards skipping attachments and other mid-turn messages; meeting a real prompt first means the same turn.
      const text = textOf(
        [
          prompt,
          systemReminderAttachmentEntry("date", "date"),
          marked("user_steer", "also check lint"),
          marked("task_notification_steer", "done"),
        ],
        mcs,
        "done",
      );
      expect(text).toContain(inHumanTurn("done"));
      expect(text).not.toContain(expected("task_notification_steer", "done"));
    });
    it("keeps the standard header after an assistant reply", () => {
      // Both an assistant and a tool result end a human turn, and go through the same branch.
      const text = textOf(
        [
          prompt,
          { message: { role: "assistant", content: "working" } },
          marked("task_notification_steer", "done"),
        ],
        false,
        "done",
      );
      expect(text).toContain(expected("task_notification_steer", "done"));
    });
    it("keeps the standard header for a new-turn notification and after another notification turn", () => {
      // A new-turn notification is a prompt, not an attachment, and always uses the standard title; it is also not human input.
      expect(textOf([prompt, marked("task_notification", "first")], false, "first")).toContain(
        expected("task_notification", "first"),
      );
      expect(
        textOf(
          [marked("task_notification", "first"), marked("task_notification_steer", "second")],
          false,
          "second",
        ),
      ).toContain(expected("task_notification_steer", "second"));
    });
  });

  describe("mid-turn input with images", () => {
    const image = {
      type: "image" as const,
      mediaType: "image/png",
      dataUrl: "data:image/png;base64,AA==",
    };
    const withImage = (presentation: string): RuntimeMessageEntry => ({
      ...marked(presentation),
      message: {
        role: "user",
        content: [image, { type: "text", text: "look" }, { type: "text", text: body }],
      },
    });
    it.each([
      ["user_steer", false, true],
      // A guide with an image cannot fit into system, and under MCS also stays on the user side and is wrapped.
      ["user_steer", true, true],
      ["coordinator_steer", false, true],
    ] as const)(
      "wraps the text of %s once and keeps images after it (MCS=%s)",
      (presentation, mcs, wrapped) => {
        const input = withImage(presentation);
        const entries = [...base, input];
        const before = structuredClone(entries);
        const result = buildProviderRequestMessages({
          entries,
          useMidConversationSystem: mcs,
          foldRemindersIntoToolResults: true,
        });
        // Text blocks are joined by newlines and wrapped only once, placed in the first block; images follow in original order; with an image it is not merged into the tool result.
        const text = wrapped
          ? `<system-reminder>\n${expected(presentation, `look\n${wrappedBody}`)}\n</system-reminder>`
          : expected(presentation, `look\n${body}`);
        expect(result.messages.at(-1)).toEqual({
          role: "user",
          content: [{ type: "text", text }, image],
        });
        expect(result.sourceEntries.at(-1)).toBe(input);
        expect(result.diagnostics.latestRealUserMessageIndex).toBe(
          presentation === "user_steer" ? 4 : 0,
        );
        expect(entries).toEqual(before);
      },
    );
    it("does not end the previous reminder with a newline like an input", () => {
      const result = buildProviderRequestMessages({
        entries: [
          base[0]!,
          { message: { role: "assistant", content: "working" } },
          systemReminderAttachmentEntry("date", "date"),
          withImage("user_steer"),
        ],
        useMidConversationSystem: false,
      });
      // A mid-turn message is an attachment, and when merged into the previous one no newline is added.
      expect(result.messages.at(-2)).toEqual({
        role: "user",
        content: "<system-reminder>\ndate\n</system-reminder>",
      });
    });
  });
  it.each(presentations)(
    "hydrates %s from the message marker and preserves old history",
    async (presentation) => {
      const history = new MessageHistoryImpl();
      const messages = [undefined, presentation].map((marker, index) => ({
        info: {
          id: `message-${index}`,
          sessionID: "session",
          role: "user",
          time: { created: index },
          agent: "spark-agent",
          model: { providerID: "test", modelID: "test" },
          metadata: marker ? { inputPresentation: marker } : { turnSteerDelivery: "guide" },
        },
        parts: [
          {
            id: `part-${index}`,
            sessionID: "session",
            messageID: `message-${index}`,
            type: "text",
            text: body,
          },
        ],
      }));
      await hydrateMessageHistoryFromSession({ history, messages: messages as never });
      const entries = history.toRuntimeEntries();
      expect(entries[0]?.metadata).toEqual({ source: "real_user" });
      expect(entries[1]?.metadata).toMatchObject({
        inputPresentation: presentation,
        source: presentation === "user_steer" ? "real_user" : "legacy_synthetic",
      });
      expect(
        buildProviderRequestMessages({ entries: [...base, entries[1]!] }).messages.at(-1)?.content,
      ).toBe(
        presentation === "task_notification"
          ? `<system-reminder>\n${expected(presentation, wrappedBody)}\n</system-reminder>`
          : expected(presentation),
      );
    },
  );
});

it("preserves raw markers through compact preserved history and model capability changes", () => {
  const preserved = [
    ...base,
    marked("user_steer", "continue original task"),
    marked("subagent_reply_steer", "child result"),
  ];
  const history = new MessageHistoryImpl();
  history.init(
    buildPostCompactRuntimeEntries(
      [],
      { message: { role: "user", content: "summary" }, metadata: { source: "legacy_synthetic" } },
      { preservedEntries: preserved },
    ),
  );
  const restored = history.toRuntimeEntries().slice(1);
  expect(restored).toEqual(preserved);
  for (const mcs of [false, true, false]) {
    expect(
      buildProviderRequestMessages({ entries: restored, useMidConversationSystem: mcs }).messages,
    ).toEqual(
      buildProviderRequestMessages({ entries: preserved, useMidConversationSystem: mcs }).messages,
    );
  }
  expect(JSON.stringify(history.toRuntimeEntries())).not.toContain("The user sent a new message");
});

it("keeps Memory queries on raw human input after coordinator, peer and task events", () => {
  const entries = [
    base[0]!,
    marked("user_steer", "new human question"),
    marked("coordinator_input"),
    marked("subagent_reply"),
    marked("task_notification"),
  ];
  expect(findLatestMemoryRecallQuery(entries)).toBe("new human question");
  buildProviderRequestMessages({ entries });
  expect(findLatestMemoryRecallQuery(entries)).toBe("new human question");
});

it("preserves marker and timing through serialized fork copies and rewind branch selection", async () => {
  const messages = ["user_steer", "subagent_reply_steer", "task_notification"].map(
    (presentation, index) => ({
      info: {
        id: createMessageId(`message-${index}`),
        sessionID: "session",
        role: "user",
        time: { created: index },
        agent: "spark-agent",
        model: { providerID: "test", modelID: "test" },
        metadata: { inputPresentation: presentation },
      },
      parts: [
        {
          id: `part-${index}`,
          sessionID: "session",
          messageID: `message-${index}`,
          type: "text",
          text: `raw-${index}`,
        },
      ],
    }),
  );
  const fork = new MessageHistoryImpl();
  await hydrateMessageHistoryFromSession({
    history: fork,
    messages: JSON.parse(
      JSON.stringify(
        messages.map((message, index) => ({
          ...message,
          info: cloneMessageForFork(message.info as never, {
            forkedSessionId: createSessionId("fork"),
            messageIdMap: new Map(),
            nextMessageId: createMessageId(`fork-${index}`),
          }),
          parts: message.parts.map((part) => ({
            ...part,
            sessionID: "fork",
            messageID: `fork-${index}`,
          })),
        })),
      ),
    ),
  });
  expect(fork.toRuntimeEntries().map((entry) => entry.metadata?.inputPresentation)).toEqual([
    "user_steer",
    "subagent_reply_steer",
    "task_notification",
  ]);
  const rewind = new MessageHistoryImpl();
  await hydrateMessageHistoryFromSession({
    history: rewind,
    messages: messages as never,
    rewindTargetMessageId: createMessageId("message-1"),
    rewindKeptMessageIds: [createMessageId("message-0")],
    branchCutAfterMessageId: createMessageId("message-1"),
  });
  const entries = rewind.toRuntimeEntries();
  expect(entries.map((entry) => entry.metadata?.inputPresentation)).toEqual([
    "user_steer",
    "task_notification",
  ]);
  const wire = buildProviderRequestMessages({ entries: [...base, ...entries] }).messages;
  expect(JSON.stringify(wire)).not.toContain("raw-1");
  expect(JSON.stringify(wire)).toContain("raw-0");
  // Under MCS the guide is merged into the system at the end of the run, passing over the new-turn notification inside the run.
  expect(wire.slice(-2)).toEqual([
    {
      role: "user",
      content: `<system-reminder>\n${expected("task_notification", "raw-2")}\n</system-reminder>`,
    },
    { role: "system", content: expected("user_steer", "raw-0") },
  ]);
  expect(JSON.stringify(entries)).not.toContain("while you were working");
});

describe("idle task notification batch", () => {
  const failed =
    "<task-notification>\n<task-id>a</task-id>\n<status>failed</status>\n</task-notification>";
  const completed =
    "<task-notification>\n<task-id>b</task-id>\n<result>done</result>\n</task-notification>";
  // An over-long notification has no closing tag after truncation.
  const truncated = "<task-notification>\n<task-id>c</task-id>\n<result>long\n[truncated]";
  // An in-run workflow notification starts with its own banner, not with <task-notification>.
  const stall = formatWorkflowStallNotification({
    runLabel: "wf",
    runId: "run_1",
    sinceMs: 600000,
  });
  const wrapped = (notification: string) =>
    `<system-reminder>\n${expected("task_notification", notification)}\n</system-reminder>`;
  const blocks = (notifications: readonly string[]) =>
    notifications.map((text) => ({ type: "text" as const, text }));

  // Reason for the fix: the whole batch used to be stored as one "\n\n"-joined string, and projection guessed the boundary again from the <task-notification> opening;
  // an in-run workflow notification does not start with it and would be merged into the previous notification's wrapper. Now each notification is stored as one text block, and the boundary does not rely on guessing.
  it.each([
    [[failed, completed], true],
    [[failed, completed], false],
    [[truncated, failed, completed], false],
    [[completed, stall], true],
    [[stall, completed], false],
  ])("wraps each notification block of %j on its own with MCS=%s", (notifications, mcs) => {
    const batch = marked("task_notification", blocks(notifications) as never);
    const result = buildProviderRequestMessages({
      entries: [...base, batch],
      useMidConversationSystem: mcs,
    });

    // Each block has its own title and a pair of tags, with one "\n" at the end except for the last block: the same as the content blocks after adjacent per-message user messages are merged.
    expect(result.messages.at(-1)).toEqual({
      role: "user",
      content: notifications.map((notification, index) => ({
        type: "text",
        text: `${wrapped(notification)}${index < notifications.length - 1 ? "\n" : ""}`,
      })),
    });
  });

  it("wraps a batch stored as one joined string once, as released versions did", () => {
    const joined = [failed, completed].join("\n\n");
    const result = buildProviderRequestMessages({
      entries: [...base, marked("task_notification", joined)],
    });

    expect(result.messages.at(-1)).toEqual({ role: "user", content: wrapped(joined) });
  });

  it("keeps a single notification byte-identical", () => {
    const result = buildProviderRequestMessages({
      entries: [...base, marked("task_notification", failed)],
    });

    expect(result.messages.at(-1)?.content).toBe(wrapped(failed));
  });
});

describe("coordinator input as the child prompt", () => {
  const announced = (task: RuntimeMessageEntry) => [
    { message: { role: "system" as const, content: "child system" } },
    task,
    systemReminderAttachmentEntry("environment", "env"),
    systemReminderAttachmentEntry("context_prefix", "instructions"),
    systemReminderAttachmentEntry("date", "date"),
  ];

  it.each(
    ["coordinator_input", "task_notification", "subagent_reply"].flatMap((presentation) =>
      [false, true].map((mcs) => [presentation, mcs] as const),
    ),
  )("puts announcements before %s like a prompt (MCS=%s)", (presentation, mcs) => {
    const event =
      presentation === "task_notification"
        ? `<system-reminder>\n${expected(presentation, "event")}\n</system-reminder>`
        : expected(presentation, "event");
    const result = buildProviderRequestMessages({
      entries: announced(marked(presentation, "event")),
      useMidConversationSystem: mcs,
    });
    // Merging stops only at assistant / tool result. No merge capability is passed here, and no newline is added before the child task and the new-turn notification.
    expect(result.messages.map((message) => [message.role, message.content])).toEqual(
      mcs
        ? [
            ["system", "child system"],
            ["user", "<system-reminder>\ninstructions\n</system-reminder>"],
            ["user", event],
            ["system", "env\n\ndate"],
          ]
        : [
            ["system", "child system"],
            ["user", "<system-reminder>\nenv\n</system-reminder>"],
            ["user", "<system-reminder>\ninstructions\n</system-reminder>"],
            ["user", "<system-reminder>\ndate\n</system-reminder>"],
            ["user", event],
          ],
    );
    // The projection position is equal to a real user, but the identity is still not.
    expect(result.diagnostics.latestRealUserMessageIndex).toBe(-1);
  });
});

it("distinguishes no real user from unknown legacy provenance in a coordinator-only session", () => {
  const projection = buildProviderRequestMessages({ entries: [marked("coordinator_input")] });
  expect(projection.diagnostics.latestRealUserMessageIndex).toBe(-1);
  expect(projection.messages[0]?.role).toBe("user");
});
