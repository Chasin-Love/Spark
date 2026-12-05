# Spark Memory design v4

## 1. Document scope

This document defines the target behavior of Spark CLI Memory; the acceptance object is the Memory content in the final provider request of an Anthropic Messages request (including
the `mid-conversation-system-2026-04-07` branch).

Project Memory retrieval has two mutually exclusive behaviors, `default-index` and `semantic-recall`, with three branch boundaries:
Main pointer, AutoMem index filtering and Selector startup. Spark keeps both mutually exclusive behaviors and selects the current default branch via Core's single internal constant
`PROJECT_MEMORY_SEMANTIC_RECALL_ENABLED=false`; it does not expose a user config, runtime
preference, protocol field or test setter.

The acceptance surface is the final provider request body sent by the adapter, not the Context builder, Runtime
message history or other intermediate objects.

The priority of behavior vs acceptance facts is fixed: this spec -> semantic fixture -> production generator/adapter/E2E evidence.
Historical plans, old captures, test implementations and intermediate Context objects cannot override the first two in reverse; when a conflict is found, the lower-priority evidence must be fixed first, and two sets of active contract must not be kept at the same time.

This is a wholesale replacement of the existing MVP active path. The following old mechanisms leave the active path:

- `memory_summary.md`
- `topics/`
- Keyword relevance scoring
- "remember / forget" regexes
- The runtime directly generating ad hoc notes, rollout summaries and topics
- `memory.autoConsolidate`, `memory.summaryMaxBytes`, overridable `memory.rootDir`

Old files are not migrated, not deleted, and not double-read.

## 2. Goals and boundaries

Memory contains five capabilities:

1. The Main Agent's persistent Memory file protocol and provider-visible system section.
2. default index or Semantic Recall, mutually exclusively selected by an internal global constant; default index is currently selected.
3. Background Extraction after a successful Main turn.
4. The Dream consolidation handler and `memory_update`; the current product chain does not auto-trigger them.
5. Custom agents' `user | project | local` persistent Memory.

The authority over Project Memory files and background run state still belongs to CLI storage / Runtime. Desktop Main, Host Process,
Renderer and mobile remote relay do not copy or persist Memory files, Recall state, Extraction cursors or
Dream locks. Desktop/Host holds an app-global switch and delivers a boolean at the root Runtime creation boundary via the existing
`session/requestRuntimePreferences` at the root Runtime creation boundary; it does not pass
Memory bodies or background state in the Agent protocol.

Desktop Settings reads the Project
Memory directory under the current local profile on demand through the local Host's existing Memory service, returning a read-only catalog or single-file snapshot to the Renderer. Web Remote / Mobile does not call this
catalog. Host and Renderer only hold this data temporarily during one viewing; they do not become a new source of truth, and do not start
an Agent Runtime, modify Memory files or make model requests.

The division of labor between Memory and compact is fixed: compact maintains current session continuity; Memory stores cross-session
reusable facts. When the Semantic Recall branch is enabled, compact and resume only reset its session-local state,
and do not write into Memory directly.

## 3. Configuration, scope and directories

### 3.1 User configuration

Public config keeps only:

```json
{
  "features": {
    "memory": true
  },
  "memory": {
    "use": true
  }
}
```

- `features.memory=false`: turn Memory off completely.
- `memory.use=false`: do not create or read project Memory, do not inject the Memory prompt, and do not run Recall,
  Extraction or Dream.

`features.memory` and `use` both default to `true`. Memory only has enabled and not enabled; it offers no
read-only/writable capability, no old config alias, and no custom save path.

The non-interactive `runPrompt` shared by `-p` / `--prompt` and `--target` fixes the internal injection of
`memory.extractionEnabled=false` when creating the Runtime. This field is not a user config, CLI flag, environment variable, runtime preference or
protocol field; when absent it is treated as enabled, so TUI, app-server and Desktop/Host behavior is unchanged. `false` only turns off the automatic
Background Extraction after a successful Main turn; the Main Memory prompt, `MEMORY.md`, Selector/Recall, the Dream
handler, custom-agent Memory and session persistence all keep their original behavior, and no remote rollout gate is provided.

Desktop/Web Settings additionally provides a device-level `memoryEnabled` switch, default `false`. It is
a kill switch outside the existing CLI Memory config:

```text
Settings writes memoryEnabled
          |
          +-- existing Runtime ----------------------------> keeps the value from creation time
          |
          +-- newly created root Session / true cold resume
                         |
                         v
          session/requestRuntimePreferences
                         |
                         v
              frozen at Runtime materialization
                         |
          +--------------+----------------+
          |                               |
       false                           true
          |                               |
  forces Memory disabled       keeps obeying features.memory/use
```

- The session-recorded `memoryEnabled` passes through via the V4 command ACK and the optional boolean field of the live telemetry fact.
  The App uses it to fill `memory_enabled` (`"1"`/`"0"`) of `send_btn`, `message_completion` and `agent_step`;
  when an old sender lacks the field it is left blank, not inferred as off. This value does not represent actual memory reads/writes; a background child inherits its source session,
  without changing switch priority or the continuous/replayable collection boundary.
- The switch is read only once at root Runtime materialization; switching it after Session creation does not hot-update
  or rebuild the Runtime.
- On a fresh install or an existing `setting.json` missing `memoryEnabled`, the default is off; an already persisted explicit
  `true` / `false` is kept, with no one-time migration.
- Newly created root Sessions and true cold resumes after an app restart read the latest value. fork,
  selection side chats and subagents inherit the parent Runtime's frozen value and do not read Settings again.
- The local workspace and the R3 remote workspace each have their own Host read its own SettingService;
  the Desktop memory page can select a device and modify the remote switch via source-settings, without syncing the local value.
  relay/main keeps no copy. See `docs/remote/memory-settings.md`.
- With `memoryEnabled=false`, that Runtime creates no project/custom Memory root, injects no
  Main/custom Memory prompt, runs no Recall, Extraction or Dream, and makes no
  Memory-specific model requests.
- `memoryEnabled=true` does not override `features.memory=false` or `memory.use=false`. Any one of the three being
  off disables Memory.
- The protocol result field is `memoryEnabled: boolean`. When an old responder does not return this new field
  it parses as the current product default `false`; an explicit non-boolean value is still an invalid response.
- Settings provides a standalone Memory module. Under the switch description, a usage hint with ordinary helper-text semantics is always shown and is not hidden based on
  the switch state. The Chinese copy is: "Usage hint: after enabling Memory, the system may make additional model requests to
  extract and recall long-term memory, increasing Token usage and cost." Its visuals match other settings descriptions, using the existing
  `text-foreground-subtle` semantic color, adding no new color token or hint component.
- When the switch is off the Project Memory catalog is not read and only the enable hint is shown; after the switch is turned on, existing local
  Memory can be viewed immediately, but this does not change the Runtime switch value already frozen for the current Session.

### 3.2 Project Memory root

```text
<cli-storage-root>/memories/projects/<workspace-key>/memory/
  MEMORY.md
  <fact-name>.md
```

The isolation key is fixed as:

```text
workspaceKeySource = workspaceIdentity?.trim() || normalizedWorkspacePath
```

