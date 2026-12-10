import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveSparkBuiltinPromptCommand } from "../src/builtin-prompt-command.js";
import { resolveSparkCustomCommandPrompt } from "../src/custom-command-prompt.js";
import { listProtocolSlashCommands } from "../src/forge-protocol/slash-commands.js";

describe("protocol slash command surface", () => {
  it("returns app-supported builtins plus agent-discovered custom commands", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "forge-protocol-slash-"));
    const workspace = join(tempRoot, "workspace");
    const home = join(tempRoot, "home");
    const projectCommands = join(workspace, ".spark", "commands");
    const userCommands = join(home, ".spark", "commands");

    try {
      await mkdir(projectCommands, { recursive: true });
      await mkdir(userCommands, { recursive: true });
      await writeCommand(projectCommands, "review", "Project review", "Project body.");
      await writeCommand(userCommands, "review", "User review", "User body.");
      await writeCommand(userCommands, "ship", "Ship changes", "Ship $ARGUMENTS.", [
        "argument-hint: [target]",
      ]);
      await writeCommand(userCommands, "model", "Reserved custom model", "Should be hidden.");
      await writeCommand(userCommands, "plan", "Reserved custom plan", "Should be hidden.");
      await writeCommand(userCommands, "offline", "Noninteractive disabled", "Hidden.", [
        "disable-noninteractive: true",
      ]);
      // A same-name custom command must not supplant the builtin `/workflow` (a reserved name): only the builtin row remains in the directory.
      await writeCommand(userCommands, "workflow", "Shadowing workflow", "Should be hidden.");

      // homeDirectory isolates only custom commands; plugin storage must also be isolated, avoiding reading locally installed plugins.
      const commands = await listProtocolSlashCommands({
        // This case verifies only user/project commands; official plugin commands are covered by plugin tests, not depending on locally built assets.
        pluginDiscovery: {
          discoverPlugins: async () => ({
            commandRoots: [],
            diagnostics: [],
            hooks: {},
            mcpServers: {},
            plugins: [],
            skillRoots: [],
          }),
        },
        env: { SPARK_ENV: "test", SPARK_STORAGE_DIR: join(tempRoot, "storage") },
        homeDirectory: home,
        skipUserConfig: true,
        workingDirectory: workspace,
      });

      expect(commands.map((command) => ({ name: command.name, source: command.source }))).toEqual([
        { name: "goal", source: "builtin" },
        // `/workflow` is a builtin prompt command compiled into the CLI (builtin-workflow-command.ts). The App `/` panel
        // displays in this directory order, and the product requires workflow to follow the goal right after (docs/ui/chat-composer-action-menu.md
        // "the workflow entry"), the order decided by APP_PROTOCOL_VISIBLE_BUILTIN_SLASH_COMMAND_NAMES.
        { name: "workflow", source: "builtin" },
        { name: "compact", source: "builtin" },
        { name: "init", source: "builtin" },
        { name: "review", source: "custom" },
        { name: "ship", source: "custom" },
      ]);
      expect(commands.find((command) => command.name === "review")?.description).toBe(
        "User review",
      );
      expect(commands.find((command) => command.name === "ship")?.inputHint).toBe("/ship [target]");
      expect(commands.find((command) => command.name === "workflow")?.inputHint).toBe(
        "/workflow [what the workflow should accomplish]",
      );
    } finally {
      await rm(tempRoot, { force: true, recursive: true });
    }
  });

  it("expands prompt custom commands without taking over reserved builtins", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "forge-custom-command-prompt-"));
    const workspace = join(tempRoot, "workspace");
    const home = join(tempRoot, "home");
    const userCommands = join(home, ".spark", "commands");

    try {
      await mkdir(workspace, { recursive: true });
      await mkdir(userCommands, { recursive: true });
      await writeCommand(userCommands, "review", "Review changes", "Review $ARGUMENTS.");
      await writeCommand(userCommands, "init", "Custom init", "Should not expand.");
      await writeCommand(userCommands, "model", "Reserved model", "Should not expand.");
      await writeCommand(userCommands, "plan", "Reserved Plan action", "Should not expand.");

      const options = {
        env: { SPARK_ENV: "test", SPARK_STORAGE_DIR: join(tempRoot, "storage") },
        homeDirectory: home,
        skipUserConfig: true,
        workingDirectory: workspace,
      };
      const prompt = await resolveSparkCustomCommandPrompt("/review src packages", options);

      expect(prompt).toContain("Run custom command /review.");
      expect(prompt).toContain("Command source: user/forge.");
      expect(prompt).toContain("Review src packages.");
      await expect(resolveSparkCustomCommandPrompt("/model glm-5", options)).resolves.toBe(
        undefined,
      );
      await expect(resolveSparkCustomCommandPrompt("/plan task", options)).resolves.toBe(undefined);
      expect(resolveSparkBuiltinPromptCommand("/plan task", { workingDirectory: workspace })).toBe(
        undefined,
      );
      await expect(resolveSparkCustomCommandPrompt("/init", options)).resolves.toBe(undefined);
      await expect(resolveSparkCustomCommandPrompt("please /review", options)).resolves.toBe(
        undefined,
      );
    } finally {
      await rm(tempRoot, { force: true, recursive: true });
    }
  });

  // DWG-03: with the gray gate closed, `/workflow` must not expand. The directory side already shaved it off, but the user can still type the command name,
  // and both paths must give the same conclusion; meanwhile `workflow` is a reserved name, custom-command resolution never expands it,
  // and a user or plugin same-name command can neither supplant the builtin semantics nor bypass the gray gate.
  it("expands builtin /workflow through the builtin resolver only, gated by the feature flag", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "forge-builtin-workflow-"));
    const workspace = join(tempRoot, "workspace");
    const home = join(tempRoot, "home");
    const userCommands = join(home, ".spark", "commands");
    try {
      await mkdir(workspace, { recursive: true });
      await mkdir(userCommands, { recursive: true });
      await writeCommand(userCommands, "workflow", "Shadowing workflow", "Should not expand.");
      const options = {
        env: { SPARK_ENV: "test", SPARK_STORAGE_DIR: join(tempRoot, "storage") },
        homeDirectory: home,
        skipUserConfig: true,
        workingDirectory: workspace,
      };

      const expanded = resolveSparkBuiltinPromptCommand("/workflow ship it", {
        dynamicWorkflowEnabled: true,
        workingDirectory: workspace,
      });
      expect(expanded).toContain("Required skills: `dynamic-workflows`.");
      expect(expanded).toContain("ship it");
      expect(expanded).not.toContain("Should not expand.");
      // Absent (TUI / headless) means on; only an explicit false blocks it.
      expect(
        resolveSparkBuiltinPromptCommand("/workflow ship it", { workingDirectory: workspace }),
      ).toContain("ship it");
      expect(
        resolveSparkBuiltinPromptCommand("/workflow ship it", {
          dynamicWorkflowEnabled: false,
          workingDirectory: workspace,
        }),
      ).toBe(undefined);
      await expect(resolveSparkCustomCommandPrompt("/workflow ship it", options)).resolves.toBe(
        undefined,
      );
    } finally {
      await rm(tempRoot, { force: true, recursive: true });
    }
  });

  it("expands builtin /init into the workspace AGENTS.md prompt", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "forge-builtin-init-"));
    const workspace = join(tempRoot, "workspace");

    try {
      await mkdir(workspace, { recursive: true });
      const prompt = resolveSparkBuiltinPromptCommand("/init include pnpm scripts", {
        workingDirectory: workspace,
      });

      expect(prompt).toContain("built-in /init command");
      expect(prompt).toContain("AGENTS.md");
      expect(prompt).toContain(join(workspace, "AGENTS.md"));
      expect(prompt).toContain(join(workspace, ".spark", "AGENTS.md"));
      expect(prompt).toContain(join(workspace, ".agents", "AGENTS.md"));
      expect(prompt).toContain("they already have an instructions file");
      expect(prompt).not.toContain("Do not create CLAUDE.md or AGNENTS.md");
      expect(prompt).toContain("include pnpm scripts");
      expect(resolveSparkBuiltinPromptCommand("/review", { workingDirectory: workspace })).toBe(
        undefined,
      );
      expect(
        resolveSparkBuiltinPromptCommand("please /init", { workingDirectory: workspace }),
      ).toBe(undefined);
    } finally {
      await rm(tempRoot, { force: true, recursive: true });
    }
  });

  it("hands plugin shell blocks to the model with the plugin root resolved", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "forge-plugin-command-shell-"));
    const workspace = join(tempRoot, "workspace");
    const pluginRoot = join(tempRoot, "ralph-loop");
    const commandsRoot = join(pluginRoot, "commands");
    const pluginDataRoot = join(tempRoot, "plugins");
    const configPath = join(tempRoot, "config.json");

    try {
      await mkdir(commandsRoot, { recursive: true });
      await mkdir(join(pluginRoot, ".claude-plugin"), { recursive: true });
      await writeFile(
        join(pluginRoot, ".claude-plugin", "plugin.json"),
        JSON.stringify({ name: "ralph-loop", version: "1.0.0" }),
      );
      await writeCommand(
        commandsRoot,
        "ralph-loop",
        "Start Ralph",
        [
          "Before",
          "```!",
          'echo "${CLAUDE_PLUGIN_ROOT}/scripts/setup-ralph-loop.sh" "$ARGUMENTS" "$CLAUDE_PROJECT_DIR"',
          "```",
          "After",
        ].join("\n"),
      );
      await writeFile(
        configPath,
        JSON.stringify({
          plugins: {
            dirs: [pluginRoot],
            enabled: true,
          },
          storage: {
            dir: pluginDataRoot,
          },
        }),
      );

      // Project config strips plugins.dirs (a workspace cannot introduce plugin root directories), so test plugins load only via user config;
      // homeDirectory points at a temp directory, not reading local user commands.
      const prompt = await resolveSparkCustomCommandPrompt("/ralph-loop build demo", {
        env: { SPARK_ENV: "test", SPARK_STORAGE_DIR: join(tempRoot, "storage") },
        homeDirectory: join(tempRoot, "home"),
        userConfigPath: configPath,
        workingDirectory: workspace,
      });

      expect(prompt).not.toContain("```!");
      expect(prompt).toContain(`the /ralph-loop command file (user/plugin), not from Forge.`);
      // The command text carries "/scripts/..." itself, so expectations must not join() platform separators; workspace variables come from the Bash environment, kept verbatim.
      // On Windows plugin paths are rewritten to forward slashes, and expectations convert by the same rule; POSIX paths unaffected.
      expect(prompt).toContain(
        `\`\`\`bash\necho "${pluginRoot.replaceAll("\\", "/")}/scripts/setup-ralph-loop.sh" "build demo" "$CLAUDE_PROJECT_DIR"\n\`\`\`\n`,
      );
    } finally {
      await rm(tempRoot, { force: true, recursive: true });
    }
  });

  it("hands session variables to Bash and reports missing skill context without execution", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "forge-command-runtime-context-"));
    const home = join(tempRoot, "home");
    const commands = join(home, ".spark", "commands");
    try {
      await mkdir(commands, { recursive: true });
      for (const variable of ["CLAUDE_SESSION_ID", "CLAUDE_SKILL_DIR"]) {
        await writeCommand(commands, "runtime-context", "Runtime context", [
          "```!", `echo \"$${variable}\"`, "```",
        ].join("\n"));
        const prompt = await resolveSparkCustomCommandPrompt("/runtime-context", {
          env: { SPARK_ENV: "test", SPARK_STORAGE_DIR: join(tempRoot, "storage") },
          homeDirectory: home,
          skipUserConfig: true,
          workingDirectory: tempRoot,
        });
        if (variable === "CLAUDE_SESSION_ID") {
          expect(prompt).toContain(`echo \"$${variable}\"`);
          expect(prompt).toContain("```bash");
        } else {
          expect(prompt).toContain("was not run");
          expect(prompt).toContain("$CLAUDE_SKILL_DIR, which cannot be resolved here");
        }
        expect(prompt).not.toContain("```!");
      }
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });
});

async function writeCommand(
  directory: string,
  name: string,
  description: string,
  body: string,
  extraFrontmatter: string[] = [],
): Promise<void> {
  await writeFile(
    join(directory, `${name}.md`),
    ["---", `description: ${description}`, ...extraFrontmatter, "---", "", body].join("\n"),
  );
}
