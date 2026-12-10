import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { createToolSearchCliFixture } from "#e2e/helpers/toolsearch-cli-process";
import {
  ensureToolSearchTuiBuild,
  startToolSearchTerminal,
} from "#e2e/helpers/toolsearch-terminal";
import {
  TOOLSEARCH_NOTICE,
  TOOLSEARCH_DONE,
  toolSearchResponseStage,
  type ToolSearchRequest,
} from "#e2e/helpers/toolsearch-provider";

// Fix reason: wdio's Mocha per-case cap is a fixed 120s and in-case this.timeout does not work (measured: this.timeout(300s) still truncated at 120s).
// This case starts the real TUI 3 times; each Windows cold start takes 20-80s (about 10s tsx compiling TUI source + about 10s startup data loading,
// doubling under load), so three rounds in one it would surely exceed 120s. Split into three sequential its sharing the same fixture/session,
// each owning its own 120s budget, with assertions identical to the original case.
describe("ToolSearch TUI 真实终端", () => {
  let fixture: Awaited<ReturnType<typeof createToolSearchCliFixture>>;
  let terminal: ReturnType<typeof startToolSearchTerminal> | undefined;
  let sessionId: string;
  const typeAndPaint = async (keys: string) => {
    const before = terminal!.frameCount();
    terminal!.write(keys);
    await browser.waitUntil(async () => terminal!.frameCount() > before, {
      timeout: 10_000,
      timeoutMsg: "TUI 按键后没有绘制新帧",
    });
  };
  const submit = async (value: string) => {
    // Animations also trigger repaints; waiting only for frames would press Enter before the input state commits, causing old text to be written back.
    // Use the terminal paste protocol and wait for this input to actually paint, keeping the real order of input and submit.
    const before = terminal!.output().length;
    terminal!.write(`\x1b[200~${value}\x1b[201~`);
    await browser.waitUntil(async () => terminal!.output().slice(before).includes(value), {
      timeout: 10_000,
      timeoutMsg: "TUI 本次输入尚未绘制",
    });
    terminal!.write("\r");
  };
  const turn = async (args: string[], marker: string) => {
    const before = fixture.requests.length;
    const completed = `${TOOLSEARCH_DONE}_${marker}`;
    fixture.setResponse((body, response) => {
      const stage = toolSearchResponseStage(body);
      fixture.reply(
        body,
        response,
        stage === "done" ? `done-${marker.split("_").at(-1)!.toLowerCase()}` : stage,
      );
    });
    terminal = startToolSearchTerminal(fixture, args);
    await browser.waitUntil(async () => terminal!.ready(), {
      // Fix reason: a cold-start TUI on a fresh HOME measures 20-80s (see the file header note), so the original 30s was not enough.
      timeout: 100_000,
      timeoutMsg: "TUI 未完成首帧终端绘制",
    });
    const beforeModel = terminal.output().length;
    await submit("/model toolsearch-process/test-toolsearch");
    await browser.waitUntil(
      async () => {
        const rendered = terminal!.output().slice(beforeModel);
        // Terminal incremental painting only redraws the changed suffix; the full placeholder text may not appear in the PTY stream again.
        return rendered.includes("Model switched to toolsearch-process/test-toolsearch");
      },
      {
        timeout: 15_000,
        timeoutMsg: "TUI 未切换到隔离的普通 Anthropic provider",
      },
    );
    const beforeEffort = terminal.output().length;
    await submit("/effort disabled");
    await browser.waitUntil(
      async () => {
        const rendered = terminal!.output().slice(beforeEffort);
        return rendered.includes("Reasoning effort switched to disabled");
      },
      { timeout: 15_000, timeoutMsg: "TUI 未确认测试模型的思考档位" },
    );
    await submit(marker);
    await browser.waitUntil(async () => terminal!.output().includes(completed), {
      timeout: 30_000,
      timeoutMsg: "TUI 没有显示模型完成文本",
    });
    // Incremental repaint outputs only the changed characters, so the raw PTY text is not guaranteed to contain the full exit hint; confirm the exit after waiting for a new frame.
    await typeAndPaint("\x03");
    terminal.write("\x03");
    expect(await terminal.done).toBe(0);
    await terminal.close();
    terminal = undefined;
    return fixture.requests
      .slice(before)
      .filter(({ body }) => body.tools?.length)
      .map(({ body }) => body);
  };
  const loaded = (body: ToolSearchRequest) => {
    expect(body.tools?.find((tool) => tool.name === "TodoRead")?.defer_loading).toBe(true);
    expect(JSON.stringify(body.messages)).toContain(
      '"type":"tool_reference","tool_name":"TodoRead"',
    );
    expect(JSON.stringify(body.messages).split(TOOLSEARCH_NOTICE)).toHaveLength(2);
  };

  // The TUI build takes its own hook, not eating into the 120s budget of fixture preparation and the first TUI cold start.
  before(async () => {
    await ensureToolSearchTuiBuild();
  });

  before(async () => {
    fixture = await createToolSearchCliFixture("conversation-session-toolsearch-tui");
    // The TUI's existing login gate requires a valid plan connection; the request still selects the isolated ordinary test Provider.
    // Write the fictional identity only in the isolated HOME, never reading or reusing this machine's login credentials.
    await mkdir(join(fixture.root, ".spark", "v2"), { recursive: true });
    await writeFile(
      join(fixture.root, ".spark", "v2", "credentials.json"),
      JSON.stringify({
        "account-provider:account:zai-individual-coding-plan:identity": "toolsearch-e2e",
        "account-provider:coding-plan:account:zai-individual-coding-plan:account:toolsearch-e2e:api-key":
          "test-only",
      }),
    );
  });
  afterEach(async () => {
    await terminal?.close();
    terminal = undefined;
  });
  after(async () => {
    await fixture?.close();
  });

  it("TS02-TUI: 强开搜索首轮，工具延迟加载并写入真实引用", async () => {
    const initial = await turn(["--toolsearch-mode", "native"], "E2E_TOOLSEARCH_INITIAL");
    expect(initial).toHaveLength(3);
    expect(initial[0]!.tools?.some((tool) => tool.name === "TodoRead")).toBe(false);
    loaded(initial[1]!);
    const db = new DatabaseSync(join(fixture.root, "session.sqlite"), { readOnly: true });
    try {
      sessionId = (
        db.prepare("SELECT id FROM session ORDER BY time_created DESC LIMIT 1").get() as {
          id: string;
        }
      ).id;
    } finally {
      db.close();
    }
  });

  it("TS02-TUI: resume 不带 flag 默认关闭并降级", async () => {
    const off = await turn(["--resume", sessionId], "E2E_TOOLSEARCH_OFF");
    expect(off).toHaveLength(1);
    expect(off[0]!.tools?.some((tool) => tool.name === "TodoRead")).toBe(true);
    expect(off[0]!.tools?.some((tool) => tool.name === "ToolSearch" || tool.defer_loading)).toBe(
      false,
    );
    expect(JSON.stringify(off[0]!.messages)).not.toContain("tool_reference");
    expect(JSON.stringify(off[0]!.messages)).not.toContain(TOOLSEARCH_NOTICE);
  });

  it("TS02-TUI: continue 再开启并恢复真实引用", async () => {
    const on = await turn(["--toolsearch-mode", "native", "--continue"], "E2E_TOOLSEARCH_ON");
    expect(on).toHaveLength(1);
    loaded(on[0]!);
  });
});