- An explicit `workspaceIdentity` is an opaque identity, only trimmed before taking part in the stable hash, and must not be parsed as a local path.
- Without an identity, `workspacePath` is first resolved to a platform-normalized absolute path; on Windows it is
  lowercased before hashing.
- The project key reuses the existing "basename slug + first 16 chars of SHA-256" format; the slug comes from the normalized local
  basename. When an explicit identity has no trustworthy basename, a semantically neutral `project` slug is used.
- The new last-level `memory/` isolates old MVP files; Recall does not read old data in the parent directory.
- After session initialization the project root is computed from the stable `workspaceRoot`; Bash `cd` only changes the execution cwd and must not
  make the prompt, permissions, Extraction or Dream switch to another Memory root.
- resume must first restore the persisted `taskType` and `workspaceIdentity`, then compute the Memory root; the current
  request's `workspacePath` is still used for file execution and cannot be replaced by the identity.
- Main, foreground permission, Extraction and Dream obtain the root only through the same enabled-root helper;
  that helper is not responsible for permissions, directory creation or file format.
- The first creation of the root directory is best-effort: a mkdir failure only logs debug, the Main/custom prompt is still injected with the
  canonical root, and a real Write/Edit keeps returning the original file error. Do not add retry, fallback directory,
  health state or recovery tasks.

Main-equivalent task types are only:

- `interactive`
- `fork`
- `selection_side_chat`
- `workflow_parent`

When the caller provides no `taskType` it is treated as `interactive`; this is the compatibility semantics of the existing default Main session,
and does not extend any new task type.

`workflow_child`, `subagent_child` and `nested_workflow_child` get no project Memory prompt,
Recall, Extraction, Dream or project Memory permissions. For custom-agent Memory declared by a
`subagent_child`, it only accesses its own custom root.

### 3.3 Settings Project Memory viewer

The Memory switch in Settings is shown on Desktop and on Web Remote / Mobile; the Project Memory viewer
is shown only on the Desktop local Host. Web Remote / Mobile does not read the catalog and, at the viewer position, tells the user to go to the
local desktop to view:

```text
Desktop local Host  -> Memory switch + local Project Memory viewer
Web Remote / Mobile -> Memory switch + hint to view on the local desktop
                                      `- does not call the catalog service
```

The data scope of the local viewer is fixed to the current local app profile:

```text
<data-root>/cli/memories/projects/<project-key>/memory/
  MEMORY.md
  <fact-name>.md
```

- Does not aggregate remote Hosts such as SSH, WSL or Docker, does not read custom-agent Memory, and does not discover project-level external
  `storage.dir`。
- The whole Memory viewer in Desktop Settings always uses the local Base Host services; even when an SSH,
  WSL or Docker workspace is currently active, local images in Markdown are read only through the local FileService and are not
  routed to a remote Host. HTTP(S) images keep the existing Markdown renderer's browser loading behavior.
- The workspace catalog only scans first-level project directories and the first-level regular files under their `memory/`; it does not follow directory or
  file symlinks. Only the exact `MEMORY.md` and strictly lowercase `.md` fact files are accepted, and empty workspaces are not shown.
- The project directory basename is the opaque workspace id; the display name is derived only from the existing slug with a hash suffix appended, and
  no new workspace inventory, mapping database or metadata file is added.
- The catalog returns only file name, type, size and modified time; the body is read on demand only after the user selects a file, keeping the original
  Markdown and frontmatter unchanged. The single-file preview limit is 5 MiB (5 × 1024 × 1024 bytes); beyond the limit
  reading is refused and a localized preview-limit hint is shown in the body area, without truncating or returning partial content.
- Body reading must go through a read-only stable handle within a single call, re-checking path containment and file identity after opening;
  it takes no file ownership, takes no lock, and does not block atomic updates by Main, Extraction or Dream. A concurrent update takes priority;
  the current preview may only return the full snapshot from before the update or a "file changed" error, and the handle is always closed when the call ends. File changed
  uses a stable error code, and the Renderer shows a localized hint and lets the user reopen or refresh the file list.
- The Renderer first shows the project list, then the user explicitly enters one project to see all Memory in that project's catalog,
  and finally opens a single Markdown body on demand. Project list items use a Folder icon, the first line shows the project name and the second line shows
  a localized "memory count · updated time"; the count includes `MEMORY.md` and all fact files. `MEMORY.md` and fact files
  are peer selectable items inside the project; under the second-level project title only the memory count is shown, not the save directory. When
  `MEMORY.md` is missing the remaining fact files are shown directly, without generating a virtual parent node.
- The Settings module title is shown per locale as `Memory` / `Memory (localized)`; the switch inside the module is named
  `Workspace Memory` / `Workspace Memory (localized)`, and its description only explains saving per workspace, reuse and the scope of effect.
- The viewer uses three-level navigation "project list -> all project Memory -> single body". Opening the viewer does not implicitly enter
  the most recent project; clicking a project only switches to the file list and does not read the body. Project and file rows use native buttons, long names are truncated
  inline and the full content is shown via an in-app Tooltip; the body keeps reusing the existing Markdown renderer.
- The project Memory list provides a back-to-project-list action, and the body provides a back-to-project-Memory-list action; going back does not keep the body
  selection. Desktop and phone widths keep the same information hierarchy, adjusting only layout density, without switching to another component semantic.
- On Desktop, when Memory is enabled and the viewer is actually shown, the viewer fills the remaining space of the Settings page and hides outer
  overflow; the file tree and body preview scroll independently, so the whole Settings page does not scroll with long files or many fact files.
  The Memory-off state and the local-viewing hint state of Web Remote / Mobile keep using Settings' normal page scrolling.
- The total project memory count is shown per the current language; English uses `1 memory` / `N memories`, and Chinese keeps `N memories (localized)`.
- The viewer is read-only and offers no editing, deletion, project/file/body search or export. On Desktop, when a returnable Workspace
  Shell exists, project list rows offer two entries, "Open Memory" and "Open file tree": "Open Memory" enters the existing project
  Memory list; "Open file tree", only after the user clicks, has the local Base Host resolve, from the validated opaque workspace id,
  `<data-root>/cli/memories/projects/<project-key>/memory/`, then reuses the Markdown local-directory-link
  `stat -> temporary external WorkspaceFileTree` chain to open that Memory directory. The Renderer does not assemble the data
  root itself, directory resolution does not create directories, read bodies or start a Runtime; Web Remote / Mobile and standalone Settings without a Workspace Shell
  do not show this entry.
- The viewer only supports explicit refresh and adds no
  watcher, polling, cache service, retry or fallback. On refresh the hierarchy is kept only if the current project and file still exist;
  if the file still exists the body is re-read, and if the project or file disappeared it falls back to the nearest valid parent level, without automatically choosing a replacement.
- Web Remote / Mobile only keep the existing Memory switch and its session-scoped effect semantics; they do not show the workspace
  catalog, file tree or body, do not call the catalog service, and do not proxy or aggregate the Memory of remote Hosts.
- `workspaceId` and `fileName` are validated as basenames, rejecting absolute paths, path separators and traversal; a root directory
  that does not exist is equivalent to an empty catalog. When a workspace Memory directory or single file disappears concurrently during catalog scanning, it is treated as
  not part of this read-only snapshot and skipped; other I/O errors are projected directly to the UI.
- When a file disappears concurrently after the user selected it, the body area shows a localized "file has been deleted" state; the catalog is not automatically refreshed,
  the read is not retried, and other read errors are not rewritten as a deleted state.

## 4. Project Memory file protocol

The Main Agent's Memory system section is always present when Memory is enabled and `use=true`, even if the directory is empty.
The directory, saving rules, reading rules, type descriptions and hygiene copy in it must match the frozen provider-visible
fixture; only the root may change dynamically. The description example joins purpose notes with commas;
the four types are defined with colons. Checking existing facts before saving, updating facts, and verifying references before using recalled content
are each expressed in their own sentence. The Main system prompt does not mix in the independent Memory instructions of background Extraction or Custom Agent;
for the branch rules of index/recall see below.

Each fact is written as a separate lowercase `.md` file at the top level of the project Memory root. File names use 3-4 descriptive words,
with no type prefix. One file stores only one fact; when an existing file covers the same fact it is updated directly, and wrong or invalid
facts may be deleted, without creating separate files for historical versions.

Fact file format:

```yaml
---
name: concise-memory-name
description: one-line recall description
metadata:
  node_type: memory
  type: user
  originSessionId: sess_0123456789abcdef
