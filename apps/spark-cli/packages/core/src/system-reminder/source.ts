export type SystemReminderDeliveryChannel =
  | "current_turn"
  | "tool_result"
  | "history_continuity"
  | "mid_turn_event"
  | "real_user";

export type SystemReminderLifecycle =
  | "per_current_turn"
  | "runtime_local"
  | "tool_result"
  | "resume_history"
  | "mid_turn_event"
  | "real_user";

export type SystemReminderProviderVisibility = "provider_visible" | "provider_hidden";

export const SYSTEM_REMINDER_PERSISTED_SOURCES = [
  "context_prefix",
  "session_context",
  "environment",
  "model",
  "output_style_instructions",
  "language",
  "date",
  "skills_listing",
  "gen_ui_state",
  "tool_search_announcement",
  "agent_listing_delta",
  "todo_reminder",
  "silent_turn_reminder",
  "total_tokens_reminder",
  "read_truncation_notice",
  "tool_hook_context",
  "hook_context",
  "task_status",
  "tool_result_warning",
  "resume_referenced_session_context",
  "compact_file_reference",
  "plan_file_reference",
  "resume_goal_state",
  "goal_state_change",
  "plugin_reference",
  "bot_topic_context",
  "target_continuation",
  "goal_completion_verification",
  "rewind_notice",
  "conversation_fork",
  "selection_side_chat",
  "queued_system_notification",
] as const;

export const SYSTEM_REMINDER_PER_REQUEST_SOURCES = [
  "incoming_message",
  "memory_update",
  "relevant_memory",
  "runtime_mode",
  "plan_mode_exit",
  "output_style",
  "referenced_session_context",
  "model_anomaly",
  "prompt_attachment",
  "diagnostics",
] as const;

export type SystemReminderPersistedSource = (typeof SYSTEM_REMINDER_PERSISTED_SOURCES)[number];
export type SystemReminderPerRequestSource = (typeof SYSTEM_REMINDER_PER_REQUEST_SOURCES)[number];

export type SystemReminderSource = SystemReminderPersistedSource | SystemReminderPerRequestSource;

export interface SystemReminderSourceDescriptor {
  source: SystemReminderSource;
  channel: SystemReminderDeliveryChannel;
  lifecycle: SystemReminderLifecycle;
  isMeta: boolean;
  providerVisibility: SystemReminderProviderVisibility;
  evidenceLabel: string;
}

type DescriptorShape = Omit<SystemReminderSourceDescriptor, "source">;

const SYSTEM_REMINDER_TAG_PATTERN = /<\/?system-reminder\b/i;
const SYSTEM_REMINDER_NESTED_TAG_PATTERN = /<\/?system-reminder\b/gi;
const NON_MID_CONVERSATION_SYSTEM_SOURCES = new Set<SystemReminderSource>([
  // Page state is untrusted data, must stay inside the user-side untrusted wrapper, and cannot be promoted to system.
  // It is derived only after projection sorting ends and cannot reach the MCS merge; this is a defensive registration, and the order is guaranteed by the derivation step.
  "gen_ui_state",
  "session_context",
  "context_prefix",
  // The Fork and auxiliary conversation boundary must come before the new question; going through MCS would move it after the question and change the context order.
  "conversation_fork",
  "selection_side_chat",
  "target_continuation",
  "tool_result_warning",
  "goal_completion_verification",
  // The file body that compaction restores (the call explanation and the result) stays on the user side under both MCS settings; the reference hint for an oversized file uses
  // compact_file_reference, and still goes through MCS together with the other compaction attachments.
  // Fix reason: the body used to be combined as system with attachments such as the Agent list into one message, and the restore position and form the model saw differed from the result of reading a file.
  "resume_referenced_session_context",
]);

