import { formatLocalIsoDate, type TraceContext } from "@spark/contracts";
import { buildCurrentDateSection } from "../../context/sections/current-date.js";
import {
  instructionFileRecord,
  parseLegacyInstructionFiles,
  renderInstructionDelta,
} from "../../context/sections/instruction-files.js";
import type {
  ContextBuildResult,
  ContextMetaUserAttachment,
  InstructionAnnouncement,
  InstructionRefreshReason,
} from "../../context/types.js";
import {
  buildEnvironmentAnnouncement,
  buildGitSystemContextSection,
  buildModelSection,
  environmentSnapshot,
  isEnvInfoGitRepository,
  type EnvironmentSnapshot,
} from "../../context/sections/env-info.js";
import {
  systemReminderAttachmentEntry,
  type RuntimeAttachmentEntry,
} from "../../agent/message-history.js";
import {
  buildDateChangeReminderBody,
  buildLanguageReminderBody,
  buildOutputStyleInstructionsBody,
  LANGUAGE_CLEARED_REMINDER,
  languageOfReminderBody,
  OUTPUT_STYLE_RESET_REMINDER,
} from "../helpers/runtime-reminders.js";
import { querySourceForTask } from "./turn-model-step-usage.js";
import { commitTurnRequestEntries } from "./turn-output-token-continuation.js";
import type { TurnRequestState } from "./turn-loop-state.js";
import { countContextPrefixMessages, traceContextToLogContext } from "../deps.js";
import type { Model, OutputStylePromptConfig } from "../deps.js";
import type { RuntimeMessageEntry } from "../../agent/message-history.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { buildContextHistoryEntries } from "./context-history-entries.js";
import { throwIfTurnAborted } from "../helpers/turn-errors.js";
import { buildProjectionAnchor } from "./projection-anchor.js";
import { persistRuntimeReminderMessage } from "./runtime-reminder-persistence.js";
import { supersedeContextComposition } from "../context-composition/state.js";
import { promptSnapshotFor } from "../helpers/prompt-snapshot.js";
import { resolveGenUiOutputDirectory } from "../helpers/gen-ui-output.js";
import { collectSkillsListingAttachment } from "../../skills/listing.js";
import { currentSkillCatalog } from "./context.js";

export function rebuildContextPrefix(
  runtime: AgentRuntimeInternal,
  options: { model?: Model; turnRequestEntries?: readonly RuntimeMessageEntry[] } = {},
): readonly RuntimeMessageEntry[] {
  // The notification is sent after the microtask (bootstrap tracker merge); by then the synchronous rebuild below has completed.
  supersedeContextComposition(runtime, "context_prefix");
  if (!runtime.contextBuilder || !runtime.contextInitialized) {
    // Before the first turn's context initialization, model/outputStyle changes may only refresh the synchronous preview,
    // and must not write the config-only fallback envInfo into config.envInfo. Otherwise the real context source
    // would take envInfo as explicitly provided externally and skip the platform and git probes.
    if (runtime.contextBuilder) {
      runtime.contextBuilder = runtime.createContextBuilderFromSnapshot(
        runtime.createConfigOnlyContextSnapshot(runtime.workingDirectory),
        runtime.memoryRoot,
        {
          memoryIndexContent: runtime.memoryIndexContent,
          model: options.model,
          persistEnvInfo: false,
        },
      );
    }
    return options.turnRequestEntries ?? runtime.messageHistory.borrowReadOnlyRuntimeEntries();
  }

  const contextSnapshot =
    runtime.contextSourceSnapshot ??
    runtime.createConfigOnlyContextSnapshot(runtime.workingDirectory);
  runtime.contextBuilder = runtime.createContextBuilderFromSnapshot(
    contextSnapshot,
    runtime.memoryRoot,
    { memoryIndexContent: runtime.memoryIndexContent, model: options.model },
  );
  const effectiveContextResult = runtime.contextBuilder.build();
  // When the main session's prompt snapshot applies to this model, system uses the snapshot's recorded bytes, not a render from current code.
  // Fix reason: system used to be rebuilt from current code every time, so after an upgrade or cold recovery the sent prefix bytes changed and the prompt cache went stale.
  const snapshot = promptSnapshotFor(runtime, options.model);
  const contextEntries: RuntimeMessageEntry[] = snapshot
    ? snapshot.system.map((message) => ({ message: structuredClone(message) }))
    : buildContextHistoryEntries(effectiveContextResult);
  const canonicalEntries = runtime.messageHistory.borrowReadOnlyRuntimeEntries();
  const canonicalConversationEntries = canonicalEntries.slice(
    countContextPrefixMessages(canonicalEntries),
  );

  runtime.latestContextBuildResult = effectiveContextResult;
  runtime.messageHistory.replaceMessages([...contextEntries, ...canonicalConversationEntries]);

  const turnEntries = options.turnRequestEntries;
  if (!turnEntries) return runtime.messageHistory.borrowReadOnlyRuntimeEntries();
  return [...contextEntries, ...turnEntries.slice(countContextPrefixMessages(turnEntries))];
}

