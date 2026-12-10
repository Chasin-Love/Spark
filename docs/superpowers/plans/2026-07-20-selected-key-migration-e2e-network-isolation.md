# SelectedKey Migration E2E Network Isolation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make I32-I34 use a local fake credentials fixture with no active OAuth, avoiding App reload requests to the real Z.AI network.

**Architecture:** Use a pure function to pick credentials by the current worker spec: selectedKey migration keeps only the legacy fake `auth_token`, other specs keep merging the default restored OAuth credentials. WDIO keeps the existing priority of the readiness/recovery special fixtures.

**Tech Stack:** TypeScript、Vitest、WebdriverIO、Electron E2E。

## Global Constraints

- Keep the real App reload and local `setting.json` migration in I32-I34.
- Do not change the product OAuth/provider network logic.
- Do not change the default OAuth fixture of other E2E workers.
- Use `rtk` for shell commands and `apply_patch` for edits.

---

### Task 1: Define the credentials fixture selection with TDD

**Files:**

- Create: `packages/desktop/test/e2e/helpers/e2e-startup-credentials.ts`
- Create: `packages/desktop/test/e2eStartupCredentials.test.ts`

**Interfaces:**

- Consumes: `workerSpecsContain(specs: string[], marker: string): boolean`
- Produces: `createE2EStartupCredentialSeed(params): Record<string, string>`

- [ ] Add unit tests: the target spec must get `{ auth_token: "fake-auth-token" }`, and an ordinary spec must keep the restored OAuth fields.
- [ ] Run `rtk pnpm exec vitest run packages/desktop/test/e2eStartupCredentials.test.ts` and confirm RED from the missing helper.
- [ ] Implement: when `conversation-session-model-provider-selected-key-migration.test.ts` matches, return only the legacy seed; otherwise return the merge of the legacy seed and the restored OAuth seed.
- [ ] Re-run the focused test and confirm 2 tests pass.

Implementation signature:

```ts
export function createE2EStartupCredentialSeed(params: {
  specs?: string[];
  legacyAuthToken: string;
  restoredOAuthCredentials: Record<string, string>;
}): Record<string, string>;
```

### Task 2: Wire into WDIO and verify real E2E

**Files:**

- Modify: `packages/desktop/wdio.conf.ts`
- Verify: `packages/desktop/test/e2e/conversation-session/conversation-session-model-provider-selected-key-migration.test.ts`

**Interfaces:**

- Consumes: `createE2EStartupCredentialSeed`
- Produces: the I32-I34 worker's `credentials.json` contains no OAuth active provider/access token/user info/JWT

- [ ] Call the pure function in the WDIO default credential branch; the priority of the readiness `{}` and corrupt recovery fixtures is unchanged.
- [ ] Run the focused Vitest and `@spark/desktop typecheck:e2e`.
- [ ] Run the whole I32-I34 spec, requiring 3/3 to pass.
- [ ] Search that run's log for `model-provider.refreshCodingPlanApiKey`, `billing/balance`, `api/biz/customer/getCustomerInfo`, requiring no matches.
- [ ] Run `rtk pnpm typecheck`, `rtk pnpm lint`, `rtk git diff --check`.
- [ ] Commit `fix(desktop-e2e): isolate selected-key migration from network`.
