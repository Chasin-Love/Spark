# Implementation Plan for 11 Directly Fixable E2E Failures

> Basis: `docs/superpowers/specs/2026-07-17-e2e-direct-failure-repairs-design.md`

1. Add failing tests for the WDIO Coding Plan mock spec gate, and add the two formal Turbo recovery/switch specs.
2. Add Anthropic `/messages` contract tests for the restart/settings DeepSeek fixture, update the I25/I29 main responses and necessary title responses, and run fixture check.
3. Add stable `data-permission-option-kind` unit tests and implementation for permission options, and update the E2E helper and the refresh case's behavior assertions.
4. Confirm queue admission works with runtime toast evidence, and fix assertions that only match English to cover both Chinese and English workspace locales.
5. Add pure-function tests for the prepend DOM anchor delta: capture the anchor before loadOlder fires, and correct the anchor first in the prepend layout effect.
6. Run the affected unit tests, E2E fixture check, `pnpm typecheck` and `pnpm lint`; review the diff, then commit as a Conventional Commit.