// The environment, model, output style instructions and reply language in the input attachments
// （environment → model → output_style_instructions → language）。
// The ToolSearch announcement, agent listing and skills are appended by the turn-loop right after.
export async function appendRuntimeContextAnnouncements(
  runtime: AgentRuntimeInternal,
  state: TurnRequestState,
  model: Model,
  outputStyle: OutputStylePromptConfig | undefined,
  traceContext: TraceContext,
  signal?: AbortSignal,
): Promise<void> {
  const contextResult = runtime.latestContextBuildResult;
  // Reply language and environment are independent; the fetch is sent before the environment is read so the two waits overlap.
  const replyLanguage = readCurrentReplyLanguage(runtime, traceContext, signal);
  const environment = announcesEnvironment(contextResult)
    ? await resolveCurrentEnvironment(
        runtime,
        latestAnnouncedEnvironment(state.entries),
        traceContext,
        signal,
      )
    : undefined;
  const attachments = buildRuntimeContextAnnouncements(runtime, state.entries, {
    contextResult,
    environment,
    model,
    outputStyle,
    replyLanguage: await replyLanguage,
  });
  throwIfTurnAborted(signal);
  await persistAnnouncements(runtime, state, attachments, traceContext);
}

function announcesEnvironment(contextResult: ContextBuildResult | undefined): boolean {
  return contextResult?.sections.some((section) => section.source === "env_info") === true;
}

/**
 * The reply language is announced to the main thread only; every collection reads the current setting from the Host (no push, no cache).
 * null means nothing is set; undefined means not read or read failed, and only skips this announcement without affecting the turn.
 * The returned promise never rejects (docs/i18n/agent-reply-language.md).
 */
