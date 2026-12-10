import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

interface WireMessage {
  role: string;
  content: unknown;
}
export type Presentation =
  | "user_steer"
  | "coordinator_input"
  | "coordinator_steer"
  | "subagent_reply_steer"
  | "subagent_reply"
  | "task_notification"
  | "task_notification_steer";

export function wireText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      if (block?.type === "text") return String(block.text ?? "");
      // Under the Anthropic protocol, a reminder right after a tool result merges into tool_result.content.
      if (block?.type === "tool_result") return wireText(block.content);
      return "";
    })
    .join("\n");
}

/** Verify the actual network payload; the golden sample is independent of the production formatter. */
export async function assertIncomingMessage(
  request: unknown,
  input: {
    presentation: Presentation;
    marker: string;
    role: "user" | "system";
    body?: string;
    evidenceLabel?: string;
    /**
     * Under MCS, when there is no user/tool anchor (such as after a text-only reply), the MCS texts of the same run degrade as a group into
     * one user reminder, wrapped only once; the expected text is one complete segment of it.
     */
    mcsFallback?: boolean;
  },
) {
  const fixture = await readPresentationFixture();
  await saveWireEvidence(
    request,
    `${input.evidenceLabel ?? "default"}-${input.presentation}-${input.marker}`,
  );
  const messages = (request as { messages: WireMessage[] }).messages;
  assertWireIntegrity(request);
  // The template fixedly takes the standard sample and is not reverse-derived from the wire: with reverse derivation, a wrong template choice by the CLI would also pass.
  // Same-turn titles (fixture.inHumanTurn) are only for mid-way notifications right after a real user message with no assistant/tool result in between,
  // covered by CLI unit tests; existing E2E mid-way notifications all arrive after an assistant or tool result.
  const template = fixture.expected[input.presentation];
  const prefix = template.split("{body}")[0]!;
  const index = messages.findIndex(
    (message) =>
      wireText(message.content).includes(prefix) &&
      wireText(message.content).includes(input.marker),
  );
  expect(index).toBeGreaterThanOrEqual(0);
  const message = messages[index]!;
  const text = wireText(message.content);
  const body =
    input.body ??
    (input.presentation.startsWith("subagent")
      ? text.match(/<subagent-message>[\s\S]*?<\/subagent-message>/u)?.[0]
      : text.match(/<task-notification>[\s\S]*?<\/task-notification>/gu)?.join("\n\n"));
  expect(body).toBeDefined();
  const midTurn = input.presentation.endsWith("_steer");
  const wrapped =
    input.role === "user" &&
    (input.presentation.endsWith("_steer") || input.presentation === "task_notification");
  // Validate the provider expression independently; a body extracted from the wire may already be escaped and must not be entity-encoded again.
  // Each new-turn batch notification gets one text block, each carrying a title and a pair of tags; a single one has only one segment.
  const wireBodies = (
    input.presentation === "task_notification" && input.body === undefined
      ? text.match(/<task-notification>[\s\S]*?<\/task-notification>/gu)!
      : [body!]
  ).map((part) => (wrapped ? part.replace(/<(\/?system-reminder\b)/gi, "&lt;$1") : part));
  const expectedParts = wireBodies.map((part) => template.replace("{body}", part));
  for (const expected of expectedParts) {
    expect(
      messages.reduce(
        (count, item) => count + wireText(item.content).split(expected).length - 1,
        0,
      ),
    ).toBe(1);
    expect(text).toContain(expected);
  }
  expect(message.role).toBe(input.role);
  // In a batch, every block except the last ends with one "\n".
  const expectedBlocks = wrapped
    ? expectedParts.map(
        (part, index) =>
          `<system-reminder>\n${part}\n</system-reminder>${index < expectedParts.length - 1 ? "\n" : ""}`,
      )
    : [expectedParts.join("\n")];
  const expectedBlock = expectedBlocks.join("");
  if (input.presentation !== "coordinator_input") {
    const blocks =
      typeof message.content === "string"
        ? [message.content]
        : Array.isArray(message.content)
          ? message.content.filter((block) => block.type === "text").map((block) => block.text)
          : [];
    const toolResults = Array.isArray(message.content)
      ? message.content.filter((block) => block.type === "tool_result")
      : [];
    if (input.role === "system") {
      // Under MCS, the system texts of the same user run merge into one, separated by a blank line (later announcements may merge in);
      // the expected text must be one complete segment of it, with no other copy before or after.
      const merged = blocks.find((block) => block.includes(expectedBlock));
      expect(merged).toBeDefined();
      expect(`\n\n${merged}\n\n`).toContain(`\n\n${expectedBlock}\n\n`);
    } else if (input.mcsFallback) {
      // A degraded block has only one pair of outer tags, and the expected text is one complete segment inside the tags separated by blank lines.
      const inner = expectedParts.join("\n\n");
      const fallback = blocks.find((block) => block.includes(inner));
      expect(fallback?.startsWith("<system-reminder>\n")).toBe(true);
      expect(fallback?.endsWith("\n</system-reminder>")).toBe(true);
      const body = fallback!.slice("<system-reminder>\n".length, -"\n</system-reminder>".length);
      expect(`\n\n${body}\n\n`).toContain(`\n\n${inner}\n\n`);
      expect(fallback!.match(/<\/?system-reminder\b/gi)).toHaveLength(2);
    } else if (wrapped && midTurn && toolResults.length > 0) {
      // A mid-way message right after a tool result merges into the last tool_result.content, separated from other segments by a blank line.
      expect(blocks).not.toContain(expectedBlock);
      const folded = wireText(toolResults.at(-1)!.content);
      expect(`\n\n${folded}\n\n`).toContain(`\n\n${expectedBlock}\n\n`);
    } else {
      // Compare the complete block sequence exactly, preventing extra control copy from sandwiching around the correct template.
      const start = blocks.indexOf(expectedBlocks[0]!);
      expect(start).toBeGreaterThanOrEqual(0);
      expect(blocks.slice(start, start + expectedBlocks.length)).toEqual(expectedBlocks);
    }
    // Blocks merged into tool results were compared verbatim above; here only standalone text blocks are checked: each block has only one pair of tags.
    if (wrapped && !(midTurn && toolResults.length > 0) && !input.mcsFallback) {
      const actualBlock = blocks.find(
        (block) => block.includes(prefix) && block.includes(input.marker),
      );
      expect(actualBlock?.match(/<\/?system-reminder\b/gi)).toHaveLength(2);
    }
  }

  // Only text blocks are counted; the same-named payload in tool inputs does not count as a second input.
  for (const wireBody of wireBodies) {
    expect(
      messages.reduce(
        (count, item) => count + wireText(item.content).split(wireBody).length - 1,
        0,
      ),
    ).toBe(1);
  }
  if (input.role === "system") expect(text).not.toContain(`<system-reminder>\n${prefix}`);
  // wireText joins the text blocks with "\n"; the degraded block was already verified segment by segment above.
  else if (wrapped && !input.mcsFallback) expect(text).toContain(expectedBlocks.join("\n"));
  else if (!wrapped) expect(text).not.toContain(`<system-reminder>\n${expectedParts[0]}`);
  return { index, messages };
}