const SYSTEM_REMINDER_DESCRIPTORS: Record<SystemReminderSource, DescriptorShape> = {
  gen_ui_state: descriptor("current_turn", "resume_history", true, "sr.gen_ui_state"),
  tool_search_announcement: descriptor(
    "current_turn",
    "resume_history",
    true,
    "sr.tool_search_announcement",
  ),
  session_context: descriptor("current_turn", "resume_history", true, "sr.session_context"),
  environment: descriptor("current_turn", "resume_history", true, "sr.environment"),
  model: descriptor("current_turn", "resume_history", true, "sr.model"),
  // output style instruction: announced once when the content changes, and a reset is announced when it is cleared; after compaction it is restated per the latest one.
  output_style_instructions: descriptor(
    "current_turn",
    "resume_history",
    true,
    "sr.output_style_instructions",
  ),
  // Reply language: announced once when the Host's reply-language setting changes; after compaction it is restated per the latest one (docs/i18n/agent-reply-language.md).
  language: descriptor("current_turn", "resume_history", true, "sr.language"),
  date: descriptor("current_turn", "resume_history", true, "sr.date"),
  agent_listing_delta: descriptor("current_turn", "resume_history", true, "sr.agent_listing_delta"),
  incoming_message: descriptor("mid_turn_event", "mid_turn_event", true, "sr.incoming_message"),
  bot_topic_context: descriptor(
    "history_continuity",
    "resume_history",
    true,
    "sr.bot_topic_context",
  ),
  context_prefix: descriptor("current_turn", "resume_history", true, "sr.context_prefix"),
  skills_listing: descriptor("current_turn", "resume_history", true, "sr.skills_listing"),
  // Additional context of lifecycle hooks (SessionStart / UserPromptSubmit / Stop): written to the database first and then into history, and replayed as-is on cold restore.
  // Fix reason: it used to be written to memory only and was lost after a cold restore, which changed the provider request prefix and invalidated the cache.
  hook_context: descriptor("current_turn", "resume_history", true, "sr.hook_context"),
  memory_update: descriptor("current_turn", "per_current_turn", true, "sr.memory_update"),
  relevant_memory: descriptor("current_turn", "per_current_turn", true, "sr.relevant_memory"),
  runtime_mode: descriptor("current_turn", "per_current_turn", true, "sr.runtime_mode"),
  plan_mode_exit: descriptor("current_turn", "runtime_local", true, "sr.plan_mode_exit"),
  output_style: descriptor("current_turn", "per_current_turn", true, "sr.output_style"),
  referenced_session_context: descriptor(
    "current_turn",
    "per_current_turn",
    true,
    "sr.referenced_session_context",
  ),
  // Plugin conversation reference: after being generated in the current turn it is solidified as a
  // model-only synthetic notice, only appended afterwards and never rewritten; a cold restore rebuilds it from the original text to keep the cache prefix.
  plugin_reference: descriptor("current_turn", "per_current_turn", true, "sr.plugin_reference"),
  todo_reminder: descriptor("current_turn", "per_current_turn", true, "sr.todo_reminder"),
  silent_turn_reminder: descriptor(
    "current_turn",
    "resume_history",
    true,
    "sr.silent_turn_reminder",
  ),
  // Token budget countdown: written to the database at collection time and then committed, later requests only append; a cold restore replays the original text.
  total_tokens_reminder: descriptor(
    "current_turn",
    "resume_history",
    true,
    "sr.total_tokens_reminder",
  ),
  // Read partial-view hint: immediately after that batch of tool results, projected like the other attachments after a tool batch.
  read_truncation_notice: descriptor(
    "current_turn",
    "resume_history",
    true,
    "sr.read_truncation_notice",
  ),
  // Additional context of tool hooks: on the same batch channel as the Read partial-view hint, placed after this batch of tool results and before the hint.
  tool_hook_context: descriptor("current_turn", "resume_history", true, "sr.tool_hook_context"),
  task_status: descriptor("mid_turn_event", "mid_turn_event", true, "sr.task_status"),
  // Used only for inline warnings in the content of a tool result such as Read, and not persisted as a synthetic user notice.
  tool_result_warning: descriptor("tool_result", "tool_result", true, "sr.tool_result_warning"),
  // Compaction attachments (file restore, the reference hint for an oversized file, the plan file) bubble up like runtime_mode/environment/model,
  // keeping generation order among the attachments; under MCS, except for the file-restore body, they are merged into one system (for the body see NON_MID_CONVERSATION_SYSTEM_SOURCES).
  // Fix reason: the two do not bubble up when they are history_continuity, and the file restore stays on the user side;
  // the bubbled-up runtime_mode/environment/model would jump over them, and the order of compaction attachments would differ from the generation order.
  resume_referenced_session_context: descriptor(
    "current_turn",
    "resume_history",
    true,
    "sr.resume_referenced_session_context",
  ),
  compact_file_reference: descriptor(
    "current_turn",
    "resume_history",
    true,
    "sr.compact_file_reference",
  ),
  plan_file_reference: descriptor("current_turn", "resume_history", true, "sr.plan_file_reference"),
  resume_goal_state: descriptor(
    "history_continuity",
    "resume_history",
    true,
    "sr.resume_goal_state",
  ),
  goal_state_change: descriptor("mid_turn_event", "mid_turn_event", true, "sr.goal_state_change"),
  target_continuation: descriptor("real_user", "real_user", false, "sr.target_continuation"),
  goal_completion_verification: descriptor(
    "tool_result",
    "tool_result",
    true,
    "sr.goal_completion_verification",
  ),
  model_anomaly: descriptor("mid_turn_event", "mid_turn_event", true, "sr.model_anomaly"),
  rewind_notice: descriptor("history_continuity", "resume_history", true, "sr.rewind_notice"),
  conversation_fork: descriptor(
    "history_continuity",
    "resume_history",
    true,
    "sr.conversation_fork",
  ),
  selection_side_chat: descriptor(
    "history_continuity",
    "resume_history",
    true,
    "sr.selection_side_chat",
  ),
  prompt_attachment: descriptor("current_turn", "per_current_turn", true, "sr.prompt_attachment"),
  queued_system_notification: descriptor(
    "mid_turn_event",
    "mid_turn_event",
    true,
    "sr.queued_system_notification",
  ),
  diagnostics: descriptor("mid_turn_event", "mid_turn_event", true, "sr.diagnostics"),
  // Batch 4, 4a-0 (2026-09-12): the old plugin_ui_state source has been deleted, and what a plugin tells the model now goes through ui/update-model-context.
};

