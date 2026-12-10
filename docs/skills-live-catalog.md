# Skill live catalog

## Contract

An open session follows changes to the skill catalog: creating, deleting and renaming a skill, enabling, disabling, installing and uninstalling a plugin, and disabling a skill on the settings page all take effect on the next ordinary model request, with no new session needed.

- The only fact is the in-process skill catalog snapshot of the CLI (`SkillLoadOutcome`). The listing announcement, the `Skill` tool and the session's skill reference catalog all read the same snapshot.
- File watching only updates the snapshot. Each step of a model request reads only memory, and does not scan directories or read SKILL.md.
- The model-visible list only appends increments: a new or content-changed skill appends one line, and a deletion sends no notification. A list already sent is not rewritten, and the prompt prefix stays byte-stable.

```mermaid
sequenceDiagram
    participant FS as 文件系统
    participant E as 进程级目录条目
    participant R as 会话 Runtime
    participant H as 有效历史
    participant T as Skill tool
    FS->>E: 根目录或提交点事件
    E->>E: 300 ms 尾部去抖 → 全量重读 → 采纳
    R->>E: 普通输入准备时读快照（内存）
    R->>H: 回放已发指纹，计算新行
    opt 有新行
        R->>H: 先持久化，再提交 skills_listing
    end
    T->>E: 按名查快照
    opt 插件 skill
        T->>FS: 按插件扫描规则检查它的插件根（不跟随链接）
    end
    alt 未命中、命中项的文件已删除、或插件 skill 未通过检查
        T->>E: flush（跳过去抖立即重读）后再查一次
    end
    T->>FS: 读命中 skill 的 SKILL.md 正文
```

## Single fact and timing

- The snapshot comes from a process-level registry. Sessions with the same loader input share one entry: home, working directory, additional directories, config file path, user config path, plugin storage root, official plugin root, default-enabled plugins, built-in skill root, fixed disabled paths (built-in skills when dynamic workflow is off), and excluded plugins (visualize when there is no inline view host).
- Acquiring a view first registers the reference, then reads the disk immediately until no read is pending, so a new session sees the latest disk state. The watcher is closed when the last view is released. The protocol entry creates and injects the registry; the TUI and headless each build a private registry per app, with the same rules.
- Read timing: the snapshot is read from the view when the session first initializes the context, and at each ordinary input preparation (user input, a tool batch completing, text guide). Retry, model downgrade and stop hook continuation do not read.
- When a load fails, the last adopted snapshot is kept and a warn is recorded. A scan failure of a single root only records a diagnostic and does not affect other roots.

## Watch scope