---
One durable fact.
```

`metadata.type` accepts only:

| type        | Content                                                                          |
| ----------- | -------------------------------------------------------------------------------- |
| `user`      | The user's role, knowledge background, responsibilities, goals or stable preferences. |
| `feedback`  | A reusable way of collaborating that the user confirmed or corrected. The body contains `Why:` and `How to apply:`. |
| `project`   | Project reasons, constraints or decisions that cannot be derived from the current code alone. The body contains `Why:` and `How to apply:`. |
| `reference` | Pointers to external resources to consult in the future.                         |

`metadata.node_type` is fixed to `memory`. `metadata.originSessionId` records the runtime
session ID when the fact was first written and is not generated by the model: the Write/Edit shared by Foreground, Extraction, Dream and Custom Agent
write boundary triggers one frontmatter serialization only when `originSessionId` is missing, adding
`node_type: memory` and the current session ID at the same time. When a non-empty `originSessionId` already exists the file's original text is kept as is, and
`node_type` or YAML layout is not normalized separately. Old files are not migrated in bulk; later Write/Edit only fills in
these two fields when origin is missing. Recall does not read or index these metadata fields, and `MEMORY.md` has no frontmatter, so it is not
filled in.

`name` uses a short kebab-case slug; the body may use `[[other-memory-name]]` to link other facts. A link target that temporarily
does not exist is not an error, and no reference validator is added for it.

`MEMORY.md` is a short index with no fact frontmatter. After every fact file write, the Main Agent follows the default-branch copy to
sync one line of `- [Title](file.md) — hook` pointer; Dream handles later tidying and trimming of this index. Recall always
excludes files whose basename exactly equals `MEMORY.md`.

The `default-index` branch reads `<project-memory-root>/MEMORY.md` once at Main session initialization, and shares the existing request user context injection chain with
AGENTS instructions. A non-empty index uses the following provider-visible structure in the announcement group at the start of the final Messages
request (`context_prefix`); `<MEMORY_ROOT>` is the only dynamic value
allowed to be normalized. As long as any non-empty instruction source exists, `context_prefix` renders the
instruction preamble once; no field heading is added. Therefore a non-empty `MEMORY.md` alone also produces this preamble,
without requiring AGENTS.md to exist at the same time:

```text
Codebase and user instructions are shown below. Be sure to adhere to these instructions. IMPORTANT: These instructions OVERRIDE any default behavior and you MUST follow them exactly as written.