async function readCurrentReplyLanguage(
  runtime: AgentRuntimeInternal,
  traceContext: TraceContext,
  signal?: AbortSignal,
): Promise<string | null | undefined> {
  const read = runtime.readReplyLanguage;
  if (!read || querySourceForTask(runtime.config.taskType) !== "main_turn") return undefined;
  try {
    // await catches both a synchronous throw and a reject from the port.
    return await read({ sessionId: runtime.sessionId, signal, traceContext });
  } catch (error) {
    // Read once per input-attachment collection, on the same order as message flow: debug-log only, nothing written in production.
    runtime.logger?.debug("Reply language read skipped", {
      ...traceContextToLogContext(traceContext),
      event: "reply_language.read_skipped",
      module: "core.runtime",
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

/**
 * The pure computation part of the environment, model, output style instruction and reply language announcements; the current environment and reply language are read by the caller and passed in.
 * Shared by input-attachment collection (which reads the current environment) and context-composition rehearsal (which uses only history or the startup snapshot); both produce the same set of announcements.
 */
export function buildRuntimeContextAnnouncements(
  runtime: AgentRuntimeInternal,
  entries: readonly RuntimeMessageEntry[],
  input: {
    contextResult: ContextBuildResult | undefined;
    environment: EnvironmentSnapshot | undefined;
    model: Model;
    outputStyle: OutputStylePromptConfig | undefined;
    /** The Host's reply-language setting; null means nothing is set; by default (not read, read failed, context-composition rehearsal) it does not change.*/
    replyLanguage?: string | null;
  },
): RuntimeAttachmentEntry[] {
  if (!announcesEnvironment(input.contextResult)) return [];
  const last = lastAnnouncedAttachments(entries);
  const attachments: RuntimeAttachmentEntry[] = [];
  const previous = environmentOf(last.get("environment"))?.snapshot;
  const hasFullBlock = entries.some((entry) => environmentOf(entry)?.full);
  // The environment announcement carries the Desktop section and the session's Gen UI output directory (withDesktopContext, pure computation, creates no directories):
  // the formal request and the context-composition rehearsal use the same rule, so the rehearsed environment announcement matches the real first request.
  const environment = input.environment && withDesktopContext(runtime, input.environment);
  const announcement = environment
    ? buildEnvironmentAnnouncement(environment, previous, hasFullBlock)
    : null;
  if (announcement) attachments.push(environmentAttachment(announcement));
  const identity = buildModelSection(input.model)!;
  if (last.get("model")?.content !== identity.content) {
    attachments.push(systemReminderAttachmentEntry("model", identity.content));
  }
  // The output style is announced to the main thread only. It is re-announced when its content differs from the latest announcement;
  // when the style is cleared, if the latest announcement named a style, one reset is announced.
  if (querySourceForTask(runtime.config.taskType) === "main_turn") {
    const previousStyle = last.get("output_style_instructions")?.content;
    const instructions =
      buildOutputStyleInstructionsBody(input.outputStyle) ??
      (previousStyle === undefined ? undefined : OUTPUT_STYLE_RESET_REMINDER);
    if (instructions !== undefined && instructions !== previousStyle) {
      attachments.push(systemReminderAttachmentEntry("output_style_instructions", instructions));
    }
    // The reply language works the same way: re-announced when it differs from the latest announcement; when nothing is set (null), if the latest announcement named
    // a language, one clear is announced. A read failure is transient and is not treated as a clear, otherwise reading the same language next time would announce it again.
    const previousLanguage = last.get("language")?.content;
    const language = input.replyLanguage
      ? buildLanguageReminderBody(input.replyLanguage)
      : input.replyLanguage === null && previousLanguage !== undefined
        ? LANGUAGE_CLEARED_REMINDER
        : undefined;
    if (language !== undefined && language !== previousLanguage) {
      attachments.push(systemReminderAttachmentEntry("language", language));
    }
  }
  return attachments;
}

/**
 * The no-IO current environment: reuse the latest announcement in history (or the startup snapshot when there is none), replacing only the current cwd and shell.
 * Input-attachment collection uses it when the directory is unchanged; context-composition rehearsal always uses it (it does not re-probe repository status).
 */
export function baselineCurrentEnvironment(
  runtime: AgentRuntimeInternal,
  previous: EnvironmentSnapshot | undefined,
): EnvironmentSnapshot | undefined {
  const initial = runtime.contextSourceSnapshot?.envInfo ?? runtime.config.envInfo;
  const additionalWorkingDirectories = runtime.config.additionalDirectories ?? [];
  const baseline =
    previous ?? (initial ? environmentSnapshot(initial, additionalWorkingDirectories) : undefined);
  if (!baseline) return undefined;
  return {
    ...baseline,
    cwd: runtime.workingDirectory,
    shell: runtime.config.bashShellSelection?.display.name ?? baseline.shell,
    additionalWorkingDirectories: [...additionalWorkingDirectories],
  };
}

async function resolveCurrentEnvironment(
  runtime: AgentRuntimeInternal,
  previous: EnvironmentSnapshot | undefined,
  trace: TraceContext,
  signal?: AbortSignal,
): Promise<EnvironmentSnapshot | undefined> {
  const initial = runtime.contextSourceSnapshot?.envInfo ?? runtime.config.envInfo;
  const additionalWorkingDirectories = runtime.config.additionalDirectories ?? [];
  const baseline =
    previous ?? (initial ? environmentSnapshot(initial, additionalWorkingDirectories) : undefined);
  if (!baseline) return undefined;
  const cwd = runtime.workingDirectory;
  const shell = runtime.config.bashShellSelection?.display.name;
  const port = runtime.contextSourcePort;
  if (cwd === baseline.cwd || !port) {
    const current = baselineCurrentEnvironment(runtime, previous)!;
    if (!runtime.repositoryRecheckPending || !port) return current;
    // Fix reason: reusing history when the directory is unchanged meant a new runtime after cold recovery kept reporting the stored 'is a repository';
    // after a mid-session git init and cold recovery, the environment announcement still said false. A new runtime re-reads once on its first announcement, taking only is-repository;
    // platform, shell and system version still come from history.
    const facts = await port.resolveEnvironment(
      { workingDirectory: cwd, effectiveShellDisplayName: shell, trace },
      { signal },
    );
    throwIfTurnAborted(signal);
    runtime.repositoryRecheckPending = false;
    return { ...current, isGitRepository: isEnvInfoGitRepository(facts) };
  }
  // The new directory's repository status must be re-probed; the envInfo frozen to the starting directory cannot be reused.
  const facts = await port.resolveEnvironment(
    { workingDirectory: cwd, effectiveShellDisplayName: shell, trace },
    { signal },
  );
  throwIfTurnAborted(signal);
  runtime.repositoryRecheckPending = false;
  // cwd/shell and the facts come from one read, so the announcement is self-consistent. Changes during IO are not retried:
  // history is the only baseline, and the next request compares the latest announcement with the current state and re-announces.
  return environmentSnapshot(
    { ...facts, cwd, shell: shell ?? facts.shell },
    additionalWorkingDirectories,
  );
}

/**
 * When the context builder adds the Desktop section (forge_desktop, and not a custom system prompt, workflow sub-agent or subagent),
 * the environment announcement carries the Desktop section and the session's Gen UI output directory; otherwise it carries neither.
 * The directory is keyed by sessionId (default current session); on fork the child session id is passed, writing the environment update for the child (buildChildEnvironmentUpdate).
 * When forking to another cwd, the child session's workspace path (its cwd) is also passed, so the directory and the child's own announcement use the same key.
 */
function withDesktopContext(
  runtime: AgentRuntimeInternal,
  snapshot: EnvironmentSnapshot,
  sessionId: string = runtime.sessionId,
  workspacePath?: string,
): EnvironmentSnapshot {
  const { visualizationDirectory: _directory, desktopContext: _desktop, ...current } = snapshot;
  if (
    !runtime.latestContextBuildResult?.sections.some(
      (section) => section.source === "desktop_context",
    )
  )
    return current;
  const directory = resolveGenUiOutputDirectory(runtime, sessionId, workspacePath);
  return {
    ...current,
    desktopContext: true,
    ...(directory ? { visualizationDirectory: directory } : {}),
  };
}

/**
 * The environment update fork writes for the child session: other facts come from previous (the latest announcement in the child session's post-recovery model view); the Desktop section and
 * Gen UI directory are re-derived from the runtime's current state, keyed by the child session id; returns undefined when nothing changed.
 * Fix reason: the update used to reuse the parent session's facts wholesale, replacing only the directory, copying even 'is on Desktop' from the parent. When forking a Desktop
 * session from a terminal, the update still carried the whole Desktop explanation, which did not match the child's actual runtime surface. It now shares withDesktopContext with ordinary environment announcements.
 * Fix reason: when forking to a managed worktree the child session changed cwd, but cwd used to come from the parent and the directory was computed from the parent's workspace path.
 * If the child session's first request was a new-turn notification, the model would see the parent's working directory and could use absolute paths to modify files in the parent's directory
 * instead of the worktree; generated files also went to the directory computed from the parent's path, not the child's own directory.
 * Now when childCwd is passed, cwd takes it and the directory is computed from it.
 */
export function buildChildEnvironmentUpdate(
  runtime: AgentRuntimeInternal,
  previous: EnvironmentSnapshot,
  childSessionId: string,
  hasFullBlock: boolean,
  childCwd?: string,
): RuntimeAttachmentEntry | undefined {
  const child = childCwd ? { ...previous, cwd: childCwd } : previous;
  const announcement = buildEnvironmentAnnouncement(
    withDesktopContext(runtime, child, childSessionId, childCwd),
    previous,
    hasFullBlock,
  );
  return announcement ? environmentAttachment(announcement) : undefined;
}

/**
 * Skill-list delta: replay the announced lines against the given history, from the live catalog's current snapshot.
 * Input-attachment collection compares against the whole history; compaction compares against the preserved segment (otherwise the first request after compact has no skill list).
 * An already-restored list is not rewritten: lines that changed after cold recovery or rewind are appended by the next collection, keeping the prompt prefix byte-stable.
 */
export function collectSkillsListing(
  runtime: AgentRuntimeInternal,
  entries: readonly RuntimeMessageEntry[],
  tools: readonly { name: string }[],
): RuntimeAttachmentEntry | undefined {
  return collectSkillsListingAttachment({
    outcome: currentSkillCatalog(runtime),
    entries,
    tools,
    metadataBudget: runtime.config.skillMetadataBudget,
  });
}

export async function appendRuntimeSkillsAnnouncement(
  runtime: AgentRuntimeInternal,
  state: TurnRequestState,
  tools: readonly { name: string }[],
  traceContext: TraceContext,
): Promise<void> {
  const entry = collectSkillsListing(runtime, state.entries, tools);
  await persistAnnouncements(runtime, state, entry ? [entry] : [], traceContext);
}

/**
 * Pre-request announcements: instructions -> session_context -> date.
 * Runs before every model request, unaffected by the input attachments' skip rules.
 */
export async function appendRequestAnnouncements(
  runtime: AgentRuntimeInternal,
  state: TurnRequestState,
  traceContext: TraceContext,
  signal?: AbortSignal,
): Promise<void> {
  const sessionContext = await resolveSessionContextAnnouncement(
    runtime,
    state.entries,
    "request",
    traceContext,
    signal,
  );
  await persistAnnouncements(
    runtime,
    state,
    buildRequestAnnouncements(runtime, state.entries, sessionContext),
    traceContext,
  );
}

/**
 * The pre-request announcements needed after dedup against the given history.
 * Instruction files (including the Memory index) are compared by announced file, see buildInstructionAnnouncement; the delta's reason
 * comes from runtime state (session_start at startup, compaction after the commit re-read).
 * After compact removes old announcements, re-announce once from the remaining history. The Git session context is read by the caller under the same rule and passed in.
 */
export function buildRequestAnnouncements(
  runtime: AgentRuntimeInternal,
  entries: readonly RuntimeMessageEntry[],
  sessionContext?: RuntimeAttachmentEntry,
  contextResult: ContextBuildResult | undefined = runtime.latestContextBuildResult,
): RuntimeAttachmentEntry[] {
  const instructions = buildInstructionAnnouncement(
    currentInstructions(contextResult),
    entries,
    runtime.instructionRefreshReason ?? "session_start",
    runtime.unreadableInstructionPaths,
  );
  return [
    ...(instructions ? [instructions] : []),
    ...buildSessionContextAndDate(runtime, entries, sessionContext),
  ];
}

function buildSessionContextAndDate(
  runtime: AgentRuntimeInternal,
  entries: readonly RuntimeMessageEntry[],
  sessionContext?: RuntimeAttachmentEntry,
): RuntimeAttachmentEntry[] {
  const attachments = sessionContext ? [sessionContext] : [];
  const previousDate = lastAnnouncedAttachments(entries).get("date");
  // The date always comes from the runtime clock: the context snapshot's date is frozen at session start, and after a cross-day compact,
  // when the remaining history has no date announcement, falling back to it would announce a stale date first.
  const date = formatLocalIsoDate(runtime.now());
  const initialDate = buildCurrentDateSection(date)!.content;
  const changedDate = buildDateChangeReminderBody(date);
  if (previousDate?.content !== initialDate && previousDate?.content !== changedDate) {
    attachments.push(
      systemReminderAttachmentEntry("date", previousDate ? changedDate : initialDate),
    );
  }
  return attachments;
}

/**
 * The pre-request announcements compaction places before the summary: sources already in the preserved segment are not repeated, and date is also judged by source.
 * date is not compared by content: when the preserved segment has a stale date, adding a date change before the summary would make
 * the next request append another against the preserved segment's old date, so the same request would show it twice.
 * Instruction announcements accept only whole blocks: when the preserved segment has a whole block, nothing is placed and content changes are appended as a delta by the next request; when it has none
 * (having only deltas counts as none), the whole block is placed, with content from instructionSource (compaction's re-read result, not handed to the runtime before commit).
 * Fix reason: instruction announcements used to be the exception - when the preserved segment had a whole block with changed content, a delta was placed before the summary; the delta landed before the preserved segment,
 * out of order with the old announcement there, so the next request took the preserved segment's old announcement as latest and appended the same delta again.
 */
export function buildCompactLeadingAnnouncements(
  runtime: AgentRuntimeInternal,
  keptEntries: readonly RuntimeMessageEntry[],
  sessionContext?: RuntimeAttachmentEntry,
  instructionSource: ContextBuildResult | undefined = runtime.latestContextBuildResult,
): RuntimeAttachmentEntry[] {
  const kept = lastAnnouncedAttachments(keptEntries);
  const current = announcedInstructionFiles(keptEntries)
    ? undefined
    : currentInstructions(instructionSource);
  return [
    ...(current ? [fullInstructionAttachment(current)] : []),
    ...buildSessionContextAndDate(runtime, keptEntries, sessionContext).filter(
      (entry) => !kept.has(entry.metadata.source),
    ),
  ];
}

function currentInstructions(
  result: ContextBuildResult | undefined,
): ContextMetaUserAttachment | undefined {
  return result?.metaUserAttachments.find((item) => item.source === "context_prefix");
}

/**
 * Once sent, instruction announcements (instruction files and the Memory index) are not rewritten; changes are appended as deltas at the end.
 * Announced files are derived from history only: the latest whole announcement, then the later deltas applied in order (files overrides the same path, removed deletes).
 * Current files come from the runtime's latest build (read at startup and after compaction commit). With no whole announcement in history, a whole one is sent;
 * when files changed or were added, or an announced file no longer exists, a delta is appended; when everything matches, nothing is sent.
 * Fix reason: on cold recovery and rewind the instruction announcements in history used to be rewritten in place to the current content, changing the sent prefix bytes,
 * invalidating the prompt cache and also failing the provider's signature check on thinking bound to that prefix.
 */
function buildInstructionAnnouncement(
  current: ContextMetaUserAttachment | undefined,
  entries: readonly RuntimeMessageEntry[],
  reason: InstructionRefreshReason,
  unreadable: ReadonlySet<string> = new Set(),
): RuntimeAttachmentEntry | undefined {
  const announced = announcedInstructionFiles(entries);
  if (!announced) return current ? fullInstructionAttachment(current) : undefined;
  const currentFiles = current?.files ?? [];
  const changed = currentFiles.filter((file) => {
    const previous = announced.get(file.path);
    const record = instructionFileRecord(file);
    return !previous || previous.hash !== record.hash || previous.type !== record.type;
  });
  // An unreadable file does not count as deleted; the model keeps the announced copy.
  const removed = [...announced.keys()].filter(
    (path) => !unreadable.has(path) && !currentFiles.some((file) => file.path === path),
  );
  if (changed.length === 0 && removed.length === 0) return undefined;
  return instructionAttachment(renderInstructionDelta(changed, removed, reason), {
    files: changed.map(instructionFileRecord),
    ...(removed.length > 0 ? { removed } : {}),
    reason,
  });
}

function fullInstructionAttachment(current: ContextMetaUserAttachment): RuntimeAttachmentEntry {
  return instructionAttachment(current.content, {
    files: (current.files ?? []).map(instructionFileRecord),
  });
}

function announcedInstructionFiles(
  entries: readonly RuntimeMessageEntry[],
): Map<string, InstructionAnnouncement["files"][number]> | undefined {
  const records = entries.filter(
    (entry): entry is RuntimeAttachmentEntry =>
      entry.kind === "attachment" && entry.metadata.source === "context_prefix",
  );
  const fullIndex = records.findLastIndex((record) => !record.metadata.instructions?.reason);
  if (fullIndex === -1) return undefined;
  const files = new Map<string, InstructionAnnouncement["files"][number]>();
  for (const record of records.slice(fullIndex)) {
    // Old records have no metadata and can only be whole announcements; the files are split out by title line.
    const announcement = record.metadata.instructions ?? {
      files: parseLegacyInstructionFiles(record.content),
    };
    for (const file of announcement.files) files.set(file.path, file);
    for (const path of announcement.removed ?? []) files.delete(path);
  }
  return files;
}

function instructionAttachment(
  content: string,
  instructions: InstructionAnnouncement,
): RuntimeAttachmentEntry {
  return {
    ...systemReminderAttachmentEntry("context_prefix", content),
    metadata: { source: "context_prefix", instructions },
  };
}

/**
 * compaction restates the environment, model, output style instructions and reply language:
 * when the preserved segment already has a whole environment block or a same-kind announcement, do not repeat; otherwise take the latest announcement before compact.
 * With none in history, do not restate; the next request's input-attachment collection fills it in.
 * When the latest output style announcement is a reset, do not restate. compaction does not read the reply language from the Host.
 */
export function restateContextAfterCompact(
  runtime: AgentRuntimeInternal,
  preCompactEntries: readonly RuntimeMessageEntry[],
  keptEntries: readonly RuntimeMessageEntry[],
): RuntimeAttachmentEntry[] {
  return [
    ...(runtime.latestContextBuildResult?.sections.some((section) => section.source === "env_info")
      ? restateEnvironmentAndModel(preCompactEntries, keptEntries)
      : []),
    ...restateLatestAnnouncements(preCompactEntries, keptEntries),
  ];
}

function restateEnvironmentAndModel(
  preCompactEntries: readonly RuntimeMessageEntry[],
  keptEntries: readonly RuntimeMessageEntry[],
): RuntimeAttachmentEntry[] {
  const attachments: RuntimeAttachmentEntry[] = [];
  if (!keptEntries.some((entry) => environmentOf(entry)?.full)) {
    const snapshot = preCompactEntries
      .map(environmentOf)
      .findLast((value) => value !== undefined)?.snapshot;
    const announcement = snapshot ? buildEnvironmentAnnouncement(snapshot, undefined, false) : null;
    if (announcement) attachments.push(environmentAttachment(announcement));
  }
  const latestModel = lastAnnouncedAttachments(preCompactEntries).get("model");
  if (latestModel && !lastAnnouncedAttachments(keptEntries).has("model")) {
    attachments.push(systemReminderAttachmentEntry("model", latestModel.content));
  }
  return attachments;
}

// Restored and cloned entries had their environment metadata validated at hydrate / clone time, so they are read directly here.
function environmentOf(entry: RuntimeMessageEntry | undefined) {
  return entry?.kind === "attachment" && entry.metadata.source === "environment"
    ? entry.metadata.environment
    : undefined;
}

/** A snapshot of the latest environment announcement in history.*/
export function latestAnnouncedEnvironment(entries: readonly RuntimeMessageEntry[]) {
  return environmentOf(lastAnnouncedAttachments(entries).get("environment"))?.snapshot;
}

function environmentAttachment(
  announcement: NonNullable<ReturnType<typeof buildEnvironmentAnnouncement>>,
): RuntimeAttachmentEntry {
  return {
    ...systemReminderAttachmentEntry("environment", announcement.content),
    metadata: { source: "environment", environment: announcement.environment },
  };
}

// Output style instructions and reply language: when the preserved segment has no same-kind announcement, restate the latest pre-compact one in order;
// when the latest is that source's own reset / clear announcement, do not restate.
const RESTATED_SOURCES = [
  ["output_style_instructions", OUTPUT_STYLE_RESET_REMINDER],
  ["language", LANGUAGE_CLEARED_REMINDER],
] as const;

function restateLatestAnnouncements(
  preCompactEntries: readonly RuntimeMessageEntry[],
  keptEntries: readonly RuntimeMessageEntry[],
): RuntimeAttachmentEntry[] {
  const kept = lastAnnouncedAttachments(keptEntries);
  const previous = lastAnnouncedAttachments(preCompactEntries);
  return RESTATED_SOURCES.flatMap(([source, sentinel]) => {
    const latest = previous.get(source);
    return latest && !kept.has(source) && latest.content !== sentinel
      ? [systemReminderAttachmentEntry(source, latest.content)]
      : [];
  });
}

/** The language of the latest reply-language announcement in history (escaped, for title generation); undefined when there is no announcement or the latest is a clear.*/
export function latestAnnouncedLanguage(
  entries: readonly RuntimeMessageEntry[],
): string | undefined {
  const latest = lastAnnouncedAttachments(entries).get("language");
  return latest && languageOfReminderBody(latest.content);
}

/**
 * The Git session context is decided once per window (the history at session start or after a compaction), from history alone:
 * with an existing Git announcement, reuse it and read nothing (not even on a directory change). When a date announcement already precedes the request, this window's first request
 * already decided (date is written in the same batch after deciding), so read nothing: no Git then, entering a repository later, or continuing after cold recovery all behave the same.
 * Otherwise read Git for the current directory and announce only if it is a repository; when not in one, do not announce, and remember the directory (whether it is a repository is decided by looking up
 * .git on the filesystem and is always definitive). compaction decides for the compressed history: reuse a Git announcement in the preserved segment, otherwise read.
 * Git read at new-session initialization is used once, only for the first decision (when the directory is unchanged); a restored snapshot comes from storage and does not count.
 * The Git that is read enters only announcements; it does not change the runtime's context snapshot.
 * Fix reason: whether to read used to be decided by 'did the last build result have a Git section'; a session started outside a repository,
 * or one that compacted once outside a repository, would never announce Git even after entering one. Now after entering a repository it announces from the next window on.
 * Fix reason (the date judgment): a non-repository window has no Git announcement, and 'already decided' used to live only in runtime memory; the
 * new runtime after cold recovery read Git and announced again, contradicting the environment announcement's "Is a git repository: false". Now a restored window, like a live one,
 * follows history and does not read Git; the new runtime only reports in the environment announcement what it read about repository status.
 */
export async function resolveSessionContextAnnouncement(
  runtime: AgentRuntimeInternal,
  entries: readonly RuntimeMessageEntry[],
  occasion: "request" | "compaction",
  trace: TraceContext,
  signal?: AbortSignal,
): Promise<RuntimeAttachmentEntry | undefined> {
  // Sub-agents and custom system prompts carry no Git (same branch as the context builder).
  if (runtime.config.subagentContext || runtime.config.systemPrompt?.trim()) return undefined;
  // The prefetch serves only the first decision, whether or not this history has Git; otherwise a compaction long after would use the stale snapshot.
  const prefetched = runtime.sessionStartGitPrefetch === true;
  runtime.sessionStartGitPrefetch = false;
  const last = lastAnnouncedAttachments(entries);
  if (last.has("session_context")) return undefined;
  if (occasion === "request" && last.has("date")) return undefined;
  const directory = runtime.workingDirectory;
  // Directories this runtime has confirmed are not repositories are not checked again in later windows. Fix reason: when not in a repository, every decision ran a
  // git check, which on a slow filesystem could wait out the git command timeout.
  if (runtime.nonGitDirectories?.has(directory)) return undefined;
  const snapshot = runtime.contextSourceSnapshot;
  const port = runtime.contextSourcePort;
  if (!snapshot || !port) {
    // With no context port, the session-start snapshot is the only Git source.
    return startSnapshotSessionContext(runtime);
  }
  if (prefetched && directory === snapshot.workingDirectory) {
    // Fix reason: the startup snapshot used to be unable to tell 'definitely not a repository' from 'not read', remembered nothing when empty, and the second request checked again.
    // Now it comes from a filesystem lookup, 'not a repository' is a definitive conclusion, and the directory is remembered the same way.
    if (snapshot.envInfo.isGitRepository === false) rememberNonGitDirectory(runtime, directory);
    return startSnapshotSessionContext(runtime);
  }
  const git = await port.resolveGitContext({ workingDirectory: directory, trace }, { signal });
  throwIfTurnAborted(signal);
  const content = buildGitSystemContextSection({ ...snapshot.envInfo, ...git })?.content;
  if (content) return systemReminderAttachmentEntry("session_context", content);
  if (git.isGitRepository === false) rememberNonGitDirectory(runtime, directory);
  return undefined;
}

/**
 * Git session context for context-composition rehearsal: same decision rule as resolveSessionContextAnnouncement, but no IO,
 * no sessionStartGitPrefetch consumption and no non-repository directory memory; when Git must be read it always takes the startup snapshot.
 */
export function previewSessionContextAnnouncement(
  runtime: AgentRuntimeInternal,
  entries: readonly RuntimeMessageEntry[],
  contextResult: ContextBuildResult | undefined,
): RuntimeAttachmentEntry | undefined {
  if (runtime.config.subagentContext || runtime.config.systemPrompt?.trim()) return undefined;
  const last = lastAnnouncedAttachments(entries);
  if (last.has("session_context") || last.has("date")) return undefined;
  if (runtime.nonGitDirectories?.has(runtime.workingDirectory)) return undefined;
  const content = contextResult?.metaUserAttachments.find(
    (item) => item.source === "session_context",
  )?.content;
  return content ? systemReminderAttachmentEntry("session_context", content) : undefined;
}

function rememberNonGitDirectory(runtime: AgentRuntimeInternal, directory: string): void {
  (runtime.nonGitDirectories ??= new Set()).add(directory);
}

function startSnapshotSessionContext(
  runtime: AgentRuntimeInternal,
): RuntimeAttachmentEntry | undefined {
  const content = runtime.latestContextBuildResult?.metaUserAttachments.find(
    (item) => item.source === "session_context",
  )?.content;
  return content ? systemReminderAttachmentEntry("session_context", content) : undefined;
}

function lastAnnouncedAttachments(
  entries: readonly RuntimeMessageEntry[],
): Map<string, RuntimeAttachmentEntry> {
  const last = new Map<string, RuntimeAttachmentEntry>();
  for (const entry of entries) {
    if (entry.kind === "attachment") last.set(entry.metadata.source, entry);
  }
  return last;
}

export async function persistAnnouncements(
  runtime: AgentRuntimeInternal,
  state: TurnRequestState,
  attachments: readonly RuntimeAttachmentEntry[],
  traceContext: TraceContext,
  model?: Model,
): Promise<void> {
  for (const entry of attachments) {
    // Only a successful persistence counts as announced; the same history serves recovery, dedup and the provider projection.
    // The same hidden-reminder record as the ToolSearch announcement and the compaction attachments: no top-level source is written,
    // because old App versions validate that field against a closed list and a new value would make them reject the whole session.
    // A hidden reminder is not a conversation message and does not move the conversation pointer (the compaction coverage boundary and timeline anchor read it).
    const persisted = await persistRuntimeReminderMessage.call(runtime, entry, traceContext, {
      model,
      anchor: buildProjectionAnchor(traceContext, "synthetic"),
    });
    commitTurnRequestEntries(runtime, state, [persisted]);
  }
}
