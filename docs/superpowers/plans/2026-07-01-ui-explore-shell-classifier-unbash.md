# UI Explore Shell Classification unbash Alignment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** replace the Bash regex string-scanning logic in the UI Explore aggregation with the CLI-sourced `unbash` AST analysis, avoiding real executed commands like `pnpm install ... | tail -5` being mis-displayed under the "Explore" group.

**Architecture:** extract the browser-safe Bash parsing, read-only policy and Explore display classification into the `@spark/shared/shell` subpath, with both CLI core and UI depending on shared pure functions. Node-only git runtime guards stay in `@spark/core`, avoiding `node:fs` / `node:path` entering the Web/mobile bundle. The UI's PowerShell classification keeps its existing rules; only Unix shell / Bash / sh / zsh commands switch to the shared classifier.

**Tech Stack:** TypeScript, Vitest, `unbash@4.0.1`, `@spark/shared`, `@spark/core`, React UI tool-call aggregation.

## Global Constraints

- This is a UI display-classification bugfix; it does not change Bash runtime execution, permissions, sandbox, session stream, desktop continuous or web remote replayable semantics.
- It touches `packages/ui`; the root `DESIGN.md` must be read and followed before implementation; this plan does no visual redesign.
- The UI layer must not directly depend on `apps/spark-cli/packages/core` or `@spark/core`.
- Node-only runtime guards (e.g. the logic reading `.git`) must not be exported from the shared top level or browser-facing subpaths.
- `packages/ui/src/lib/toolCallAggregation.ts` stays an aggregation entry only; the real fix belongs in `packages/ui/src/lib/exploreToolCall.ts` and the shared classifier.
- Import paths stay absolute; the UI imports from `@spark/shared/shell`, with no cross-boundary relative paths.
- Comments are in Chinese, only explaining the bug's cause and boundaries, no vacuous comments.
- No automatic commit; commit only when the user explicitly asks for it in the current task. After implementation, a Conventional Commits message suggestion may be given.
- Verification must run at least targeted Vitest, `pnpm typecheck` and `pnpm lint`; if the Web build cannot run completely, the delivery notes must list the reason and risks.

---

## Phase 0: Scope Lock and Current-state Reproduction

### Task 0.1: Lock the Misjudgment Chain and Immutable Boundaries

**Files:**
- Read: `DESIGN.md`
- Read: `docs/ui/tool-display-rendering.md`
- Read: `packages/ui/src/lib/exploreToolCall.ts`
- Read: `packages/ui/src/lib/toolCallAggregation.ts`
- Read: `apps/spark-cli/packages/core/src/tool/handlers/bash-command-parser.ts`
- Read: `apps/spark-cli/packages/core/src/tool/handlers/bash-semantics.ts`

**Interfaces:**
- Consumes: the current UI aggregation entry `shouldAggregateToolCall(toolCall)`.
- Produces: an explicit fix boundary: only change shell display classification, not runtime execution or permissions.

- [ ] **Step 1: Read the UI design constraints**

Run:

```bash
sed -n '1,220p' DESIGN.md
```

Expected: confirm this change has no visual-style changes; if UI components are changed in this implementation, desktop/Web/mobile, light/dark themes and i18n compatibility must be kept.

- [ ] **Step 2: Read the existing UI display-semantics doc**

Run:

```bash
sed -n '28,44p' docs/ui/tool-display-rendering.md
```

Expected: confirm the semantic boundary is "read-only probe commands enter Explore, non-probe commands stay standalone Run / shell tool".

- [ ] **Step 3: Reproduce the current misclassification**

Run:

```bash
node <<'NODE'
const command = 'eval "$(fnm env --shell bash 2>/dev/null)"; cd /d/aai-projects/www-aicodezen && pnpm install --ignore-workspace 2>&1 | tail -5';
const EXECUTE_READ_COMMAND_RE = /\b(rg|grep|find|ls|cat|head|tail|wc|stat|pwd|which|readlink|tree|sed\s+-n|get-childitem|gci|dir|get-content|gc|type|select-string|sls|get-location|test-path|resolve-path)\b|^git\s+(status|log|show|diff)\b/i;
const EXECUTE_WRITE_COMMAND_RE = /\b(sed\s+-i|perl\s+-pi|tee|mv|cp|rm|mkdir|rmdir|touch|truncate|chmod|chown|remove-item|del|erase|set-content|add-content|clear-content|out-file|new-item|move-item|copy-item|rename-item|set-item)\b|^git\s+(add|commit|rm|mv|checkout|switch|restore|reset|clean|revert|cherry-pick|merge|rebase)\b/i;
const SHELL_REDIRECT_WRITE_RE = /(^|[^\d<])>>?\s*\S|&>\s*\S/i;
const segments = command.split(/&&|\|\||;/g).map((segment) => segment.trim()).filter(Boolean);
const result = segments.some((segment) => EXECUTE_WRITE_COMMAND_RE.test(segment))
  ? false
  : segments.some((segment) => SHELL_REDIRECT_WRITE_RE.test(segment))
    ? false
    : segments.some((segment) => EXECUTE_READ_COMMAND_RE.test(segment));
console.log(JSON.stringify({ segments, result }, null, 2));
NODE
```