export const SYSTEM_REMINDER_SOURCES = Object.freeze([
  ...SYSTEM_REMINDER_PERSISTED_SOURCES,
  ...SYSTEM_REMINDER_PER_REQUEST_SOURCES,
]);

const MID_CONVERSATION_SYSTEM_SOURCES = new Set<SystemReminderSource>(
  SYSTEM_REMINDER_SOURCES.filter((source) => !NON_MID_CONVERSATION_SYSTEM_SOURCES.has(source)),
);

export function getSystemReminderDescriptor(
  source: SystemReminderSource,
): SystemReminderSourceDescriptor {
  const descriptor = SYSTEM_REMINDER_DESCRIPTORS[source];
  return {
    source,
    ...descriptor,
  };
}

export function isSystemReminderMetaSource(source: SystemReminderSource): boolean {
  return getSystemReminderDescriptor(source).isMeta;
}

export function isMidConversationSystemSource(source: SystemReminderSource): boolean {
  return MID_CONVERSATION_SYSTEM_SOURCES.has(source);
}

export function wrapSystemReminderForSource(
  source: SystemReminderSource,
  body: string | readonly string[],
): string {
  const sourceDescriptor = getSystemReminderDescriptor(source);
  if (sourceDescriptor.providerVisibility !== "provider_visible") {
    throw new Error(`System reminder source ${source} is not provider-visible`);
  }
  return wrapSystemReminder(sanitizeSystemReminderBody(body));
}

export function wrapSystemReminder(body: string | readonly string[]): string {
  const content = typeof body === "string" ? body : body.join("\n");
  if (content.length === 0) {
    throw new Error("System reminder body cannot be empty");
  }
  if (SYSTEM_REMINDER_TAG_PATTERN.test(content)) {
    throw new Error("System reminder body must not include nested system-reminder tags");
  }
  return ["<system-reminder>", content, "</system-reminder>"].join("\n");
}

export function sanitizeSystemReminderBody(body: string | readonly string[]): string {
  return escapeNestedSystemReminderTags(body);
}

function descriptor(
  channel: SystemReminderDeliveryChannel,
  lifecycle: SystemReminderLifecycle,
  isMeta: boolean,
  evidenceLabel: string,
): DescriptorShape {
  return {
    channel,
    lifecycle,
    isMeta,
    providerVisibility: "provider_visible",
    evidenceLabel,
  };
}

function escapeNestedSystemReminderTags(body: string | readonly string[]): string {
  const content = typeof body === "string" ? body : body.join("\n");
  // Consistent with the wrapper's rejection rules: a closing tag with spaces/case variants also neutralizes only the opening <.
  return content.replace(SYSTEM_REMINDER_NESTED_TAG_PATTERN, (tag) => `&lt;${tag.slice(1)}`);
}