Contents of <MEMORY_ROOT>/MEMORY.md (user's auto-memory, persists across conversations):

<index content>
```

- When the file does not exist, is unreadable, empty or empty after trim, no instruction source is added; the Main `# Memory`
  system section is still injected normally.
- The content first has the leading YAML frontmatter of the file removed, then top-level HTML comment tokens recognized by the Markdown lexer removed;
  non-HTML token content such as code blocks and inline comments inside paragraphs is kept as is. It is then trimmed and limited to the first
  200 lines or 25,000 JavaScript characters. When exceeded, the same truncation of Custom Agent `MEMORY.md`
  helper and exact warning are reused, adding no second format or fallback.
- After a successful initialization read, the existing `readFileState` is written synchronously: the on-disk original text, the complete read range and the file revision are saved;
  when the provider-visible processed result differs from the on-disk original it is marked partial. This way an unprocessed complete index can be directly
  Write/Edit-ed; an index with frontmatter/comments removed, trimmed or truncated keeps following the existing read-before-write and must be
  Read before modification. No new file state, permission or automatic repair mechanism is added here.
- cold resume first rebuilds `readFileState` from the persisted tool metadata of the active branch, then initializes the session
  context and reads `MEMORY.md`. So the current on-disk index is read and its state written only once, overriding historical tool
  state for the same path; later history hydration must not clear the just-loaded AutoMem read-state.
- Reading only happens at the session context initialization boundary; later continuations in the same session, model switches or
  Settings hot toggles do not re-read. A newly created session and a true cold resume re-read the current index.
- A read failure is not retried, does not switch to a fallback directory, and does not affect the original file error returned by a later real Write/Edit.
- The `semantic-recall` branch skips this AutoMem source before any `MEMORY.md` file I/O and does not
  seed `readFileState` for that file. It consumes fact files only through the Selector/Recall of section 5.

Except for the write boundary that fills in `metadata.node_type` in the same pass when `metadata.originSessionId` is missing, the saving rules are constrained only through
the prompt; the Runtime adds no
post-write schema validator, auto-repair, secret/PII scan or prompt-injection classifier.

### Index truncation hint

Index cleanup and the 200-line / 25,000-character limit stay unchanged. When the limit is exceeded, the warning states the omitted
line count, the starting line number and a preview of at most 80 characters of that line; for truncation within the first line it states the number of characters of the first line kept.
When the preview exceeds 80 characters, take the first 79 UTF-16 code units (without cutting a surrogate pair), break at the last whitespace and remove the
trailing whitespace before the break point; when the content before the break point is no more than 40 characters or has no whitespace, use the first 79 code units with trailing whitespace removed;
finally append `…`.
The Memory rules stay in system, while the index body and instruction files stay in `context_prefix`, which no longer
mixes in the date, a generic context intro or an automatically appended closing sentence. `context_prefix` is a dynamic announcement and is not rewritten once sent:
the file is read at runtime startup and at the end of every compaction; when the content changes an incremental announcement is appended at the end
(see `loop/meta-user-context.md`).

### 4.1 Foreground tool permissions

The special Memory permission takes effect after the existing global tool, path and explicit deny/ask judgments:

- Only a Main-equivalent runtime or a child declaring a custom Memory scope can get the corresponding root permission.
- Only lowercase `.md` Write/Edit inside the root that contains no existing sensitive path segment are automatically allowed.
- Permission order: explicit tool/path deny/ask takes priority; a qualifying Memory write comes before the generic
  plan-mode non-read-only block, so Plan mode can still write project Memory.
- Paths outside the root, non-lowercase `.md`, sensitive paths and other tools keep following the original permission policy.
- Bash keeps the original foreground global permission semantics; Memory adds no shell parser, virtual read-only mount or rollback.
- No new Read tool or Read special grant is added for Memory. If the existing runtime already registers Read, it still executes under the original permissions.
- When a `PermissionRequest` hook returns `updatedInput`, the existing input normalization and schema validation are completed first, and then the
  final permission check is re-run on the modified input; the pre-modification Memory judgment must not be reused, and neither
  `PreToolUse` nor `PermissionRequest` hooks may be re-run. An input that still hits a protected ask after modification (currently the project ask or
  Memory target ask) enters the existing permission broker.

## 5. Project Memory Retrieval dual branch

`PROJECT_MEMORY_SEMANTIC_RECALL_ENABLED` is the only raw boolean, currently constantly `false`. It is mapped to one semantic branch only in
`project-memory-retrieval-branch.ts`; the Prompt, index loader and Selector
lifecycle may only consume the mapped branch and must not each interpret the boolean again.

| branch                  | Main pointer | Load `MEMORY.md` | Selector | `relevant_memory` |
| ----------------------- | ------------ | ---------------- | -------- | ----------------- |
| `default-index` (current) | yes          | yes              | no       | no                |
| `semantic-recall`       | no           | no               | yes      | yes               |

The two branches are strictly mutually exclusive: a mixed state where pointer/index and Selector/Recall both enter the same Main session must not occur.
Switching only changes the Core internal constant, and adds no Settings, config schema, runtime preference, protocol field, environment variable or
test setter. Extraction, the Dream handler, foreground writes, Custom Agent Memory and the app-global
Memory master switch stay unchanged in both retrieval branches.

The following 5.1-5.4 describe the frozen behavior of the `semantic-recall` branch; the implementation is kept and keeps being covered by focused tests, and the current
`default-index` active path does not execute these provider requests.

### 5.1 Manifest

Each session's Recall state is kept only in memory. On the first qualifying query:

1. Recursively scan strictly lowercase `.md` files from the project Memory root.
2. Exclude files whose basename is exactly `MEMORY.md`.
3. Do not follow directory symlinks; regular-file symlinks keep Node's file-reading behavior.
4. Read only the first 30 lines of each candidate.
5. Plain Markdown without frontmatter and Markdown whose YAML frontmatter fails to parse both enter the manifest as candidates with no
   metadata; no extra repair or fallback parsing is added.
6. Sort by mtime descending and keep at most 200 files.

A non-empty manifest and the selector conversation are sticky for the current session; when the scan result is empty it is not cached, and the next
qualifying query scans again. No manifest service, persistent cache or filesystem observer may be added.

### 5.2 Selector request

The query uses the latest non-meta user message. A message explicitly marked `real_user` follows its metadata, and even if the
body starts with a literal `<system-reminder>` it is not meta; only old history lacking metadata keeps using the existing text
marker recognition. The latest non-meta user message is selected first, then its query is checked for eligibility, and it does not fall back to an earlier message because it is empty or has only one word.
Recall does not start when the query is empty after trim or contains no whitespace character.

The Selector uses the Lite model role, `max_tokens=256`, the frozen system prompt, the manifest conversation,
cache-control and the following structured output:

```json
{
  "type": "object",
  "properties": {
    "selected_memories": {
      "type": "array",
      "items": { "type": "string" }
    },
    "selected_knowledge_ids": {
      "type": "array",
      "items": { "type": "string" }
    }
  },
  "required": ["selected_memories"],
  "additionalProperties": false
}
```

Spark has no knowledge-index producer in this round; the optional fields only keep the provider contract, and the return value produces no extra
capability. Runtime headers are refreshed before every real provider attempt. An error, abort, non-text result, invalid JSON or
schema mismatch all produce an empty selection; there is no retry, no Memory-local timeout and no keyword fallback.

### 5.3 Reading and injection

The Selector result processing order is fixed:

1. Keep the model's return order and duplicates.
2. Filter out files not in the manifest.
3. Use the read-state snapshot from before consumption starts to filter paths already read by a tool or already Recalled.
4. Take the first 5 items.

So duplicate selections within the same result batch can be kept, and only later Recalls treat those paths as already read.
Read failures happen after the 5-item truncation and are not backfilled with a 6th item. If all paths in the sticky manifest have already been Recalled,
no more selector requests are sent; paths that were only Read but not yet Recalled do not trigger this pre-request short-circuit.

When reading the body:

- Keep the frontmatter and body original text.
- Strip the BOM at the start of the file and normalize CRLF to LF.
- Keep at most the first 200 complete logical lines or the first 4096 normalized UTF-8 bytes.
- When both limits trigger, the byte reason takes priority; only complete lines are kept and the frozen exact truncation suffix is appended.
- Stale days are computed as `floor((now - mtime) / 24h)`; the frozen warning is appended only when days is greater than 1,
  so the first hint happens at a full 48 hours and shows `2 days`.

Before the final surviving memories are injected into `relevant_memory`, the same consumption boundary writes them into the existing
`readFileState`: `content` uses the actually injected content (including the truncation suffix), `timestamp/mtimeMs` use the
manifest mtime, `offset` is `undefined`, only truncated content sets `limit=actual number of kept lines`, and
`isPartialView=false` is kept. Spark also carries the `sizeBytes` needed by the existing Write/Edit freshness and the available
`revisionId`; no fake Read tool event, `sourceTool` or extra attachment is forged. The prefetch phase and candidates filtered out in the end
must not write read-state.

The selected content is aggregated into one existing `relevant_memory` attachment and finally injected through one mid-conversation
system block. The fixed prefix appears only once; the cumulative recalled content is counted by JavaScript string length,
including the body truncation suffix but excluding the header, stale warning or attachment wrapper. Once it reaches or exceeds
61,440 characters no new Recall is started; the current batch may cross the limit as a whole and is not truncated a second time by the remaining characters.

### 5.4 Async timing

```text
user turn
  |
  +---- first Main request ------------------------------+
  |                                                      |
  `---- Recall selector prefetch (same abort, must not block) |
                                                         v
                                              assistant tool_use
                                                         |
                                            complete real tool-result batch
                                                         |
                                      queued input/runtime command drains first
                                                         |
                            selector settled ? consume once : do not wait this batch
                                                         |
                                           relevant_memory MCS
                                                         |
                                                next model request
```

- When there is no later complete real tool-result batch, prefetch is not consumed.
- When the selector has not finished it is not waited on; a finished result is only consumed at a future qualifying boundary.
- A retry of the same model request does not consume again.
- compact and resume clear the manifest conversation, prefetch, recalled paths and character count.

## 6. Background Extraction

Extraction fires and forgets only after a successful Main-equivalent turn with `memory.extractionEnabled !== false` and no child `agentId`.
The default foreground reply does not wait for it.

Remote workspaces such as SSH/WSL/Docker are extracted as well. The remote CLI runs on the remote machine and is the side that executes the agent loop,
not a thin client that only displays and forwards; Extraction shares that Runtime's model,
fileSystemPort and sessionStore with the Main turn, and the result is written to the remote Project Memory root. Whether it runs is decided only by that device's
`memoryEnabled` and the conditions above; see `docs/remote/memory-settings.md`.

The default headless gate must come before enabled-root resolution and snapshot acquisition:

```text
-p / --prompt ─┐
--target ─────┴─> runPrompt
                    |
                    `-- memory.extractionEnabled=false
                                  |
                    successful Main turn
                                  |
                    scheduleProjectMemoryExtraction
                                  `-- return before root/snapshot/provider/file work

TUI / app-server ─────> extractionEnabled not set (treated as enabled)
```

So a headless Main provider request without `--memory-bench` still keeps the Memory content of the current active retrieval branch, but after the turn completes it
must not read the Extraction snapshot, create a scheduler, issue an Extraction provider request, advance the Extraction
cursor or modify Project Memory files. A headless exit keeps reusing the normal `app.close()` cancellation semantics, adding no dedicated drain that waits for
background Extraction before process exit; on the correct path there is no Extraction work to close anyway.

The headless E2E freezes this boundary by request category: exactly one Main and zero Extraction. The Selector prefetch of `semantic-recall`
is still allowed to start, but a prefetch not yet consumed when a direct answer completes is cancelled by the turn lifecycle, so this scenario does not infer the Extraction gate from
whether the Selector reached the provider; the exact provider contract of the Selector is owned by MEM07's deterministic
tool-continuation scenario.

**CLI Memory benchmark wait boundary**

`zcode -p "remember this convention" --memory-bench` explicitly enables automatic Extraction for this Runtime and, before a normal exit,
waits for all scheduled running/latest-pending work to finish. The first version only accepts `-p/--prompt`, and does not accept standalone use,
`--target`, TUI or app-server/agent-server. The flag is not persisted and does not override `memory.enabled/use`;
when Memory is not enabled it errors before submitting the main request, to avoid a run without extraction being mistaken for a completed benchmark.

```text
-p --memory-bench → extractionEnabled=true → check effective Project Memory config
  → submitPrompt → successful Main turn → original scheduler schedules
  → drainMemoryExtractions(null) → output final text/JSON/result → app.close() → exit
SIGINT/SIGTERM during the wait → original shutdown handler → abort Extraction → bounded cleanup → signal exit code
```

The CLI holds the wait policy for this invocation, and the Core scheduler remains the sole owner of running/pending/cursor.
`isProjectMemoryEnabled()` only reuses the Runtime's effective root judgment in read-only form; the CLI does not copy config parsing or read settings separately.
The Runtime's `drainMemoryExtractions(timeoutMs)` keeps its default 60-second bounded behavior; an explicit `null` means no
drain deadline is set and it waits for the scheduler to empty naturally. The bench wait sits outside `app.close()` and its 6-second cleanup deadline,
and must not call `beginShutdown()` early or remove signal handlers; cancellation can still interrupt a waiting model or tool and trigger cleanup.

Waiting means the work has ended, and does not guarantee a write happened or extraction succeeded. The original eligibility, direct-write skip, 5-turn limit and
error/abort cursor rules are kept; provider/tool failures are still recorded in the existing background Extraction log, adding no result field or
changing the main request's successful exit code. The main-turn events of `stream-json` are output in real time, and the final `result` is output after drain.
A main request failure goes straight to the original cleanup path. resume/continue only reuse existing session history and do not save the bench flag.

Plain `-p`, `--target`, TUI, Desktop/app-server and mobile remote control all keep their original behavior; the shared session close
cancel-then-drain order, workspace identity, and the desktop-continuous and web-remote-replayable boundaries are not modified.

Verification: CLI argument/config/output/signal unit tests; Core no-deadline drain, pending and cancellation tests; a real CLI child process
with a controlled provider proving that when the main request has completed and the Extraction response is blocked the process stays alive, and exits only after the response is released and written to disk.
It also covers default headless with no Extraction, the pre-check failure when Memory is off, and the session close cancellation regression.

```text
successful Main turn
  |
  v
running empty ------------------------> execute immediately
running non-empty ------------------------> overwrite latest pending
                                          |
                          current finishes ----+
                                          v
                                   run only the latest pending
```

There is only one running slot and one latest-pending slot; no FIFO, job table or persistent task recovery is built.
The scheduling boundary of a successful Main turn immediately freezes the same logical snapshot: provider entries are used for the background model request,
and durable messages for eligibility, message count and the cursor. The message count only counts conversation messages: hidden reminder records (`isHiddenReminderMessage`, see meta-user-context.md) are not counted, while interrupt markers are. Because Spark provider entries carry no
durable UUID, the read of messages and the branch metadata of that moment is started immediately at scheduling, and the existing active-branch
selector forms the durable representation; it is then truncated at the successful-turn boundary. The scheduler only receives this already-started
snapshot promise, and does not store a factory that reads the SessionStore only in the future.

When pending/running is actually consumed, it must not re-query the SessionStore or the current revert. A Rewind after scheduling does not cancel or
rewrite an already frozen Extraction; a new successful turn after the Rewind freezes its own new active snapshot.
A missing boundary is a snapshot acquisition error: no model request, no cursor advance, no retry. Branch
generation, Rewind cancellation or a persistent snapshot must not be added.

The Extraction cursor is an in-memory durable history message UUID:

- When a project Memory Write/Edit appears in this history segment, the model is skipped and the cursor advances; this does not depend on whether the tool result
  succeeded, nor does it require the target file to end with `.md`.
- When there is no independent, non-meta user text block with at least 3 words, skip and advance the cursor; text
  blocks in an array are judged separately and must not be concatenated first.
- When the cursor is lost the prose check scans the full history back; the direct-write check does not recount history before the cursor.
- success, no-op and the above skips advance the cursor; error or abort does not.

The Extraction request inherits the full Main context and the current real tool catalog, and appends the frozen extraction
prompt. The independent executor clones the Main read-file state at that time but does not share the mutable Map. The provider-visible
tools are not trimmed by the restricted execution policy. Tools are judged before execution by the following narrow policy:

- First look up the tool in the current provider tool catalog; an unregistered tool (including an empty name) returns, with the original call id,
  `<tool_use_error>Error: No such tool available: <RAW_TOOL_NAME></tool_use_error>`, does not enter the
  Memory permission policy, and the tool is not executed.
- Only the currently actually registered `Read`, `Grep`, `Glob` are allowed; missing tools are not registered for Memory.
- Read-only Bash is allowed. The syntax is chosen by the shell the Memory Agent actually executes: when it goes through cmd.exe (`cmd`, including the fallback since 2026-11-17 when
  Windows cannot find Git Bash; compatible with the old Windows `legacy-shell`) it follows the same CMD read-only policy as foreground; the others (`posix` / `git-bash` / uninitialized,
  and `legacy-shell` falling back to `/bin/sh` on POSIX) use the Bash AST. POSIX `legacy-shell` differs from foreground
  (foreground gives it no read-only), which intentionally keeps the pre-fix Memory behavior: `/bin/sh` likewise treats `#` as a comment, so the CMD bypass below does not hold.
- `.md` Write/Edit inside the project Memory root that contain no existing sensitive path segment are allowed.
- A non-recursive `rm` of `.md` inside the project Memory root with no glob/redirect/env is allowed. This can only be proven with the Bash AST,
  it is not allowed when run through cmd.exe.
- Deny MCP, Agent, network access and workspace mutation.

The Memory Agent is a background flow that the user must not notice: the executor runs in yolo mode, the permission broker always denies, and no approval prompt is shown;
the policy above is the only gate, with only allow and deny, and anything it cannot decide is denied. A denial goes only back to the Memory model; the user interface shows nothing.
The policy and the executor read the same shell selection: `captureProjectMemoryAgentContext` captures the session's `bashShellSelection`,
and both the decision and the execution use this snapshot. Reason (ZP-20261103-14): the old approach judged read-only directly with the Bash AST; when the session shell is CMD,
`type # & python x.py` leaves only `type` in Bash, but cmd.exe would run the command after `&`, which runs arbitrary commands in the background and bypasses approval.

The denial result enters the next Memory Agent provider request as a tool result, so its text is also a frozen contract:

- Bash denial: `Only read-only shell commands and rm with all paths inside <MEMORY_ROOT> are permitted in this context (ls, find, grep, cat, stat, wc, head, tail, and similar)`.
- Denial for other registered tools: `only Read, Grep, Glob, read-only Bash, and Edit/Write within <MEMORY_ROOT> are allowed`.

This policy does not register Read or other missing tools. Extraction runs at most 5 model turns; the tool
calls in the 5th response are still executed, but no 6th model request is made. Runtime headers are refreshed before every provider attempt.
Failures are not retried.

The Memory Agent (Extraction and Dream) does not write a separate "tool result -> next request" semantics; it shares the single-step kernel with Main:

```text
entries -- render (same renderer as Main) --> request --> model --> dispatch (same dispatch as Main) --> settle (same function as Main) --+
   ^                                                                                                          │
   +---------------------------- append assistant, tool results, batch attachments -----------------------------------------------------+
```

- The loop maintains entries: it starts with Main's provider entries plus the prompt, then appends the assistant entry and the entries
  of this batch of tools. Each turn generates the request from entries with Main's renderer (MCS, merged tool_result,
  ToolSearch exposure, cache control), so the Memory request has the same shape as Main; the first request is byte-identical to the original.
