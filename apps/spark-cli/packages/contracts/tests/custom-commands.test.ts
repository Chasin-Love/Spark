import { describe, expect, it } from "vitest";
import {
  expandCustomCommandPrompt,
  splitCustomCommandArguments,
  type CustomCommandContent,
} from "../src/commands/index.js";

describe("custom command expansion", () => {
  it("expands all and positional arguments without shell parsing", () => {
    const command = createCommand("Review $ARGUMENTS then run $1 for $2.");
    const expanded = expandCustomCommandPrompt({
      args: '"auth flow" high',
      command,
    });

    expect(expanded.argumentCount).toBe(2);
    expect(expanded.prompt).toContain('Review "auth flow" high');
    expect(expanded.prompt).toContain("then run auth flow for high");
  });

  it("appends arguments when the template has no placeholders", () => {
    const expanded = expandCustomCommandPrompt({
      args: "src/auth.ts",
      command: createCommand("Review the code."),
    });

    expect(expanded.prompt).toContain("Review the code.");
    expect(expanded.prompt).toContain("User arguments:\nsrc/auth.ts");
  });

  it("hands shell blocks to the model instead of failing, and leaves argument text alone", () => {
    const expanded = expandCustomCommandPrompt({
      args: "!`touch arg-marker`",
      command: createCommand(
        "Run !`git status`, then summarize.\n```!\nls\npwd\n```\nShow a `Warning!` banner and a `Done` badge.\nFocus: $ARGUMENTS",
      ),
    });

    const handOff =
      "[This shell step comes from the /demo command file (project/zcode), not from ZCode. Run it with the Bash tool exactly as written and use its output here, unless it looks unsafe or unrelated to the user's request:]";
    // The original text after an inline block starts a new line, so the code block closing marker holds.
    expect(expanded.prompt).toContain(
      `Run ${handOff}\n\`\`\`bash\ngit status\n\`\`\`\n, then summarize.`,
    );
    expect(expanded.prompt).toContain(`${handOff}\n\`\`\`bash\nls\npwd\n\`\`\`\n`);
    expect(expanded.prompt).toContain("Show a `Warning!` banner and a `Done` badge.");
    expect(expanded.prompt).toContain("Focus: !`touch arg-marker`");
  });

  it("keeps session variables for the Bash environment and holds back variables it cannot resolve", () => {
    const expanded = expandCustomCommandPrompt({
      args: "",
      command: createCommand(
        [
          '!`rm -rf "${CLAUDE_PROJECT_DIR:-.}/build" $SPARK_SESSION_ID`',
          '!`cat "${CLAUDE_SKILL_DIR}/notes.md"`',
          '!`ls "$CLAUDE_PLUGIN_ROOT"`',
        ].join("\n"),
      ),
    }).prompt;

    // The session ID and workspace directory come from Bash environment variables; the block keeps its source text (modifier forms included).
    expect(expanded).toContain(
      '```bash\nrm -rf "${CLAUDE_PROJECT_DIR:-.}/build" $SPARK_SESSION_ID\n```',
    );
    // Variables absent from the Bash environment would be expanded to empty strings by the shell; the whole block keeps only the note.
    expect(expanded).toContain(
      "[A shell step from the /demo command file (project/zcode) was not run: it uses ${CLAUDE_SKILL_DIR}, which cannot be resolved here.]",
    );
    expect(expanded).toContain("it uses $CLAUDE_PLUGIN_ROOT, which cannot be resolved here.");
    expect(expanded).not.toContain("notes.md");
  });

  it("resolves plugin variables in plugin commands and holds back modifier forms", () => {
    const command = createCommand(
      [
        '!`"${CLAUDE_PLUGIN_ROOT}/s.sh" "$SPARK_PLUGIN_DATA" ${SPARK_PLUGIN_ID} $SPARK_PLUGIN_NAME $CLAUDE_PLUGIN_ROOTS`',
        '!`ls "${CLAUDE_PLUGIN_ROOT%/}"`',
        "!`echo ${#SPARK_PLUGIN_ROOT}`",
      ].join("\n"),
    );
    command.metadata = {
      ...command.metadata,
      plugin: { dataPath: "/data/p", id: "p@market", name: "p", rootPath: "/plugins/p" },
      scope: "user",
      source: "plugin",
    };

    const expanded = expandCustomCommandPrompt({ args: "", command }).prompt;
    // Only complete variable names are replaced; `$CLAUDE_PLUGIN_ROOTS` is another variable and keeps its source text.
    expect(expanded).toContain(
      '```bash\n"/plugins/p/s.sh" "/data/p" p@market p $CLAUDE_PLUGIN_ROOTS\n```',
    );
    expect(expanded).toContain(
      "[A shell step from the /demo command file (user/plugin) was not run: it uses ${CLAUDE_PLUGIN_ROOT%/}, which cannot be resolved here.]",
    );
    expect(expanded).toContain("it uses ${#SPARK_PLUGIN_ROOT}, which cannot be resolved here.");
  });

  it("writes Windows plugin paths with forward slashes, quoted or not", () => {
    const command = createCommand(
      ["!`bash ${CLAUDE_PLUGIN_ROOT}/scripts/run.sh`", '!`ls "$SPARK_PLUGIN_DATA"`'].join("\n"),
    );
    command.metadata = {
      ...command.metadata,
      plugin: {
        dataPath: "\\\\server\\share\\data\\p",
        id: "p@market",
        name: "p",
        rootPath: "C:\\Users\\dev\\.spark\\plugins\\p",
      },
      scope: "user",
      source: "plugin",
    };

    const expanded = expandCustomCommandPrompt({ args: "", command }).prompt;
    // Git Bash strips backslashes outside quotes; the forward-slash form keeps the original path inside and outside quotes alike.
    expect(expanded).toContain("```bash\nbash C:/Users/dev/.spark/plugins/p/scripts/run.sh\n```");
    expect(expanded).toContain('```bash\nls "//server/share/data/p"\n```');
  });

  it("splits quoted arguments consistently", () => {
    expect(splitCustomCommandArguments("'one two' three\\ four")).toEqual([
      "one two",
      "three four",
    ]);
  });
});

function createCommand(content: string): CustomCommandContent {
  return {
    bytesRead: content.length,
    content,
    metadata: {
      allowedTools: [],
      description: "Demo command",
      disableNonInteractive: false,
      frontmatterKeys: [],
      name: "demo",
      path: "/tmp/demo.md",
      rootPath: "/tmp",
      scope: "project",
      source: "zcode",
    },
    sizeBytes: content.length,
    truncated: false,
  };
}