Expected: `result` is `true`, and the third segment is hit by the read-command regex because it contains `tail -5`.

- [ ] **Step 4: Use core's existing dist to verify the same command is not a probe in CLI semantics**

Run:

```bash
node --input-type=module <<'NODE'
import { isRuntimeReadOnlyBashCommand, isSearchOrReadBashCommand } from './apps/spark-cli/packages/core/dist/tool/handlers/bash-semantics.js';
const command = 'eval "$(fnm env --shell bash 2>/dev/null)"; cd /d/aai-projects/www-aicodezen && pnpm install --ignore-workspace 2>&1 | tail -5';
console.log({
  readOnly: isRuntimeReadOnlyBashCommand(command),
  searchOrRead: isSearchOrReadBashCommand(command),
});
NODE
```

Expected:

```text
{
  readOnly: false,
  searchOrRead: { isList: false, isRead: false, isSearch: false }
}
```

---

## Phase 1: Extract the browser-safe shell shared module

### Task 1.1: Add the `@spark/shared/shell` subpath and dependency ownership

**Files:**
- Modify: `packages/shared/package.json`
- Modify: `apps/spark-cli/packages/core/package.json`
- Modify: `pnpm-lock.yaml`
- Create: `packages/shared/src/shell/index.ts`

**Interfaces:**
- Produces: the `@spark/shared/shell` subpath, imported by UI and core.
- Produces: shared owns the `unbash@4.0.1` direct dependency.
- Consumes: core uses the shared shell helpers through a workspace dependency.

- [ ] **Step 1: Modify shared package exports and dependencies**

Edit `packages/shared/package.json`:

```json
{
  "name": "@spark/shared",
  "private": true,
  "type": "module",
  "exports": {
    ".": "./src/index.ts",
    "./forgeEndpoint": "./src/forgeEndpoint.ts",
    "./shell": "./src/shell/index.ts"
  },
  "dependencies": {
    "unbash": "4.0.1",
    "zod": "^4.3.6"
  },
  "scripts": {
    "lint": "oxlint",
    "lint:fix": "oxlint --fix"
  },
  "devDependencies": {
    "typescript": "^6.0.2"
  }
}
```

- [ ] **Step 2: Modify core package dependencies**

Edit `apps/spark-cli/packages/core/package.json` dependencies:

```json
{
  "dependencies": {
    "@spark/contracts": "workspace:*",
    "@spark/shared": "workspace:*",
    "@spark/shared-types": "workspace:*",
    "cheerio": "^1.0.0",
    "diff": "^9.0.0"
  }
}
```

Expected: `unbash` is no longer a direct dependency of `@spark/core`, avoiding the parser's ownership staying in agent core.

- [ ] **Step 3: Create the shared shell entry**

Create `packages/shared/src/shell/index.ts`:

```ts
export * from "./bash-command-parser.js";
export * from "./bash-display-classifier.js";
export * from "./bash-readonly-policy.js";
export type * from "./bash-readonly-policy-types.js";
```

- [ ] **Step 4: Update the lockfile**

Run:

```bash
pnpm install --lockfile-only
```

Expected: in `pnpm-lock.yaml`, `@spark/shared` directly depends on `unbash@4.0.1`, and `@spark/core` no longer lists `unbash` directly.

### Task 1.2: Move the browser-safe Bash parser and readonly policy

**Files:**
- Move: `apps/spark-cli/packages/core/src/tool/handlers/bash-command-parser.ts` -> `packages/shared/src/shell/bash-command-parser.ts`
- Move: `apps/spark-cli/packages/core/src/tool/handlers/bash-readonly-policy*.ts` -> `packages/shared/src/shell/`
- Modify: moved `packages/shared/src/shell/bash-readonly-policy-argv.ts`
- Test: `packages/shared/test/bashCommandParser.test.ts`

**Interfaces:**
- Produces: `analyzeBashCommand(command: string): BashCommandAnalysis`
- Produces: `isBashCommandPermissionSafe(analysis: BashCommandAnalysis): boolean`
- Produces: `evaluateBashReadonlyPolicy(commandPart, options?): boolean | undefined`
- Produces: `hasKnownBashWriteOption(commandPart): boolean`

