# dep-refs: Variable-Level Export Reference Query Script

## Background

A large refactor is under way and needs a lot of code deleted. Gaps in existing tools:

- `scripts/dependency-graph.mjs` (existing, 460 lines) works only at the **file level** and cannot answer "who uses this specific export `createBotSession`"
- `pnpm knip` can list exports that **nobody uses at all**, but does not tell **who uses an export that is still used**, so it cannot support judgments like "I want to change/delete X, who is affected"
- `grep` by name is polluted by same-named variables, comments and strings, and is inaccurate

We need a CLI: given an export symbol, list precisely all reference locations (based on the TS LanguageService, not text matching).

## Goals / Non-Goals

**Goals:**
- Given `<file>:<exportName>`, list all reference locations (with file, line, column, code snippet)
- List all exports of a file (the checklist before deleting a file)
- JSON output, so an agent can consume it with Read/jq
- Distinguish ordinary references from re-exports

**Non-goals:**
- Does not replace `dependency-graph.mjs` (file level) and `knip` (unused detection)
- Does not handle dynamic `import()` or string references
- No full pre-generated graph (on-demand queries are enough)

## Design

### New File & Command

New file `scripts/dep-refs.mjs` (estimated ~200 lines, based on `ts-morph`). `dependency-graph.mjs` is not modified.

New script in `package.json`:
```json
"dep:refs": "node scripts/dep-refs.mjs"
```

New dependency: `pnpm add -D ts-morph`

### CLI Shape

```bash
# 查 export 的所有引用（核心用法）
pnpm dep:refs <file>:<exportName>

# 列文件的所有 export
pnpm dep:refs --list-exports <file>

# JSON 输出
pnpm dep:refs <file>:<exportName> --json
pnpm dep:refs --list-exports <file> --json

# 可选：缩小扫描范围加速
pnpm dep:refs <file>:<exportName> --scope packages/services
```

### Output (Human-Readable)

Querying a single symbol:

```
createBotSession  (function, exported at packages/services/src/bots/botsService.ts:12)

References (3):
  packages/services/src/node.ts:42:8
    > const session = await createBotSession(opts)
  packages/services/test/botsService.messageFlow.test.ts:15:22
    > await createBotSession({ id: '1' })
  packages/server/src/routes/bots.ts:88:14
    > createBotSession(req.body)

Re-exports (1):
  packages/services/src/index.ts:5
    > export { createBotSession } from './bots/botsService'

Note: static analysis only. Dynamic import() and string-based usage not detected.
```

With zero references:

```
oldHelper  (function, exported at .../botsService.ts:87)

References (0). Safe to delete (no static references and no re-exports).
```

`--list-exports`：

```
packages/services/src/bots/botsService.ts

Exports (4):
  createBotSession   function    line 12
  BotSessionOptions  type        line 5
  DEFAULT_TIMEOUT    const       line 3
  closeBotSession    function    line 87
```

### JSON Output Schema

```json
{
  "symbol": {
    "name": "createBotSession",
    "kind": "function",
    "file": "packages/services/src/bots/botsService.ts",
    "line": 12
  },
  "references": [
    { "file": "packages/services/src/node.ts", "line": 42, "col": 8, "snippet": "const session = await createBotSession(opts)" }
  ],
  "reExports": [
    { "file": "packages/services/src/index.ts", "line": 5, "snippet": "export { createBotSession } from './bots/botsService'" }
  ],
  "notes": ["Static analysis only. Dynamic import() and string-based usage not detected."]
}
```

`--list-exports --json`：

```json
{
  "file": "packages/services/src/bots/botsService.ts",
  "exports": [
    { "name": "createBotSession", "kind": "function", "line": 12 },
    { "name": "BotSessionOptions", "kind": "type", "line": 5 }
  ]
}
```

### Scan Scope

By default, load all workspace sources + tests:
- `packages/*/src/**/*.{ts,tsx,mts,cts}`
- `packages/*/test/**/*.{ts,tsx}`
- `apps/*/src/**/*.{ts,tsx,mts,cts}`
- `harness/**/*.{ts,tsx}`

(tests must be scanned, otherwise exports "referenced by tests" would be misjudged as unused)

`--scope <glob>` overrides the default scope; for example `--scope packages/services` loads only that package, and startup is much faster.

### Key Implementation Points (ts-morph API)

| Step | API |
|---|---|
| Create Project | `new Project({ tsConfigFilePath: 'tsconfig.base.json', skipAddingFilesFromTsConfig: true })` |
| Explicitly load source files | `project.addSourceFilesAtPaths(globs)` |
| Find the specified export | `sourceFile.getExportedDeclarations().get(name)` → `Declaration[]` (same-name overloads return several) |
| Find references | For each declaration take an `Identifier` (`getNameNode()` or similar) and call `identifier.findReferences()` |
| Distinguish re-exports | Walk each reference node and look at the parent: under `ExportDeclaration` / `ExportSpecifier` → put into reExports; otherwise references |
| Skip the declaration itself | The reference results include the declaration location; filter it out by file+line |
| List exports | Iterate the whole Map of `sourceFile.getExportedDeclarations()` |
| Kind inference | The declaration's `getKindName()`: `FunctionDeclaration` → function, `VariableDeclaration` → const, `TypeAliasDeclaration` → type, `InterfaceDeclaration` → interface, `ClassDeclaration` → class |

### Edge Handling

| Case | Behavior |
|---|---|
| `export *` | ✅ getExportedDeclarations passes through automatically |
| `import { foo as bar }` alias | ✅ findReferences tracks the alias |
| type-only import vs value import | ✅ all found |
| Multiple re-export chain (a → b → c) | ✅ findReferences passes through |
| Same-name overloads (multiple declarations) | Merge the references of all declarations, de-duplicate |
| File does not exist / symbol does not exist | Exit code 1, a clear error on stderr |
| dynamic `import()` string path | ❌ Not detected, output a notes hint |
| No symbol given on the command line | Hint to use `--list-exports` first |

### Performance

ts-morph loads the whole monorepo in about 10-30 seconds (the fixed cost of one query). Later queries with `--scope` narrowed to a single package take seconds.

No cache (the implementation complexity is not worth it, and knip already covers the "batch" scenario).

### Working With Existing Tools

Recommended flow (to be written into script comments / `dep:refs --help`):

1. `pnpm knip` → get the unused exports list (instant)
2. For a doubtful export, use `pnpm dep:refs file:name` to see the concrete referencers
3. Decide whether it can be deleted / the callers must be changed first

## Failure Modes

- **ts-morph load error (tsconfig config problem)**: exit directly, print the error as is to stderr, no forced fault tolerance
- **findReferences returns empty but the declaration was found**: normal (zero references), hint "safe to delete"
- **Symbol name misspelled**: hint to use `--list-exports` to list all exports of that file for reference

## Tests

- Mostly manual testing:
  - Run on a known export that has references, and compare the reference count with grep roughly
  - Run on an export that knip reports as unused, which should return `References (0)`
  - Run `--list-exports` on `packages/services/src/bots/botsService.ts` and compare by eye
- No automated tests: the script depends on the compile state of the whole monorepo, and the cost of unit tests exceeds the benefit.
