# Chinese Localization of Slash Command and Official Plugin Descriptions

## Background

The `/` panel merges the Spark Agent's visible slash commands with enabled skills. Built-in command descriptions come from the protocol command table; official plugins' command, skill and MCP tool descriptions come from the plugin package's own metadata and MCP server registration info.

## Goal

- In the Chinese UI, the built-in `/compact` and `/goal` descriptions must show Chinese.
- Official plugins' command frontmatter `description` must be Chinese.
- Official plugins' skill frontmatter `description` must be Chinese.
- Official plugins' MCP tool `title`, `description` and parameter `describe(...)` must be Chinese, so the tool list stops showing English descriptions.

## Boundaries

- User-defined commands, user/workspace skills and third-party plugins keep their original descriptions untranslated, showing the author-provided copy.
- Built-in commands keep the protocol-layer compatibility fields; the UI overrides stable built-in commands' descriptions per the current locale.
- Official plugins currently have no per-locale manifest/frontmatter protocol, so official resources' display descriptions are written directly in Chinese.

## Acceptance

- In the Chinese `/` panel, `/compact` and `/goal` no longer show English descriptions.
- The official plugins' `android-dev`, `ios-dev`, `control-browser`, `docx`, `pdf`, `skill-creator` skill descriptions are Chinese.
- The official plugins' `android-dev` and `ios-dev` command descriptions are Chinese.
- The Android Emulator and iOS Simulator MCP tools' titles, descriptions and parameter descriptions are Chinese.