- [ ] **Step 1: Move the parser and policy files**

Run:

```bash
mkdir -p packages/shared/src/shell
git mv apps/spark-cli/packages/core/src/tool/handlers/bash-command-parser.ts packages/shared/src/shell/bash-command-parser.ts
for file in apps/spark-cli/packages/core/src/tool/handlers/bash-readonly-policy*.ts; do git mv "$file" packages/shared/src/shell/; done
```

Expected: only the shared version of the parser and `bash-readonly-policy*` files remains; `apps/spark-cli/packages/core/src/tool/handlers/bash-git-runtime-safety.ts` is not moved.

- [ ] **Step 2: Remove the readonly policy's Node-only `process.platform` dependency**

Edit `packages/shared/src/shell/bash-readonly-policy-argv.ts`, changing the function signature to:

```ts
import type { BashCommandInvocation } from "./bash-command-parser.js";

export interface BashReadonlyPolicyOptions {
  readonly platform?: string;
}

export function evaluateBashReadonlyPolicy(
  commandPart: BashCommandInvocation,
  options: BashReadonlyPolicyOptions = {},
): boolean | undefined {
  const platform = options.platform ?? "browser";
  if (!areEnvAssignmentsAllowed(commandPart)) return false;
  if (!areRedirectsAllowed(commandPart)) return false;

  const argv = stripSafeCommandWrappers(commandPart.argv);
  if (argv.length === 0) return false;
  if (argv.some(isUnsafeWindowsUncPath)) return false;
  if (argv[0] === "git") return isGitReadOnlyCommand(argv);

  const directArgvResult = evaluateDirectReadonlyArgv(argv);
  if (directArgvResult !== undefined) return directArgvResult;

  const prefixPolicyResult = evaluateReadonlyPrefixPolicy(argv, commandPart.commandText);
  if (prefixPolicyResult !== undefined) return prefixPolicyResult;

  if (READONLY_ALLOW_ANY_ARG_COMMANDS.has(argv[0] ?? "")) return true;
  if (platform === "win32" && argv[0] === "xargs") return undefined;

  const policy = READONLY_COMMAND_POLICIES.get(argv[0] ?? "");
  if (!policy) return undefined;
  if (argv[0] === "cd" && argv.length > 2) return false;
  if (policy.additionalCommandIsDangerousCallback?.(commandPart.commandText, argv.slice(1)))
    return false;
  if (!isArgvAllowedByPolicy(argv, policy, argv[0] ?? "")) return false;
  if (policy.regex && !policy.regex.test(commandPart.commandText)) return false;
  return true;
}
```

Keep the existing helper functions below this block unchanged unless TypeScript points out an import ordering issue.

- [ ] **Step 3: Export policy options**

Edit `packages/shared/src/shell/bash-readonly-policy.ts`:

```ts
export {
  evaluateBashReadonlyPolicy,
  hasKnownBashWriteOption,
  type BashReadonlyPolicyOptions,
} from "./bash-readonly-policy-argv.js";
export { isSedInPlaceOption } from "./bash-readonly-policy-callbacks.js";
```

- [ ] **Step 4: Add parser regression test**

Create `packages/shared/test/bashCommandParser.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { analyzeBashCommand } from "../src/shell/bash-command-parser.js";

describe("bash command parser", () => {
  it("keeps pipeline stages separate so output filters do not hide mutating commands", () => {
    const analysis = analyzeBashCommand(
      'eval "$(fnm env --shell bash 2>/dev/null)"; cd /d/aai-projects/www-aicodezen && pnpm install --ignore-workspace 2>&1 | tail -5',
    );

    expect(analysis.commands.map((command) => command.name)).toEqual([
      "eval",
      "cd",
      "pnpm",
      "tail",
    ]);
    expect(analysis.commands.map((command) => command.operatorBefore ?? "start")).toEqual([
      "start",
      "sequence",
      "&&",
      "|",
    ]);
    expect(analysis.hasDynamicWords).toBe(true);
    expect(analysis.commands[2]?.redirects).toEqual([
      {
        fileDescriptor: 2,
        operator: ">&",
        target: "1",
      },
    ]);
  });
});
```

- [ ] **Step 5: Run parser test and confirm it passes**

Run:

```bash
pnpm exec vitest run packages/shared/test/bashCommandParser.test.ts
```

Expected: PASS.

---

## Phase 2: Shared Bash Explore Display Classification

### Task 2.1: Add the Bash display classifier

**Files:**
- Create: `packages/shared/src/shell/bash-display-classifier.ts`
- Test: `packages/shared/test/bashDisplayClassifier.test.ts`

