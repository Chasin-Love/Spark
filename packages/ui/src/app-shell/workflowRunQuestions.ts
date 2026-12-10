/**
 * The pure display rules for pending questions (escalation Q&A).
 *
 * Split out of workflowRunPanel.ts (the eslint max-lines 400 gate, the same precedent as WorkflowRunSidePaneSections.tsx):
 * that file carries the details page's four existing rule groups (budget math, Cancel availability, result judgment, event-row
 * summaries); escalation Q&A is a new family of vocabulary, and adding it there would push the file past the gate.
 */

const WAITED_MINUTE_MS = 60_000;
const WAITED_HOUR_MS = 60 * WAITED_MINUTE_MS;
const WAITED_DAY_MS = 24 * WAITED_HOUR_MS;

/**
 * The bit of intl capability this module needs, declared in place rather than borrowed from workflowRunPanel.
 *
 * It is a structural type, and writing one copy on each side cannot drift (the shape is fixed by react-intl's formatMessage), while importing
 * a type buys an unneeded module dependency - the whole point of splitting the file is not having that dependency.
 */
type FormatMessage = (descriptor: { id: string }, values?: Record<string, string>) => string;

/**
 * "How long has this question been waiting" - the first thing a reader asks on seeing a pending question.
 *
 * A pure function, with `now` injected by the caller (the component feeds it a fresh moment at fixed intervals): a waiting run **emits exactly no events**,
 * so we cannot "recompute in passing on the next projection update" - that would keep a question stuck for half an hour displaying as "just now".
 *
 * The copy reuses the existing `sidePane.time.*` family (already present in both languages), rather than minting a new set of keys for the same meaning.
 *
 * Three boundaries worth recording:
 *   - `askedAt` absent (events replayed from old journals lack this field) -> return undefined and render no label at all,
 *     rather than displaying a made-up "just now".
 *   - Clock skew putting `askedAt` in the future (the asking moment is minted by the CLI process, which under a remote session is not even
 *     the same machine as the render process) -> clamp to "just now". A negative duration is worse than showing nothing.
 *   - The ladder stops at "days": a parked question can by design wait indefinitely (no timeout), so the upper bound needs a name.
 */
export function workflowRunQuestionWaitedLabel(
  askedAt: number | undefined,
  now: number,
  formatMessage: FormatMessage,
): string | undefined {
  if (askedAt === undefined || !Number.isFinite(askedAt)) return undefined;
  const elapsed = now - askedAt;
  if (elapsed < WAITED_MINUTE_MS) return formatMessage({ id: "sidePane.time.justNow" });
  if (elapsed < WAITED_HOUR_MS) {
    return formatMessage(
      { id: "sidePane.time.minutesAgo" },
      { count: String(Math.floor(elapsed / WAITED_MINUTE_MS)) },
    );
  }
  if (elapsed < WAITED_DAY_MS) {
    return formatMessage(
      { id: "sidePane.time.hoursAgo" },
      { count: String(Math.floor(elapsed / WAITED_HOUR_MS)) },
    );
  }
  return formatMessage(
    { id: "sidePane.time.daysAgo" },
    { count: String(Math.floor(elapsed / WAITED_DAY_MS)) },
  );
}