- Allowed tool calls run under Main's dispatch: `concurrentSafe` ones in parallel, Write/Edit and similar in order.
  Calls denied by the policy do not enter dispatch; the denial result is written directly.
- A batch of tool results is turned into entries by the same Main function: one tool result per result, then the tool Hook context and
  the batch hints declared by tools (for example the `read_truncation_notice` of a partial Read view). The Memory executor configures no
  hooks, so in practice only the batch hints exist.
- Memory does not persist and does not emit events, and does not run Main's orchestration (announcements, compaction, steer, Stop hook).

The no-op response of the prompt is verbatim `Nothing to save.`. The scheduler does not parse this text to derive extra state.

After Spark closes a single session, the app-server keeps hosting other sessions; a session close is not a process exit,
so Extraction cannot be drained only when the process is about to exit. Therefore a session close must first end that runtime's Extraction lifecycle, then release session resources:

```text
session close
  |
  v
beginShutdown
  |- reject later scheduling
  |- discard latest pending
  `- abort the currently running Extraction
            |
            v
bounded drain waits for the cancellation to settle
            |
            v
close browser / execution / MCP / session store
```

- The same abort signal runs through snapshot acquisition, manifest scan, the Memory Agent loop, model requests and the
  tool executor; no next model request may start and no new Memory tool may run after close.
- abort does not advance the Extraction cursor; the cursor semantics of normal runs (one-running + latest-pending, success/no-op/skip)
  are unchanged.
- The 60-second drain remains only as the closing upper bound for non-cooperative I/O; it is not a grace period that lets background models keep running before close;
  an in-flight provider request may already have produced usage, but its late result must be discarded and must not continue tools or later model turns.
- No generic background-task cancellation framework, durable recovery, retry, or new protocol/UI state is added.

## 7. Dream and `memory_update`

### 7.1 Trigger

- The current product path does not trigger Dream automatically; a successful Main turn only schedules Extraction. The builtin command registry
  has no `/dream`, and Spark CLI, Desktop, mobile and the shared protocol add no command entry either.
- The Dream handler, lock, prompt, restricted execution and `memory_update` are kept, waiting for the product side to settle the project
  transcript isolation shape before a trigger point is wired in; this round adds no temporary entry or substitute command.
- The gate semantics stay inside the handler: scan at most once every 10 minutes; at least
  24 hours since the last successful Dream; the current project has at least 5 Main-equivalent sessions, excluding the current session, whose actual transcript file mtime is later than the last
  consolidation.
- The gate and the prompt use the same set of actual transcript session ids, and do not substitute the SessionStore `updated` time
  transcript mtime。
- The handler returns directly in a remote workspace. The remote decision is injected by bootstrap through a semantic runtime dependency
  and reads the current `workspaceIdentity` at call time; core does not copy the remote identity resolution rules, and after resume
  it does not reuse the startup snapshot.

Project session ownership is decided by the SessionStore workspace identity. The model-io writer and Dream use
the same `modelIoDir` derived from `storage.dir` (`debug` in development, `rollout` in other environments);
Dream only references the existing transcript/model-io of the selected durable sessions, builds no second transcript DB,
and does not fall back to scanning the fixed `~/.spark/cli/debug|rollout`. The current `modelIoDir` is still a Spark product-level directory,
so the handler must not be reconnected to the automatic turn chain until the project transcript isolation plan is settled.

### 7.2 Lock and run

```text
Dream handler gate
  |
  v