**Interfaces:**
- Produces:
  - `classifyBashCommandForExplore(command: string, options?: BashExploreClassifierOptions): BashExploreClassification`
  - `BashExploreClassification` with `isExplore`, `isSearch`, `isRead`, `isList`, `reason`
- Consumes:
  - `analyzeBashCommand`
  - `isBashCommandPermissionSafe`
  - `evaluateBashReadonlyPolicy`
  - `hasKnownBashWriteOption`

- [ ] **Step 1: Add classifier implementation**

Create `packages/shared/src/shell/bash-display-classifier.ts`:

```ts
import {
  analyzeBashCommand,
  isBashCommandPermissionSafe,
  type BashCommandInvocation,
} from "./bash-command-parser.js";
import {
  evaluateBashReadonlyPolicy,
  hasKnownBashWriteOption,
  type BashReadonlyPolicyOptions,
} from "./bash-readonly-policy.js";

export type BashExploreClassificationReason =
  | "empty"
  | "unsafe-syntax"
  | "write-command"
  | "non-readonly-command"
  | "non-explore-command"
  | "read-only-explore";

export interface BashExploreClassification {
  readonly isExplore: boolean;
  readonly isList: boolean;
  readonly isRead: boolean;
  readonly isSearch: boolean;
  readonly reason: BashExploreClassificationReason;
}

export type BashExploreClassifierOptions = BashReadonlyPolicyOptions;

const EMPTY_CLASSIFICATION: BashExploreClassification = {
  isExplore: false,
  isList: false,
  isRead: false,
  isSearch: false,
  reason: "empty",
};

const SEARCH_COMMANDS = new Set(["ag", "ack", "egrep", "fgrep", "grep", "locate", "rg"]);
const READ_COMMANDS = new Set([
  "awk",
  "cat",
  "cut",
  "file",
  "head",
  "jq",
  "less",
  "more",
  "pwd",
  "sed",
  "sort",
  "stat",
  "strings",
  "tail",
  "tr",
  "uniq",
  "wc",
  "which",
  "whereis",
  "yq",
]);
const LIST_COMMANDS = new Set(["du", "find", "ls", "tree"]);
const NEUTRAL_COMMANDS = new Set(["", ":", "cd", "echo", "false", "printf", "true"]);

export function classifyBashCommandForExplore(
  command: string,
  options: BashExploreClassifierOptions = {},
): BashExploreClassification {
  const analysis = analyzeBashCommand(command);
  if (analysis.commands.length === 0) return { ...EMPTY_CLASSIFICATION };
  if (!isBashCommandPermissionSafe(analysis)) {
    return { ...EMPTY_CLASSIFICATION, reason: "unsafe-syntax" };
  }

  let isList = false;
  let isRead = false;
  let isSearch = false;
  let sawExploreCommand = false;

  for (const commandPart of analysis.commands) {
    if (hasKnownBashWriteOption(commandPart)) {
      return { ...EMPTY_CLASSIFICATION, reason: "write-command" };
    }
    if (evaluateBashReadonlyPolicy(commandPart, options) !== true) {
      return { ...EMPTY_CLASSIFICATION, reason: "non-readonly-command" };
    }

    const displayCommand = resolveDisplayCommand(commandPart);
    if (NEUTRAL_COMMANDS.has(displayCommand)) {
      continue;
    }

    const bucket = classifyDisplayCommand(displayCommand, commandPart.argv);
    if (!bucket) {
      return { ...EMPTY_CLASSIFICATION, reason: "non-explore-command" };
    }

    sawExploreCommand = true;
    isList ||= bucket === "list";
    isRead ||= bucket === "read";
    isSearch ||= bucket === "search";
  }

  if (!sawExploreCommand) {
    return { ...EMPTY_CLASSIFICATION, reason: "non-explore-command" };
  }

  return {
    isExplore: true,
    isList,
    isRead,
    isSearch,
    reason: "read-only-explore",
  };
}

function resolveDisplayCommand(commandPart: BashCommandInvocation): string {
  const argv = stripDisplayWrappers(commandPart.argv);
  if (argv[0] === "git") {
    return `git ${resolveGitSubcommand(argv) ?? ""}`.trim();
  }
  return argv[0] ?? commandPart.name;
}

function stripDisplayWrappers(argv: readonly string[]): readonly string[] {
  let words = [...argv];
  for (;;) {
    if (words[0] === "command") {
      let index = 1;
      while (words[index] !== undefined && /^-p+$/.test(words[index] ?? "")) index += 1;
      if (words[index] === "--") index += 1;
      if (index >= words.length || words[index]?.startsWith("-")) return words;
      words = words.slice(index);
      continue;
    }
    if (words[0] === "builtin") {
      const index = words[1] === "--" ? 2 : 1;
      if (index >= words.length) return words;
      words = words.slice(index);
      continue;
    }
    if (words[0] === "noglob") {
      if (words.length <= 1) return words;
      words = words.slice(1);
      continue;
    }
    return words;
  }
}

function resolveGitSubcommand(argv: readonly string[]): string | undefined {
  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg) continue;
    if (arg.startsWith("-")) {
      if (arg === "-C" || arg === "-c") index += 1;
      continue;
    }
    return arg;
  }
  return undefined;
}

function classifyDisplayCommand(
  commandName: string,
  argv: readonly string[],
): "list" | "read" | "search" | undefined {
  if (commandName === "git grep") return "search";
  if (
    commandName === "git diff" ||
    commandName === "git log" ||
    commandName === "git show" ||
    commandName === "git status"
  ) {
    return "read";
  }
  if (commandName === "git ls-files" || commandName === "git branch") return "list";
  if (commandName === "git rev-parse" && argv.includes("--show-toplevel")) return "read";
  if (SEARCH_COMMANDS.has(commandName)) return "search";
  if (READ_COMMANDS.has(commandName)) return "read";
  if (LIST_COMMANDS.has(commandName)) return "list";
  return undefined;
}
```

