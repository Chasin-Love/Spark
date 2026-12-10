# 08 · Skills and Custom Commands

A Skill is a task description loaded on demand; it does not automatically add operating system permissions. The commands in a skill are still constrained by the current tools, permissions and run environment.

## Write a skill

Create `.agents/skills/greet/SKILL.md` in the project:

```markdown
---
name: greet
description: Use when the user asks for a greeting, greet in one sentence.
---

Please greet the user in one sentence, and add READY at the end.
```

The current default discovery paths include the user and project `.spark/skills` and `.agents/skills`. In a Git workspace the skill directories are looked up up to the worktree root; a sibling `.spark` takes precedence over `.agents`. Enabled plugins can also contribute skills. Duplicate names and the metadata budget affect the final visible set, so use the list to check the sources:

```sh
spark skills list --cwd /absolute/path/to/project --json
spark commands list --cwd /absolute/path/to/project --json
```

`skills.roots` can add skill root directories. `features.skill` in the run config, `skills.enabled`, the plugin enabled state and the single-item overrides all affect the result. After modifying, verify with a new process; do not treat a SKILL.md on disk as loaded.

## Invocation and custom commands

An ordinary prompt can describe a task and let the model use it per the skill description; the explicit invocation format and whether a command exists are as in `commands list`, `skills list` and the help of the corresponding build. A `commands/hello.md` in a plugin can define a custom slash command:

```markdown
---
description: A short greeting
argument-hint: "[name]"
---

Please say a greeting to $ARGUMENTS.
```

After the plugin is loaded you can use `forge --prompt "/hello reader"`. A custom command is expanded into an instruction that takes part in the model call, and should not be confused with the output of a locally returned command such as `/help`.

Batch tasks should pin the skill version and the enabled list. When a no-skill control group is needed, also check the user directory, the project directory and the plugin contributions, to avoid the development machine environment polluting the result.