read <memoryRoot>/.consolidate-lock
  +-- mtime < 1h and PID alive --------------------------> skip
  `-- can take over
        |
        | write current PID + read-back ownership
        v
full Main context + real tools + exact Dream prompt
        |
        | restricted execution policy, at most 50 turns
        v
success ------------------------------------> keep the new lock mtime
error/abort ---------------------------> first-time lock is deleted; old lock is restored with empty content and original mtime
```

Dream reuses the execution policy of Extraction, with at most 50 model turns; the tool calls in the 50th response are still executed.
The prompt fixes four phases, orient, signal, consolidate, prune/index, and requires the final `MEMORY.md`
to stay under 200 lines, about 25KB. The Runtime does not implement a duplicate detector, automatic rebuild, snapshot
or file rollback based on the prompt.

The only mutation observer Dream allows records only the Memory Write/Edit and narrow
`rm` target paths in this Dream's tool-use. Recording happens when the tool-use enters the execution boundary, so it does not depend on the execution succeeding; it does not extend to
foreground, Extraction or general shell analysis.

### 7.3 `memory_update`

When Dream's `filesTouched` is non-empty, one pending update is appended:

```text
Dream filesTouched
  |
  v
pending memory_update
  |
  v
next Main attachment collection
  +-- consume and clear once
  +-- invalidate matching Recall/read-state path
  `-- emit exact provider-visible memory_update MCS