- [ ] **Step 2: Add classifier tests**

Create `packages/shared/test/bashDisplayClassifier.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { classifyBashCommandForExplore } from "../src/shell/bash-display-classifier.js";

describe("bash display classifier", () => {
  it("rejects package install commands even when output is piped through tail", () => {
    const result = classifyBashCommandForExplore(
      'eval "$(fnm env --shell bash 2>/dev/null)"; cd /d/aai-projects/www-aicodezen && pnpm install --ignore-workspace 2>&1 | tail -5',
    );

    expect(result).toMatchObject({
      isExplore: false,
      isList: false,
      isRead: false,
      isSearch: false,
    });
    expect(["unsafe-syntax", "non-readonly-command"]).toContain(result.reason);
  });

  it("keeps read-only search pipelines in Explore", () => {
    expect(classifyBashCommandForExplore("grep -R -n foo src | head -20")).toMatchObject({
      isExplore: true,
      isRead: true,
      isSearch: true,
      reason: "read-only-explore",
    });
  });

  it("allows workspace cd before a read-only search command", () => {
    expect(
      classifyBashCommandForExplore('cd "/workspace/project" && grep -R -n "foo" src'),
    ).toMatchObject({
      isExplore: true,
      isSearch: true,
    });
  });

  it("rejects mutating commands that include read-only output filters", () => {
    for (const command of [
      "npm install 2>&1 | tail -20",
      "pnpm add lodash | head",
      "yarn remove left-pad | tail -5",
      "bun install | tail -5",
      "rm -rf dist | cat",
    ]) {
      expect(classifyBashCommandForExplore(command), command).toMatchObject({
        isExplore: false,
      });
    }
  });

  it("rejects dynamic command expansion before read-only tools", () => {
    expect(classifyBashCommandForExplore("grep foo $(touch out.txt)")).toMatchObject({
      isExplore: false,
      reason: "unsafe-syntax",
    });
  });
});
```

- [ ] **Step 3: Run shared classifier tests**

Run:

```bash
pnpm exec vitest run packages/shared/test/bashCommandParser.test.ts packages/shared/test/bashDisplayClassifier.test.ts
```

Expected: PASS.

---

## Phase 3: Core Switches to Consuming the shared shell parser / policy

### Task 3.1: Update core imports and keep permission semantics unchanged

**Files:**
- Modify: `apps/spark-cli/packages/core/src/tool/handlers/bash-semantics.ts`
- Modify: `apps/spark-cli/packages/core/src/tool/handlers/bash-metadata.ts`
- Modify: any remaining core import found by search
- Test: `apps/spark-cli/packages/core/tests/bash-permission.test.ts`

**Interfaces:**
- Consumes from `@spark/shared/shell`:
  - `analyzeBashCommand`
  - `isBashCommandPermissionSafe`
  - `evaluateBashReadonlyPolicy`
  - `hasKnownBashWriteOption`
  - `isSedInPlaceOption`
- Produces existing core exports unchanged:
  - `isRuntimeReadOnlyBashCommand`
  - `isSimpleReadOnlyBashCommand`
  - `isSearchOrReadBashCommand`
  - `isSedInPlaceBashCommand`

- [ ] **Step 1: Replace core imports in `bash-semantics.ts`**

Edit import block to:

