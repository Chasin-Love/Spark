# Skills Product Document

## 1. Purpose of this document

This document defines the product design of the `Skills` capability in Spark. The goal is to reuse and localize the skill system already validated in the sibling `z-work` project, forming a skills product plan that is implementable, operable and extensible.

## 2. Background and problems

The current Agent already has many capabilities on complex tasks, but has three core problems:

- Scattered capabilities: users do not know "what can be done now";
- Experience cannot be reused: team processes are hard to turn into callable capabilities;
- Context congestion: injecting all instructions at once raises token cost and lowers stability.

The core value of `Skills` is to package "professional capability + process + resources" into capability units that can be discovered and activated on demand, reducing prompt burden and improving task completion rate and consistency.

## 3. Product goals

- Build a unified skill discovery and activation mechanism that supports on-demand loading;
- Let personal skills and team skills coexist, with clear priority;
- Let skills bind scripts, templates and reference material to form a complete workflow;
- Provide low-cost entry points in the UI (such as the `$` trigger in the input box) and a manageable panel;
- Ensure the activation process is auditable, authorizable and reversible.

## 4. Non-goals (current stage)

- No cross-platform online skill marketplace in v1;
- No complex billing system in v1;
- No automatic execution of high-risk external operations in v1 (user confirmation is still required by default).

## 5. Target users and core scenarios

- **Individual developers**: install and reuse skills such as "code review / doc generation / release check";
- **Team engineers**: turn team SOPs into a shared skill directory;
- **Platform maintainers**: control quality and risk through skill governance (enable/disable/version).

Typical scenarios:

- After a new member takes over a repo, quickly run the standard process through skills;
- When handling repeated tasks, directly call existing skill templates;
- In complex multi-step tasks, the Agent automatically decides and activates a matching skill.

## 6. Terminology

- **Skill**: a directory centered on `SKILL.md`, containing metadata, execution instructions and optional resources;
- **Skill Catalog**: the list of skills visible to the current session;
- **Skill Activation**: the process of going from "visible" to "loaded and executable";
- **Skill Scope**: the range in which a skill takes effect, with two levels: workspace and user.

## 7. Information architecture and directory conventions

Following z-work, the following directory conventions are used:

- `workspace skills`: `<repo>/.agents/skills/` (compatible alias directory)
- `user skills`：`~/.agents/skills/`
- `extension skills`: built into extension packages (later version)

Recommended structure of each skill:

```text
my-skill/
├── SKILL.md
├── scripts/
├── references/
└── assets/
```

`SKILL.md` is required, and at least contains:

- `name`: unique skill identifier (recommended to match the directory name);
- `description`: trigger scenarios and capability description (used for discovery and matching);
- `body`: execution rules, process and boundary constraints after activation.

## 8. Skill discovery and priority

Plugin skills take the manifest's `skills` declaration as the entry; the default `skills/` is used only when undeclared, and an empty array means
no skills are loaded. When an entry itself has `SKILL.md` only itself is loaded, and skills in its attached directories are not implicitly discovered;
child skills need a separately declared entry. The settings page and the Agent both obey this single-skill boundary, and personal and project skills keep
using the original scan scope. The Agent checks one level of subdirectories for a collection entry, and the settings page keeps the existing grouped directory traversal.

At session start the system loads only lightweight metadata (name + description), not the full body. During a session, added or removed skills, plugin enable/disable and settings page disabling take effect on the next model request; see [Skill live catalog](./skills-live-catalog.md) for the rules.

Discovery priority:

1. Workspace
2. User
3. Extension

A same-name skill from a higher priority overrides a lower one, so that team rules can override personal defaults.

## 9. Activation mechanism (core flow)

1. The user starts a task;
2. The Agent matches skill descriptions against the task semantics;
3. On a hit it sends an activation request (showing skill name, purpose, path, permission scope);
4. After user confirmation it loads the `SKILL.md` body and directory resources;
5. The skill enters the session's active state, and execution prefers to follow the skill process;
6. The active state expires when the session ends (re-activated on demand next time).

Design principles:

- **Progressive disclosure**: metadata first, body later;
- **Explicit authorization**: a confirmation point for the user before activation;
- **Least privilege**: open only the access scope the skill directory needs.

## 10. Interaction design (MVP)

### 10.1 Input entry

Keep a skill entry hint in the chat input box (such as `$ for skills` / `$ 使用技能` ("$ use skills")), lowering the learning cost.

### 10.2 Skills panel

Provide a `Skills` panel, supporting at least:

- List view (name, description, source, status);
- Enable/disable;
- Scope switching (workspace / user);
- Manual refresh of discovery results.

### 10.3 Command entry (optional)

Keep the `/skills` command-style management capability for batch operations by advanced users.

## 11. Security and governance

- Activation audit: record skill name, source, activation time, initiating task;
- Risk isolation: high-risk skills need a second confirmation;
- Version governance: show source and version info when a same-name skill is overridden;
- Fallback strategy: on activation failure automatically degrade to no-skill mode, so the task can continue.

## 12. Success metrics

After launch, focus on observing:

- `Skill trigger rate`: share of tasks in which a skill took part;
- `Skill task success rate`: first-time completion rate after a skill is activated;
- `Average execution time`: whether time for similar tasks decreases;
- `Repeated-operation reduction rate`: reduction of manual steps in standard processes;
- `User satisfaction`: feedback on skill usability and controllability.

## 13. Milestone suggestions

- **M1 (basic capability)**: directory discovery, metadata injection, manual activation;
- **M2 (manageable)**: list page + enable/disable + scope management;
- **M3 (intelligent)**: automatic match activation, activation audit, risk grading;
- **M4 (ecosystem)**: extension sources, import/export, marketized team templates.

## 14. Open questions

- On skill conflicts, whether to support a "merge strategy" rather than simple override;
- Under multi-session concurrency, whether skill state needs session-level isolated display;
- How to define skill directory sync and permission policy in remote mode;
- Whether to automatically evaluate and rank skill execution effects.