```

Only Dream produces `memory_update`. Foreground writes and Extraction do not produce this attachment. Even if the next provider request carrying
the update fails, it is not injected again.

## 8. Custom Agent Persistent Memory

`AgentProfile.memory` is a strict enum:

```ts
type AgentMemoryScope = "user" | "project" | "local";
```

The value after YAML parsing must match exactly, with no trim and no coercion. An illegal value records a profile diagnostic and ignores the
Memory field; the other fields of the profile stay valid.

The agent key uses only the non-Unicode-flag `/[^a-zA-Z0-9_-]/g` to replace every non-matching UTF-16 code unit
with `-`, with no extra slug rules; an empty result is `unknown`. Scope paths:

| scope     | Spark root                                           |
| --------- | ---------------------------------------------------- |
| `user`    | `<storage.dir>/agent-memory/<agent-key>/`            |
| `project` | `<workspace>/.spark/agent-memory/<agent-key>/`       |
| `local`   | `<workspace>/.spark/agent-memory-local/<agent-key>/` |

The project/local root is resolved against the workspace of that run when the child actually starts, and cannot be fixed to the app startup cwd.
Main Agent Memory, Recall, Extraction and Dream do not share these directories.

When Memory is in effect, the child system block injects the frozen `# Persistent Agent Memory` prompt and the matching scope
suffix. It reads `MEMORY.md` from that root:

- When the file is missing or empty, use the frozen exact empty text.
- When non-empty, take at most the first 200 lines or 25,000 JavaScript characters, with the frozen truncation warning.

When the profile explicitly declares `tools`, keep the original order and append the missing Write and Edit in turn, then apply the
profile's own `disallowedTools`. Read must not be added, and global disallowedTools are not applied. When `tools` is undefined, the default tool set
is not rewritten.

When `features.memory=false` or `use=false`, no custom root is created, no prompt is injected, and no tools are added.
private/team scope is not supported.

## 9. Provider-visible contract

The following must be frozen as semantically named fixtures and verified verbatim on the final Anthropic Messages request:

- `main-memory-default-index.md`
- `main-memory-semantic-recall.md`
- `main-memory-index.md`
- `selector-request.json`
- `recalled-memory.md`
- `extraction-prompt.md`
- `dream-prompt.md`
- `memory-update.md`
- `custom-agent-memory.md` and `custom-agent-scope-guidance.json`

Fixture metadata records at least the provider route, model, beta and sampling time.
Tests may normalize only runtime values such as root, cwd, session id, PID, mtime and current time; the Memory text, role,
message/block order, cache-control, schema, max tokens and tool projection must not be compared loosely.

The semantic fixture is the only golden for provider-visible text. The raw trajectory serves only as source proof and does not
define a second expected text in tests; Core, adapter, CLI E2E and WDIO must consume the same fixture, and each proves only the
generator, the final wire, the Runtime composition and the cross-process chain respectively.

The acceptance evidence is composed in two layers, with no new production capture logic: the Core runtime test freezes the
`ModelTextRequest` actually generated by the implementation; the adapter test uses the real `AiSdkModelAdapter` and a local Anthropic Messages
endpoint to capture the final HTTP body. Main/selector keep one more real network trace. Drift in the text, role,
order, cache-control, MCS beta, schema or tool projection of any layer fails the test.

Source code, types, fixture helpers and test names inside the Memory domain use Spark semantic naming and must not be named after an external product name or
a specific model name. Provider adapter tests and provider-visible contract fixtures may use real provider
and model values, but must not use them to name Memory internal types, variables, functions or helpers. The minimal extension of the model port is:

```ts
interface ModelTextRequest {
  responseJsonSchema?: JsonSchema;
}

interface AgentProfile {
  memory?: "user" | "project" | "local";
}

interface CreateModelAdapterOptions {
  modelIoDir?: string;
}
```

`responseJsonSchema` applies only to non-streaming `generateText`; the adapter restores the provider object output to the existing
text result. When the Anthropic transport receives an explicit schema it uses native `output_config.format`, to avoid falling back to a JSON tool because the Lite
model ID misses the SDK static capability table; the selector restores, at the existing compatibility fetch boundary, the manifest/query user messages
that the SDK merged. The former hits only non-streaming explicit schemas, the latter only the
selector's exact schema and text boundary; ordinary generate and stream requests are unchanged. Do not modify
`@spark/protocol`。

The following known dynamic system prompt differences are only recorded and not changed in this feature:

- Missing `Additional working directories: <WORKSPACE>`.
- OS line `darwin 24.3.0 arm64`, baseline `Darwin 24.3.0`.
- The current model description line differs from the baseline model description line.
- Missing `Assistant knowledge cutoff is January 2026.`.

Tools that Spark currently lacks also count as explicit tool-inventory differences; do not add Read or other
tools just to make the goldens identical. Apart from these explicit differences and dynamic values, the Memory provider-visible content must be identical.

## 10. Acceptance

Must cover:

| Scope | Scenarios |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Config/root | Settings default/persistence; reread on new/cold resume; active/child inheritance; enabled/use; local/remote identity; recompute on resume; old root not read; mkdir failure |
| Retrieval branch | `false -> default-index`, `true -> semantic-recall`; pointer/index and Selector/Recall are mutually exclusive; the raw boolean is defined only once |
| Main prompt/index | exact fixtures for the two Main prompts; exact request user-context source for a non-empty `MEMORY.md` on the default branch; any non-empty instruction source (including `MEMORY.md`) makes `context_prefix` render the instruction preamble once; cleanup of leading frontmatter/top-level HTML comments; missing/empty/unreadable is not injected; the semantic branch skips before reading; 200-line/25,000-character truncation; on-disk original read-state and partial marker; no refresh while running, incremental append when changed on cold resume and after compaction (announcements already sent are not rewritten), reread in a new session; four Main tasks; three child exclusions |
| Permission/file write | root containment; lowercase `.md`; sensitive segments; Write/Edit allow/deny; when originSessionId is missing, `node_type: memory` is added at the same time, and files with an existing non-empty origin are kept as is; Bash unchanged |
| Recall default branch | keep pointer/index; the Main turn does not scan, does not send the Selector, does not inject `relevant_memory` |
| Recall semantic branch | no pointer/index; branch-aware lifecycle covering prefetch, consume after the full tool batch, recursive scan, selector schema, order/duplicates, body limit, stale and the 61,440 gate; no Runtime override added |
| Extraction | success/error/abort; direct write; independent 3-word block; cursor; same-boundary snapshot; no cancel after Rewind; running+latest; 5th turn; header refresh; session close rejects new scheduling, discards pending, aborts running with bounded drain; remote workspace schedules as usual; Bash is decided by the session shell snapshot: when run through cmd.exe (cmd / Windows legacy-shell) `type # & ...` and `rm <root>/a.md` are denied, CMD read-only commands are allowed; posix / git-bash / POSIX legacy-shell behavior is unchanged (policy unit tests), the snapshot reaches the policy and a denied command does not reach the executor (runtime case) |
| Headless Extraction | `-p/--prompt` and `--target` inject the internal `extractionEnabled=false`; Main prompt/index/Recall unchanged; no Extraction snapshot read, no scheduler created, no Extraction request sent, no cursor advance, no Memory file written; TUI/app-server default behavior unchanged |
| Dream | no active trigger; handler's 24h/5 transcript mtimes/10m gate; lock; 50th turn; filesTouched; one-shot memory_update; `/dream` is an Unknown command |
| Custom agent | exact enum; three scopes; agent key; empty/truncated index; Write/Edit augmentation; Read intentional diff; disallowedTools |
| Settings viewer | off by default sends no catalog request; Desktop local profile catalog; empty-directory filtering; stable ordering; symlink/traversal rejection; workspace switch; virtual `MEMORY.md` parent node; missing index; raw body; 5 MiB single-file preview limit; English fact count singular/plural; explicit refresh; viewing sends no model request and writes no file; Web Remote / Mobile only show the local-viewing hint and make zero catalog calls |
| Upstream/downstream | generateText structured output; stream unchanged; Settings reaches the Agent only through the runtime-preference boolean; the viewer reads local disk only through the Desktop local Host Memory service; desktop continuous/mobile replayable do not pass Memory body; remote schedules Extraction as usual, the Dream handler skips |