```ts
import type { ExecutionResult } from "@spark/contracts";
import {
  analyzeBashCommand,
  evaluateBashReadonlyPolicy,
  hasKnownBashWriteOption,
  isBashCommandPermissionSafe,
  isSedInPlaceOption,
} from "@spark/shared/shell";
import {
  analysisContainsGitAndDirectoryChange,
  analysisContainsGitCommand,
  isGitRuntimeContextUnsafe,
  type BashReadonlyRuntimeContext,
} from "./bash-git-runtime-safety.js";
```

- [ ] **Step 2: Pass Node platform into runtime readonly policy**

In `isSimpleReadOnlyBashCommand`:

```ts
return (
  commandPart.argv.length > 0 &&
  evaluateBashReadonlyPolicy(commandPart, { platform: process.platform }) === true
);
```

In `isRuntimeReadOnlyBashCommand` loop:

```ts
const policyResult = evaluateBashReadonlyPolicy(commandPart, { platform: process.platform });
```

Expected: CLI keeps the same Windows `xargs` branch behavior while shared browser callers avoid `process`.

- [ ] **Step 3: Search for stale relative imports**

Run:

```bash
rg -n "bash-command-parser|bash-readonly-policy" apps/spark-cli/packages/core/src
```

Expected: No import points to removed `./bash-command-parser.js` or `./bash-readonly-policy.js`; remaining references either import from `@spark/shared/shell` or refer to test/documentation text.

- [ ] **Step 4: Run core Bash permission tests**

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/bash-permission.test.ts
```

Expected: PASS. Existing plan-mode read-only behavior must not regress.

### Task 3.2: Keep core search/read classifier behavior stable

**Files:**
- Modify: `apps/spark-cli/packages/core/tests/bash-permission.test.ts`
- Test: same file

**Interfaces:**
- Verifies `isBashInputReadOnly({ command })` rejects the reported command.
- Verifies core remains more conservative than UI display when dynamic expansion exists.

- [ ] **Step 1: Add explicit regression in core permission tests**

Add to `"keeps mutating Bash commands denied in plan mode"` command list:

```ts
'eval "$(fnm env --shell bash 2>/dev/null)"; cd /d/aai-projects/www-aicodezen && pnpm install --ignore-workspace 2>&1 | tail -5',
"npm install 2>&1 | tail -20",
"pnpm add lodash | head",
```

- [ ] **Step 2: Run focused core test**

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/bash-permission.test.ts -t "keeps mutating Bash commands denied in plan mode"
```

Expected: PASS.

---

## Phase 4: UI Explore Aggregation Switches to the shared classifier

### Task 4.1: Replace the UI Bash regex classification

**Files:**
- Modify: `packages/ui/src/lib/exploreToolCall.ts`
- Test: `packages/ui/test/toolCallBlocks.test.ts`
- Test: `packages/ui/test/toolCallAggregation.test.ts`

**Interfaces:**
- Consumes: `classifyBashCommandForExplore(command)` from `@spark/shared/shell`
- Produces: `isExploreToolCall({ kind, input }): boolean` keeps public signature unchanged。

- [ ] **Step 1: Change command extraction to preserve complete shell script**

In `packages/ui/src/lib/exploreToolCall.ts`, replace `normalizeCommandCandidate` with:

```ts
function normalizeCommandCandidate(candidate: string): string[] {
  const unwrapped = unwrapShellCommand(candidate);
  return unwrapped.length === 0 ? [] : [unwrapped];
}
```

Expected: UI no longer splits Bash by `&&` / `||` / `;`; `unbash` owns shell structure.

- [ ] **Step 2: Split PowerShell and Bash classification**

Add imports:

```ts
import { classifyBashCommandForExplore } from "@spark/shared/shell";
import { resolveToolCallIdentity } from "@/lib/toolIdentity.js";
```

Replace the Bash regex constants with PowerShell-specific constants:

```ts
const POWERSHELL_READ_COMMAND_RE =
  /\b(get-childitem|gci|dir|get-content|gc|type|select-string|sls|get-location|test-path|resolve-path)\b/i;
const POWERSHELL_WRITE_COMMAND_RE =
  /\b(remove-item|del|erase|set-content|add-content|clear-content|out-file|new-item|move-item|copy-item|rename-item|set-item)\b/i;
```

Add helpers:

```ts
function isWrappedPowerShellCommand(command: string): boolean {
  return /^(?:powershell(?:\.exe)?|pwsh(?:\.exe)?)\b/i.test(command.trim());
}

function classifyPowerShellExploreCommand(command: string): boolean | undefined {
  const unwrapped = unwrapShellCommand(command).toLowerCase();
  if (POWERSHELL_WRITE_COMMAND_RE.test(unwrapped)) return false;
  if (isWrappedPowerShellCommand(command) || POWERSHELL_READ_COMMAND_RE.test(unwrapped)) {
    return POWERSHELL_READ_COMMAND_RE.test(unwrapped);
  }
  return undefined;
}

function isExploreShellCommand(command: string): boolean {
  const powerShellResult = classifyPowerShellExploreCommand(command);
  if (powerShellResult !== undefined) return powerShellResult;
  return classifyBashCommandForExplore(command).isExplore;
}
```