The number of watches is independent of the number of skills and plugins. The rules are the same as the MCP config source (see [MCP dynamic catalog](./mcp-async-tool-catalog-cache.md#配置)): chokidar depth 0, one watcher per anchor, and the same path shares one system handle within the process.

| Object | Watched | Notes |
| ---------------------------------------------------- | ------------------- | ------------------------------------------------------------------------ |
| Skill roots of user, project, additional directories and `skills.roots` | Yes, directory entries | Only watches the addition, deletion, rename and newly created links of direct subdirectories. Dot directories and `node_modules` do not count |
| `SKILL.md` under a root (single-skill root) | Yes | Watched by file identity, registered whether it exists or is missing |
| A subdirectory with only directories and no `SKILL.md` yet | No | For example a category directory; a `SKILL.md` written later waits for the next full re-read |
| `SKILL.md` of an existing skill | No | An in-place change of name or description takes effect at the next full re-read |
| User and project config files | Yes, same path as MCP | Plugin enable/disable, the `skills` disable switch |
| `installed_plugins.json`, official plugin bundled shards | Yes, same path as MCP | Commit points of install, update and uninstall |
| Plugin directories and skill directories inside plugins | No | Plugin content is written only by the install flow; a manual edit does not take effect hot |
| Built-in skill directory | No | Fixed with the CLI version |

- The anchor of a directory entry is the directory itself. When the directory does not exist, it looks upward for an existing directory only within a known boundary: the user root is bounded by `~/.spark` and `~/.agents`, the project root by the worktree root (the working directory when there is no git), and additional directories and `skills.roots` by themselves. Nothing outside the boundary is watched, and large directories such as the user directory are not watched.
- Direct child files are not registered and so open no handle, so files like `.DS_Store` and `README.md` take no handle. Native events carry no file type: events for dot files are filtered by name and do not trigger a re-read; an event for an ordinary file like `README.md` triggers one full re-read, and the result is unchanged.
- After a newly bound watcher is ready, read once more, to remove the write window "between the read and the binding". No polling, and no timeout decides state; the only exception is the bind timeout breaker below, which only decides whether to keep watching, and the config content is still decided by the full disk read.
- Watch failure cap (the MCP config source follows the same): when a watcher for the same anchor and the same identity (`dev:ino`, covered files, directory listing) fails twice, watching stops and a warn is recorded (`<label> watcher stopped after repeated failures`, with the anchor path and the error).
  - Errors both before and after ready are counted. An error after the first ready rebinds once immediately; an error before the first ready is not actively scheduled, and rebinds at the next disk read.
  - Reset: the failure record of this anchor is cleared only when a valid file event is received after the watcher has gone through one disk-read commit (stable). So an occasional error after stabilizing can recover; a directory that sends an event and then errors after ready but before the first disk-read commit does not form a loop again through the reset.
  - Known gap: if each time the watcher survives one disk-read commit, then sends an event, then errors, the rule above counts every time as a recovery, and in the background it keeps rebinding and records one `watcher failed` warn each time. flush and new session creation are unaffected (each drain round ends), but there are extra disk reads and log writes. There is currently no evidence that such timing exists in a real environment.
  - Retry: when the directory is rebuilt (inode change), or the covered files or directory listing change, the identity differs and counting restarts from the 1st time. The failure record follows the entry; after the last view is released and the entry is closed it is dropped, and the next newly created entry tries again.
  - After watching stops, an already open session no longer follows this directory in real time; a new session acquiring a view or reusing the entry still re-reads in full and reads the latest config.
  - Reason: in 3.19.0 an error after the watcher is ready rebinds immediately, and when the new watcher errors again the loop has no cap (for example some Windows network share paths repeatedly report `UNKNOWN: unknown error, watch`). flush cannot wait for the drain to end, new session creation is held up, until the Host wait for the draft session times out.
- Bind timeout breaker (the MCP config source follows the same): one binding shares a total deadline of 1 second (`WATCH_BIND_TIMEOUT_MS`), timed from the start of the binding, and the stat of each anchor and the wait for a watcher to be ready or to error all wait only the remaining time. So one binding waits at most about 1 extra second, and it does not add up with the number of anchors.
  - stat timeout: this anchor stops watching with a timeout marker, and later bindings no longer stat it. The timeout only stops waiting; a stat already issued cannot be cancelled, and a late result is discarded.
  - Within one binding the same anchor is stat-ed only once, and multiple targets sharing it reuse that result (for example project-level config files are usually all anchored on the workspace). So the same anchor has only one result in a round: a slow anchor that did not time out builds its watcher as usual; a timed-out anchor records only one warn, and the timeout marker is not overwritten by an identity in the same round. Before the fix each target was stat-ed one by one, and on a slow disk the same anchor first got an identity and then timed out later, the timeout marker was overwritten by the identity, and every later binding stat-ed it again and waited out the full deadline again.
  - A watcher that is neither ready nor errored before the deadline: close this watcher and stop watching by the current identity; like the failure cap, try once more after the identity changes.
  - After the deadline passes, the anchors not yet processed in this round are no longer waited for: an anchor already being watched keeps its original watcher and does not trip, and is stat-ed as usual in the next round; one not yet watched and not yet stat-ed trips with a timeout marker; one already stat-ed but with no watcher built yet trips by its current identity, and no watcher is built. Before the fix an anchor already being watched tripped too, and a hung stat of one directory also shut down the normally working watches queued after it.
  - Each tripped anchor records one warn (`<label> watcher bind timed out`, with the anchor path and the milliseconds this binding has used). A trip does not schedule a rebind, does not count as a binding change, and is not reset by file events.
  - The trip state follows the entry, the same as the failure cap: dropped after the entry is closed, and the next newly created entry tries again. After watching stops, flush still re-reads in full, and a new session reads the latest config.
  - Reason: when a network drive responds slowly, a stat hangs or a watcher is neither ready nor errored, and the binding has no cap. New session creation waits for the entry creation or flush of the Skill catalog and the MCP config source to finish, and would wait forever. The timeout acts only on establishing the watch, and is a breaker decided by the owner, and does not decide the config content.
- Known gaps:
  - An in-place change of the name or description of an existing skill waits for the next full re-read: a root addition or deletion, a plugin or config change, a new session in the same workspace acquiring a view, or a flush triggered by a `Skill` tool miss. The body is always the latest, because the `Skill` tool reads the body only when called.
  - When `SKILL.md` is written only 300 ms after its directory appears, this skill also waits for the next full re-read to enter the list. A write inside the directory produces no event, so only a `SKILL.md` written within 300 ms after the directory appears is unaffected (for example writing the file right after `mkdir -p`); `cp -r` or `git clone` of a large directory may exceed this window. When called by name, a `Skill` tool miss re-reads immediately, so it can still be loaded, and the next step after loading appends it to the list. No watch is attached to such directories: a category directory never has a `SKILL.md`, the watch would be kept forever, and the count would grow with the number of directories.
  - When only the `SKILL.md` in a skill directory is deleted and the directory remains, there is no event, and the snapshot still has this skill until the next full re-read; when called by name, a failure to read the body re-reads once immediately, then returns not found (the model receives `<tool_use_error>Unknown skill: <name></tool_use_error>`).
  - When the boundary directory itself does not exist (for example there is no `~/.agents`), its first creation is not discovered, and waits for the next full re-read.
  - The native event differences between Windows and Linux only affect the number of re-reads and not the result: each time it re-reads in full and compares by content.

## Model-visible list

The list source is still `skills_listing`, and the header, the single-line format and the 250 character description truncation are the same as the existing format.

- Each line gets a fingerprint (a short sha256 of the whole line text, computed on the full format and unaffected by budget degradation).
- Replay `skillsListingDelta.fingerprints` from the `skills_listing` entry metadata in the effective history, to get the sent set.
- The current catalog is sorted by display name, and the lines whose fingerprint is not in the sent set go into this announcement. When there are no new lines nothing is appended.
- No notification is sent for a deleted skill; when the model calls it the `Skill` tool returns `Unknown skill: <name>` (the port throws `SkillNotFoundError`,
  and the message is still `Skill not found: <name>`; when the catalog has a name within edit distance 2, `. Did you mean <other>?` is added,
  for the rules see `apps/spark-cli/docs/design/v2/tool/00-tool-change-chain.md`, section 「工具错误的包装与文字」 (wrapping and wording of tool errors)). After a deletion, restoring with the same content does not resend.
- A content change (description, `when_to_use`, alias, path, qualified name) produces a new fingerprint, and the line is resent under the same header.
- When this announcement exceeds `skills.metadataBudget`, all lines of this announcement degrade to name plus path, the same as the existing rule.
- When the tool table has no `Skill`, no list is sent, with the same rule for the main session and subagent. Before the change a subagent did not check the tool table and always carried the list; now a custom subagent without `Skill` in its `tools` does not receive the list (Explore carries `Skill` and is unaffected).
- The list is rendered only by this collector. Before the change the ContextBuilder also rendered a full list, and the runtime took its text when announcing; now neither the ContextBuilder nor the subagent ContextBuilder renders the list, and they only decide the skill guidance in the system prompt by the catalog at session start.
- The first list of a new session is byte-identical to before the change (main session; for subagent see the previous item).

## Persistence, recovery and compact

- The metadata is `{ source: "skills_listing", skillsListingDelta: { names, fingerprints } }`, the two arrays have equal length, and are validated and copied at the persistence recovery and MessageHistory write boundary. `skillsListingDelta` is a loose key, with no new top-level source and no change to `SYNTHETIC_USER_MESSAGE_SOURCES`.
- Writes keep using the runtime reminder record: persist first, and commit to the history only after success; a failure is not counted into the sent set.
- Cold recovery, fork and rewind restore the metadata from the effective branch, and no longer rewrite the already restored list in place by the current catalog, so one prompt cache loss is no longer incurred.
- An old record without `skillsListingDelta` is not counted into the sent set: after an old session is upgraded, the next request appends one full list.
- compact uses the same collector with the kept segment as history: when the kept segment is empty it fills in the full list, and when partly kept it only fills in the missing lines, placed after the agent listing.
- Downgrade: when an old version cold-recovers it rewrites each `skills_listing` in place into its own full list, and multiple full lists appear. It only adds tokens, and does not cause read failures.

## Skill tool

- Name resolution looks only at the session snapshot (by `name` or `qualifiedName`), and no longer rescans the disk by the current working directory.
- On a miss, or when the `SKILL.md` of the hit no longer exists, flush once then look up again: a skill the model just wrote or just deleted may still be inside the debounce window, and flush re-reads in full immediately, with a deterministic result and no reliance on waiting. If still missed, the port throws `SkillNotFoundError` (the model receives `Unknown skill: <name>`), and does not return the raw file error.
- When the call is cancelled (for example the user stops) it checks before and after the flush: if already cancelled the re-read does not start; if cancelled in the middle of the re-read, the tool executor ends this call immediately, and the background re-read continues to finish and updates the snapshot.
- After a hit only the body of that `SKILL.md` is read, with the truncation cap unchanged.
- Before reading the body of a plugin skill, the plugin scan rules are rerun on its plugin root: the root, the skill directory and `SKILL.md` must not be links (a Windows junction also counts as a link). When the hit is not in the scan result it is handled as a miss, and after one flush the port throws `SkillNotFoundError` (the model receives `Unknown skill: <name>`). Reason: the plugin directory is not in the watch scope, and when after the snapshot is built a file is swapped for a link pointing outside the plugin there is no event, and reading only by the snapshot path would hand a file outside the plugin to the model; before the change every call scanned in full, and the same rule rejected it. There is still a millisecond-level window between the check and the read, the same as before the change. The rule checks only these three levels; directories above the root (the plugin install directory, the intermediate directories of a manifest nested root) are not checked, also the same as before the change. User and project skills do not get this check and keep following links.
- Behavior change: after Bash `cd` into a subdirectory, skills in the subdirectory `.spark/skills` can no longer be loaded (they could be loaded before but were not in the list). The directory is always resolved by the session working directory.

## Other entries

- The list of a subagent child session is taken once from the live snapshot at startup (filtered through the parent port), and does not change while running. The `Skill` tool of a subagent filters the allowed scope by the live snapshot at call time, and does not flush on a miss: a skill just written within the debounce window reports not found in the subagent, and waits for the next subagent. A skill added while running is not in the subagent's list, but can be loaded by name; a skill deleted while running reports not found. Not found (including names outside the `skills` allowlist) uses the same wording as the main session: the filtered port throws `SkillNotFoundError` and the model receives `Unknown skill: <name>`, and `Did you mean` picks only from the filtered catalog (2026-11-14, originally the unlabeled `Skill is not allowed for subagent`).
- The `/<skill-name>` guidance in the system prompt is still decided at session start (it appears only when there are skills at the start).
- The skill reference catalog of the session (`skills/referenceCatalog` with sessionId) reads the live snapshot; a draft request still rescans by workspace.
- The plugin reference reminder still uses the plugin reference catalog frozen at creation, intersected with the live skills, so skills of a disabled plugin no longer appear in the reminder.
- The skill details of context usage list the live catalog; the token count of the "skills" category is computed by the text of the list already announced. The two may differ: the details have new skills not yet announced, and a deleted skill appears only in the announced text.
- Out of scope: the skill port of a workflow child (stays frozen at creation), the TUI `/skill` list, the Host scanner of the settings page, conditional skills and nested directory discovery, and hot update of plugin Hooks and plugin Agents.

## Acceptance

| Coverage location | Assertions it owns |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| adapters watch primitive | Creating a subdirectory triggers a re-read; a write inside an existing skill directory does not trigger; a registered missing file hangs on the existing parent directory and is revoked once the file appears; when the root does not exist it hangs on an ancestor within the boundary and nothing outside the boundary is watched; dot directories do not trigger; ordinary files take no handle; 1 system handle per existing root; the MCP config source tests are unchanged and pass |
| adapters watch failure cap | When watching keeps erroring, at most 2 watchers are built and then it stops and records a warn; entry creation and flush can return and read the latest content; an occasional error after stabilizing recovers; watching restarts after a directory rebuild or an entry rebuild; when a watcher never becomes ready or a stat hangs, entry creation returns within the deadline, records a `watcher bind timed out` warn, later flush no longer builds a watcher and reads the latest content; when several anchors hang at once the total wait does not exceed one deadline; when several files share one anchor each binding stats only once, a slow anchor that did not time out is watched as usual, an anchor that succeeded first then hung records only 1 warn and later flush no longer stats or waits; when the stat of one anchor hangs, an already watched anchor skipped by the deadline keeps its watcher |
| adapters skill catalog loader | After config enables/disables a plugin the plugin skill appears or disappears; the disable switches of user and project config both take effect; a new plugin is read after the install record is committed; plugin names are reused across re-reads and follow after a plugin rename; the watch set does not include existing `SKILL.md`, subdirectories without `SKILL.md`, plugin directories and built-in directories; project config cannot add `skills.roots`; sessions with the same key share an entry |
| adapters catalog port | Look up the snapshot by name; hit after a flush on a miss; report `Skill not found` after a flush when the file of the hit has been deleted; report `Skill not found` when the `SKILL.md`, skill directory or root of a plugin skill is swapped for a link after the snapshot, while a user-level linked skill can still be loaded; no flush when cancelled; still report `Skill not found` if still missed; body truncation unchanged |
| core listing | First list byte-identical; not sent when the tool table has no `Skill`; an addition sends only the new line; a change resends; a deletion has no output; restoring with the same content has no output; budget degradation does not cause a resend; compact full fill and partial fill; an old record appends once; invalid metadata is not counted; a persistence failure is not committed |
| core runtime | The snapshot is read at ordinary input preparation, and a retry does not read; cold recovery does not rewrite the restored list; live and cold are equivalent |
| Desktop E2E | `conversation-session-plugin-skill-live-catalog` (already promoted): after round 1 a new workspace skill is created, and the round 2 request appends only this line; after the workspace config disables the plugin its skill returns not found |