async function readPresentationFixture() {
  return JSON.parse(
    await readFile(
      new URL(
        "../../../../../apps/spark-cli/packages/core/tests/fixtures/runtime-input-presentation.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ) as { expected: Record<Presentation, string> };
}

async function saveWireEvidence(request: unknown, label: string): Promise<void> {
  const artifactDir = process.env.SPARK_E2E_ARTIFACT_DIR;
  if (!artifactDir) return;
  const directory = join(artifactDir, "incoming-message-wire");
  await mkdir(directory, { recursive: true });
  const name = `${label.replace(/[^a-zA-Z0-9_-]/gu, "_").slice(0, 160)}.json`;
  // Only the actual provider JSON body is saved; no network credentials or headers are persisted.
  await writeFile(join(directory, name), `${JSON.stringify(request, null, 2)}\n`, "utf8");
}

/**
 * A preemption sent immediately while running is ordinary user input: a standalone text block, appearing only once in the whole request,
 * with no human mid-way prompt, and not merged into tool_result.
 */
export async function assertPlainUserInput(
  request: unknown,
  input: { body: string; evidenceLabel: string },
) {
  await saveWireEvidence(request, `${input.evidenceLabel}-plain-user`);
  const messages = (request as { messages: WireMessage[] }).messages;
  assertWireIntegrity(request);
  const index = messages.findIndex((message) => textBlocksOf(message.content).includes(input.body));
  expect(index).toBeGreaterThanOrEqual(0);
  expect(messages[index]!.role).toBe("user");
  expect(
    messages.reduce(
      (count, item) => count + wireText(item.content).split(input.body).length - 1,
      0,
    ),
  ).toBe(1);
  const steerPrefix = (await readPresentationFixture()).expected.user_steer.split("{body}")[0]!;
  expect(JSON.stringify(request)).not.toContain(JSON.stringify(steerPrefix).slice(1, -1));
  return { index, messages };
}

/**
 * The later request only appends at the end of the earlier one: the preceding messages are identical one by one, and the earlier one's last message's blocks
 * are a prefix of the later one's message at the same position. Cache breakpoints (cache_control) move with the request and do not join the comparison.
 */
export function assertAppendOnly(previousRequest: unknown, nextRequest: unknown): void {
  const strip = (value: unknown) =>
    JSON.parse(JSON.stringify(value, (key, item) => (key === "cache_control" ? undefined : item)));
  const previous = strip(
    (previousRequest as { messages: WireMessage[] }).messages,
  ) as WireMessage[];
  const next = strip((nextRequest as { messages: WireMessage[] }).messages) as WireMessage[];
  expect(next.length).toBeGreaterThanOrEqual(previous.length);
  expect(next.slice(0, previous.length - 1)).toEqual(previous.slice(0, -1));
  const last = previous.at(-1)!;
  const blocksOf = (content: unknown) =>
    typeof content === "string" ? [{ type: "text", text: content }] : (content as unknown[]);
  const lastBlocks = blocksOf(last.content);
  expect(next[previous.length - 1]!.role).toBe(last.role);
  expect(blocksOf(next[previous.length - 1]!.content).slice(0, lastBlocks.length)).toEqual(
    lastBlocks,
  );
}

function textBlocksOf(content: unknown): string[] {
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return [];
  return content.filter((block) => block?.type === "text").map((block) => String(block.text));
}

/** A system mid-way message must not split a batch of parallel tool results, nor leak internal source fields. */
export function assertWireIntegrity(request: unknown): void {
  const messages = (request as { messages: WireMessage[] }).messages;
  expect(JSON.stringify(request)).not.toMatch(
    /"(?:inputPresentation|steerContext|sourceEntries)"\s*:/u,
  );
  const pending = new Set<string>();
  for (const message of messages) {
    const blocks = Array.isArray(message.content) ? message.content : [];
    const results = blocks.filter((block) => block.type === "tool_result");
    if (pending.size > 0) {
      expect(message.role).toBe("user");
      expect(results.map((block) => block.tool_use_id).sort()).toEqual([...pending].sort());
      pending.clear();
    } else {
      expect(results).toHaveLength(0);
    }
    for (const block of blocks) {
      if (block.type === "tool_use") pending.add(block.id);
    }
    expect(wireText(message.content).length > 0 || blocks.length > 0).toBe(true);
  }
  expect([...pending]).toHaveLength(0);
}

/** Existing background lifecycle cases share the full-text assertion; the role branch is separately pinned by the dual-capability timing matrix. */
export async function assertTaskNotificationContents(
  request: unknown,
  evidenceLabel: string,
): Promise<void> {
  const messages = (request as { messages: WireMessage[] }).messages;
  for (const [index, message] of messages.entries()) {
    const text = wireText(message.content);
    const bodies = text.match(/<task-notification>[\s\S]*?<\/task-notification>/gu);
    if (!bodies?.length) continue;
    expect(["user", "system"]).toContain(message.role);
    const body = bodies.join("\n\n");
    const marker = bodies[0]!.match(/<task-id>([^<]+)<\/task-id>/u)?.[1];
    expect(marker).toBeTruthy();
    // The user mid-way degradation and new-turn notifications now use the same wrapping, so the consumption timing can no longer be inferred from the tags.
    // Only the full text is verified here; the actual timing and roles are still pinned separately by the BG25/BG36 dual-capability cases.
    // What merges into tool_result.content can only be a mid-way notification (a new-turn notification is input and does not fold).
    const blocks = Array.isArray(message.content) ? message.content : [];
    const folded = blocks.some(
      (block) => block?.type === "tool_result" && wireText(block.content).includes(bodies[0]!),
    );
    const mid = message.role === "system" || folded;
    await assertIncomingMessage(request, {
      presentation: mid ? "task_notification_steer" : "task_notification",
      marker: marker!,
      // Fix reason: each new-turn notification carries its own title and a pair of tags, so passing a concatenated body gets validated as one segment,
      // misreporting failure when one message holds 2+ notifications. New turns do not pass body, going to the per-item splitting branch.
      body: mid ? body : undefined,
      role: message.role as "system" | "user",
      evidenceLabel: `${evidenceLabel}-${index}`,
    });
  }
}