- [ ] **Step 3: Use all-command semantics in `isExploreToolCall`**

Replace the shell section with:

```ts
const commands = extractToolCommands(input);
if (commands.length === 0) {
  return false;
}

for (const command of commands) {
  if (!isExploreShellCommand(command)) {
    return false;
  }
}

return true;
```

Expected: aggregation happens only when every candidate shell command is confirmed to be a probe command; any non-probe command mixed into one input must keep a standalone shell tool. The install command in the report no longer aggregates, because the sole candidate is rejected by the shared Bash classifier.

- [ ] **Step 4: Keep comments focused on the bug**

Add one Chinese comment near `normalizeCommandCandidate`:

```ts
// 修复原因：Bash 的管道/分号/条件执行必须交给 unbash AST 判断；
// 不能先按字符串切段，否则 `pnpm install | tail` 会被尾部 `tail` 误判成探索。
```

### Task 4.2: Add UI regression tests

**Files:**
- Modify: `packages/ui/test/toolCallBlocks.test.ts`
- Modify: `packages/ui/test/toolCallAggregation.test.ts`
- Modify: `packages/ui/test/chatMessage.test.ts`

**Interfaces:**
- Verifies `isExploreToolCall` and aggregation rule both reject install-with-tail.
- Verifies read-only shell pipelines still enter Explore.
- Verifies PowerShell read/write behavior stays unchanged.

- [ ] **Step 1: Add direct `isExploreToolCall` tests**

In `packages/ui/test/toolCallBlocks.test.ts`, extend `describe("isExploreToolCall", ...)`:

```ts
it("does not classify install commands piped through tail as explore", () => {
  expect(
    isExploreToolCall({
      kind: "bash",
      input: {
        command:
          'eval "$(fnm env --shell bash 2>/dev/null)"; cd /d/aai-projects/www-aicodezen && pnpm install --ignore-workspace 2>&1 | tail -5',
      },
    }),
  ).toBe(false);
});

it("keeps read-only search pipelines classified as explore", () => {
  expect(
    isExploreToolCall({
      kind: "bash",
      input: { command: "grep -R -n foo src | head -20" },
    }),
  ).toBe(true);
});

it("does not classify package manager mutations with read-only output filters as explore", () => {
  for (const command of [
    "npm install 2>&1 | tail -20",
    "pnpm add lodash | head",
    "yarn remove left-pad | tail -5",
    "bun install | tail -5",
  ]) {
    expect(
      isExploreToolCall({
        kind: "bash",
        input: { command },
      }),
      command,
    ).toBe(false);
  }
});
```

- [ ] **Step 2: Add aggregation-level regression**

In `packages/ui/test/toolCallAggregation.test.ts`, add:

```ts
it("does not aggregate install commands whose output is trimmed with tail", () => {
  expect(
    shouldAggregateToolCall({
      toolId: "tool-install-tail",
      kind: "bash",
      title: "Run pnpm install",
      input: {
        command:
          'eval "$(fnm env --shell bash 2>/dev/null)"; cd /d/aai-projects/www-aicodezen && pnpm install --ignore-workspace 2>&1 | tail -5',
      },
      status: "completed",
    }),
  ).toBe(false);
});

it("still aggregates read-only Bash search pipelines", () => {
  expect(
    shouldAggregateToolCall({
      toolId: "tool-grep-head",
      kind: "bash",
      title: "Search source",
      input: { command: "grep -R -n foo src | head -20" },
      status: "completed",
    }),
  ).toBe(true);
});
```

- [ ] **Step 3: Add chat rendering regression**

In `packages/ui/test/chatMessage.test.ts`, add a case next to `"keeps an independent classifiable non-explore shell tool visible"`:

```ts
it("keeps install output filters as an independent shell tool instead of Explore", () => {
  const html = renderChatMessage({
    id: "assistant-run-install-tail-shell",
    role: "assistant",
    content: "",
    streaming: true,
    timestamp: Date.now(),
    parts: [{ type: "tool-call", toolId: "tool-run-install-tail-shell" }],
    toolCalls: [
      {
        toolId: "tool-run-install-tail-shell",
        kind: "bash",
        title: "Running shell",
        input: {
          command:
            'eval "$(fnm env --shell bash 2>/dev/null)"; cd /d/aai-projects/www-aicodezen && pnpm install --ignore-workspace 2>&1 | tail -5',
        },
        status: "in_progress",
      },
    ],
  });

  expect(html).toContain("Running shell");
  expect(html).toContain("执行中");
  expect(html).not.toContain("探索");
});
```