Every implementation Phase must first update this document or the matching fixture, then add a failing test, implement the minimal behavior, run focused tests and do a
scope review. In the end it must run CLI workspace typecheck/lint, repo-level `pnpm typecheck`, `pnpm lint`
and `git diff --check`.

### 10.1 E2E and trajectory acceptance boundary

Memory end-to-end acceptance uses an isolated temporary workspace, temporary storage and a local scripted provider, must run from the
real `createSparkApp` entry and save the provider request trajectory. E2E does not replace the
focused tests in the table above; it proves that these rules combine correctly in the real Runtime chain.

The formal E2E must cover:

1. The Main Memory prompt appears in every Memory-enabled Main provider request and keeps the default branch's
   `MEMORY.md` pointer text; at session initialization a non-empty `MEMORY.md` also enters, as the exact request
   user-context source, the opening `context_prefix` announcement, and is not rewritten afterwards (an incremental announcement is appended when content changes on cold resume and after compaction). That non-empty
   source by itself, even without AGENTS.md, makes `context_prefix` render the instruction preamble once.
2. A Memory-enabled Main turn sends no Selector provider request and injects no `relevant_memory`; index consumption
   does not depend on the Selector.
3. A later successful Main turn without a direct Memory write fires Extraction fire-and-forget; the evidence of normal completion is
   observed in the test by an explicit drain, then reading the trajectory and the actual Memory files, and cannot rely on session close to wait for it.
4. Facts newly written by Extraction contain the fixed `metadata.node_type: memory` and keep the original
   `metadata.originSessionId`, and the
   `MEMORY.md` pointer is updated per the Main prompt; a later new session consumes that pointer directly from the default branch's request user-context source,
   and sends no Selector request for it. The same initialized session does not hot-reload the index.
5. A custom agent declaring persistent Memory gets the matching prompt, Write/Edit projection and an independent root;
   child writes also get `node_type: memory` and `originSessionId` filled in.
6. After Memory is turned off in Settings, the current Session keeps its original value; the provider
   request of a newly created Session contains no Main/custom Memory prompt, sends no selector/Extraction request, and creates no
   project/custom Memory root. The default prompt always sends the `# Memory, notes and feedback` section
   (see `../loop/system-prompt-contract.md`); it is unrelated to the Memory switch and does not count as a Memory prompt. After turning it back on, a newly created Session restores Memory, with no hot update of existing
   Runtime。
7. When a session is closed after an Extraction provider request has started but not yet returned: close finishes within a short budget,
   the running request receives abort, latest pending is discarded, and a late tool-use response cannot write files or trigger
   the next model request; a Main turn that completes after close also cannot schedule Extraction.
8. The Settings Memory module does not read the catalog when the Desktop switch is off; once on, it shows two
   local workspaces, the virtual `MEMORY.md` parent node and the raw Markdown from an isolated profile, reflects newly added files after a manual refresh, and
   files are kept after turning it off. Web Remote / Mobile only show the switch and the local desktop viewing hint, and do not call the catalog. When only
   the viewing action runs, the number of provider requests must stay unchanged.
9. When the headless Runtime has Memory enabled and a non-empty `MEMORY.md`, the Main request still satisfies the provider-visible contract of the currently active
   retrieval branch; after an explicit drain the trajectory has no Extraction request,
   and Project Memory files stay unchanged. CLI unit tests prove separately that `-p/--prompt` and `--target` both inject the gate and the TUI
   does not; assertions are expressed by `main` / `extraction` category, and a Selector that may start or cancel asynchronously is not counted in the fixed scenario
   total. This case does not duplicate the Desktop/mobile window tests.

Every run outputs the raw provider capture, the trajectory classified by `main | extraction | custom_agent`,
the file results and an assertion summary. Assertions use stable text markers and real request fields, not sleep, request
sequence numbers or model natural language to judge the chain.

The following combinations are not expanded into new black-box E2E:

- Dream currently has no product trigger entry; the handler/runtime integration tests keep covering the gate, lock, 50-turn,
  filesTouched and one-shot `memory_update`, and the adapter test covers the final provider body. Do not add
  `/dream`, auto Dream or an internal protocol entry for tests.
- The full equivalence classes of the three custom-agent scopes, task types, root/symlink/truncation/concurrency/errors continue to be covered by focused
  tests; E2E only picks one representative path to prove the real combination.
- The field-by-field wire contract of Anthropic Messages continues to be covered by the local Messages endpoint adapter test;
  the deterministic Runtime E2E uses a local provider and does not depend on the real network or online model availability.
- Desktop Settings adds a local read-only Memory viewer but no Agent protocol fields; Web Remote / Mobile
  keep only the switch and the local viewing hint, and do not extend a file viewer or remote Host aggregation. Desktop still keeps one Electron WDIO combination test that sends a message from the real
  composer and uses the provider capture, CLI Memory files and the final timeline state together to prove that the existing cross-process
  chain does not truncate Memory; the viewer is proven as a read-only projection by a separate Settings case with no provider request:

```text
Electron composer
      |
      v
Renderer -> Host -> stdio -> CLI Runtime -> Main provider request
                              |
                              +----------> Extraction -> Memory file
```

This WDIO only verifies the cross-process combination, does not push the Memory body or background state down to the Renderer/Host, and does not repeat all the
boundary permutations of the focused tests. Session close cancellation belongs to the CLI Runtime lifecycle and has no observable
Memory UI state; it is covered using the real `createSparkApp`, a blocking local provider and an actual `app.close()` in a headless
E2E, and no WDIO case that can only infer the cancellation result indirectly is duplicated.

## 11. Explicit non-goals

This round does not implement:

- A custom `memory.rootDir`, and migration, deletion or dual reading of old MVP data.
- `memory.write`, read-only Memory or capability status.
- Filling in the Read tool or special Read authorization.
- CLI/Desktop/mobile `/dream`, `/memory` commands or an Agent Memory body/background-state protocol.
- A public `--no-memory` flag, fully turning off Main Memory/Recall/custom-agent Memory, or a rollout gate to re-enable
  headless Extraction remotely.
- In the Settings viewer: editing, deletion, search, export, opening the directory, remote Host aggregation, custom-agent Memory
  or external `storage.dir` discovery.
- An automatic Dream trigger, `memory.autoDream` configuration or a temporary substitute entry.
- Substitute commands such as `/memory list/show/status/doctor/open`.
- Keyword Recall fallback, selector timeout or generic retry.
- foreground mutation observer、secret/PII scanner、prompt-injection classifier。
- Repository, manifest cache service, jobs.sqlite or a persistent cursor.
- transaction, snapshot, rollback, CAS, lease or a generic budget framework.
- private/team scope, sync, conflict merging, provenance or distillation.
- New telemetry, SLO or gray-release systems.
- The four non-Memory dynamic system prompt differences.
