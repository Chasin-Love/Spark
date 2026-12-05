# Spark CLI User Guide

This guide is for users who build the CLI from the open-source repo, and focuses on non-interactive calls, extension config and task evaluation. The TUI launched with no arguments can also be used for interactive operation. This document is maintained with the source; do not judge two builds to have the same capabilities merely from the `0.16.x` version number.

## Where to start

1. [Quick Start](01-quickstart.md): build from source, the executable, self-check and the first call.
2. [Command-Line Reference](02-cli-reference.md): parameters, output formats and exit codes.
3. [Configuration](03-config.md): run config, personal model config, old config migration and environment variables.
4. [Tools and Evaluation Config](04-tools.md): tool visibility, non-interactive limits and evaluation boundaries.
5. [Permissions](05-permissions.md): permission modes, denial behavior and execution evidence.
6. [Sessions](06-sessions.md): create, resume, goals, usage and persistence.
7. [MCP](07-mcp.md): connect external tool services.
8. [Skills](08-skills.md): skill discovery, invocation and custom commands.
9. [Hooks](09-hooks.md): lifecycle scripts and workspace trust.
10. [Plugins](10-plugins.md): install, marketplace, local plugins and data directory.
11. [Instructions and Memory](11-memory.md): `AGENTS.md`, memory isolation and extraction.
12. [Troubleshooting](12-troubleshooting.md): startup, config, permission and output problems.
13. [Batch Tasks and Run Records](13-automation.md): reproducible runs, result judgment and trajectory export.

## Version and verification

Each run should save at least `zcode --version`, `zcode doctor --json`, and the build commit number or the binary SHA-256. Record the plugin versions, the model ID, the model config and the task workspace. The model catalog or the plugin marketplace may update independently, so the same CLI version does not mean the same run conditions.

This guide describes the current source interface. Old builds may lack `--workflow-mode`, or still use the old model config. First use the small self-check of the corresponding section to determine the capability; `--help` may not show all the parameters the parser supports, so the help text alone cannot be used to decide.

This check was dated 2026-10-14. For the specific verification scope and the unverified items see the [run records](13-automation.md#验证范围).

## Scope of the open-source build

A source build needs the workspace dependencies and run resources of this repo. Do not assume that copying only `spark.cjs` leaves the plugins, model config and native tool resources complete. Computer Use uses a placeholder implementation in the open-source export, so it cannot be claimed on that basis that the open-source build has complete native desktop control. Browser Use is an independent capability, and still needs an available Chrome/Chromium and the corresponding plugin.

The service addresses, API Keys, model IDs and absolute paths in the examples must be replaced with your own values. The examples do not provide usable credentials. The generic model interface config and the account login are different entries, and should be chosen according to the provider actually used.