- [ ] **Step 4: Run focused UI tests**

Run:

```bash
pnpm exec vitest run packages/ui/test/toolCallBlocks.test.ts packages/ui/test/toolCallAggregation.test.ts packages/ui/test/chatMessage.test.ts -t "install|read-only Bash search pipelines|PowerShell"
```

Expected: PASS for the new cases and existing PowerShell read/write cases.

---

## Phase 5: Docs and Cross-platform Verification

### Task 5.1: Update the UI tool display doc

**Files:**
- Modify: `docs/ui/tool-display-rendering.md`

**Interfaces:**
- Produces: the doc makes clear that Unix shell uses the shared `unbash` AST classification, and PowerShell keeps table-based classification.

- [ ] **Step 1: Update Explore shell classification paragraph**

In the existing Explore shell classification bullet, append this Chinese sentence:

```md
Unix shell / Bash / sh / zsh commands must use the shared `unbash` AST classification; splitting by string regex on `&&` / `;` / pipe and then matching any fragment is not allowed; output-trimming commands like `tail` / `head` must not override the display semantics of preceding non-probe commands like `pnpm install` / `npm install`.
```

- [ ] **Step 2: Check doc has no conflicting rule**

Run:

```bash
rg -n "Explore 聚合的 shell|unbash|tail|pnpm install" docs/ui/tool-display-rendering.md
```

Expected: the doc keeps both the PowerShell read/write rules and the new Unix shell AST rule.

### Task 5.2: Final verification

**Files:**
- All changed files.

**Interfaces:**
- Verifies shared, core, and UI all agree on this bug boundary.

- [ ] **Step 1: Run all focused tests**

Run:

```bash
pnpm exec vitest run \
  packages/shared/test/bashCommandParser.test.ts \
  packages/shared/test/bashDisplayClassifier.test.ts \
  packages/ui/test/toolCallBlocks.test.ts \
  packages/ui/test/toolCallAggregation.test.ts \
  packages/ui/test/chatMessage.test.ts \
  apps/spark-cli/packages/core/tests/bash-permission.test.ts
```

Expected: PASS.

- [ ] **Step 2: Run core typecheck**

Run:

```bash
pnpm --filter @spark/core typecheck
```

Expected: PASS.

- [ ] **Step 3: Run shared package typecheck through root build graph**

Run:

```bash
pnpm typecheck
```

Expected: PASS. If unrelated pre-existing errors appear, capture exact file paths and error messages.

- [ ] **Step 4: Run lint**

Run:

```bash
pnpm lint
```

Expected: PASS or existing warnings only.

- [ ] **Step 5: Verify Web bundle does not pull Node-only modules**

Run:

```bash
pnpm --filter @spark/web exec vite build --base=/remote/__test__/
```

Expected: PASS. There should be no `node:fs`, `node:path`, or `process is not defined` bundle errors from `@spark/shared/shell`.

- [ ] **Step 6: Inspect dependency ownership**

Run:

```bash
pnpm list unbash --depth 4 --recursive
```

Expected: `@spark/shared` owns `unbash@4.0.1`; `@spark/core` reaches it through `@spark/shared`, not as a direct dependency.

- [ ] **Step 7: Review diff before handoff**

Run:

```bash
git diff -- packages/shared packages/ui apps/spark-cli/packages/core docs/ui/tool-display-rendering.md package.json pnpm-lock.yaml
git status --short
```

Expected: Only files in this plan changed. No unrelated user edits are reverted.

---

## Commit Message Suggestion

Only use this if the user explicitly asks for a commit in the current task:

```bash
git add packages/shared packages/ui apps/spark-cli/packages/core docs/ui/tool-display-rendering.md pnpm-lock.yaml
git commit -m "fix(ui): align Explore shell classification with bash parser"
```

## Execution Checklist

- [ ] Phase 0 completed: root cause and target behavior verified.
- [ ] Phase 1 completed: shared shell parser / policy exists and has no Node-only browser dependency.
- [ ] Phase 2 completed: shared Bash Explore classifier rejects install-with-tail and accepts read-only search pipelines.
- [ ] Phase 3 completed: core imports shared shell helpers and core permission tests pass.
- [ ] Phase 4 completed: UI Explore aggregation uses shared classifier and regression tests pass.
- [ ] Phase 5 completed: docs updated, targeted tests pass, `pnpm typecheck`, `pnpm lint`, and Web build verification complete or documented with exact blockers.
