# Vercel React Best Practices Skill

## Background

The project-level Agent skills directory gains Vercel's official `react-best-practices` skill, for referencing Vercel's performance optimization rules while writing, reviewing or refactoring React / Next.js code.

## Source

- Repo: `vercel-labs/agent-skills`
- Path: `skills/react-best-practices`
- Skill name: `vercel-react-best-practices`

## Install Location

Installed inside the project:

```text
.agents/skills/react-best-practices
```

This keeps the skill under project version control, independent of any single developer's global `~/.codex/skills`.

## Usage Boundary

- Applies to React components, Next.js pages, data fetching, bundle optimization, rendering performance and re-render optimization tasks.
- When changing `packages/ui` code, the UI, logging, i18n and multi-end compatibility constraints in the root `DESIGN.md` and current `AGENTS.md` still take priority.
- The skill only offers React / Next.js performance practice references; it does not replace project-level constraints such as architecture boundaries, remote-control chains and Workspace Identity.
