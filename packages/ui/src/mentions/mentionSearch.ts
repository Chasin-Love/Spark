import type { MentionItem } from "@/mentions/mentionTypes.js";

/**
 * Safety-net cap for virtualized display. Large enough to never feel
 * "incomplete" to users, small enough to keep fuzzy-sort and virtualizer
 * memory in check for enormous monorepos.
 */
const MENTION_DISPLAY_CAP = 1000;
export const MENTION_DEFAULT_GROUP_PREVIEW_LIMIT = 3;
export const MENTION_FILES_ONLY_DEFAULT_PREVIEW_LIMIT = 10;

export function hasMentionQuery(query: string): boolean {
  return query.trim().length > 0;
}

export function getMentionGroupLimitForQuery(
  query: string,
  defaultLimit = MENTION_DEFAULT_GROUP_PREVIEW_LIMIT,
): number | undefined {
  return hasMentionQuery(query) ? undefined : defaultLimit;
}

interface FilterMentionItemsOptions {
  limit?: number;
  requireQuery?: boolean;
}

export interface MentionResultGroup<TItem = MentionItem> {
  id: string;
  title: string;
  items: TItem[];
  loading: boolean;
  errorText: string | null;
  emptyText: string;
  /** Show the group name even when only this group is visible (a plugin composer.mention group relies on its group name to explain the source). */
  showHeader?: boolean;
  /**
   * A weak hint line within a group (a plugin group's query failure, or the extension being stopped): without the red background of an error row, and without affecting other groups.
   * DESIGN.md "Extension slots": plugin-related status is explained in text only, with no destructive fill.
   */
  noticeText?: string | null;
}

export function buildVisibleMentionGroups<TItem>(
  groups: MentionResultGroup<TItem>[],
): MentionResultGroup<TItem>[] {
  return groups.filter(
    (group) =>
      group.loading ||
      group.errorText !== null ||
      Boolean(group.noticeText) ||
      group.items.length > 0,
  );
}

// Chinese queries go through only the two levels of prefix/substring: per-character subsequence matching is too loose for CJK ("浏器" would hit "浏览器操作"),
// and what Chinese users expect is a contiguous substring hit; English queries keep the subsequence level unchanged.
const HAN_QUERY_RE = /\p{Script=Han}/u;

function scoreFuzzyMatch(text: string, query: string): number | null {
  const normalizedText = text.trim().toLowerCase();
  const normalizedQuery = query.trim().toLowerCase();

  if (!normalizedText) {
    return null;
  }

  if (!normalizedQuery) {
    return 0;
  }

  if (normalizedText.startsWith(normalizedQuery)) {
    return normalizedText.length - normalizedQuery.length;
  }

  const substringIndex = normalizedText.indexOf(normalizedQuery);
  if (substringIndex !== -1) {
    return 100 + substringIndex;
  }

  if (HAN_QUERY_RE.test(normalizedQuery)) {
    return null;
  }

  let score = 200;
  let searchStart = 0;

  for (const char of normalizedQuery) {
    const foundIndex = normalizedText.indexOf(char, searchStart);
    if (foundIndex === -1) {
      return null;
    }

    score += foundIndex - searchStart;
    searchStart = foundIndex + 1;
  }

  return score + (normalizedText.length - normalizedQuery.length);
}

function sortScoredItems<T>(
  items: T[],
  getScore: (item: T) => number | null,
  getLabel: (item: T) => string,
): T[] {
  return items
    .map((item, index) => {
      const score = getScore(item);
      if (score === null) {
        return null;
      }

      return { index, item, score };
    })
    .filter(
      (
        item,
      ): item is {
        index: number;
        item: T;
        score: number;
      } => item !== null,
    )
    .sort((left, right) => {
      if (left.score !== right.score) {
        return left.score - right.score;
      }

      if (left.index !== right.index) {
        return left.index - right.index;
      }

      return getLabel(left.item).localeCompare(getLabel(right.item));
    })
    .map((item) => item.item);
}

export function filterMentionItems(items: MentionItem[], query: string): MentionItem[] {
  return filterMentionItemsWithOptions(items, query);
}

function applyMentionItemLimit(items: MentionItem[], limit?: number): MentionItem[] {
  if (!Number.isFinite(limit)) {
    return items;
  }

  const safeLimit = Math.max(0, Math.trunc(limit ?? 0));
  return items.slice(0, safeLimit);
}

function getDefaultMentionItemPriority(item: MentionItem): number {
  if (item.category !== "files") {
    return 0;
  }
  return item.data?.kind === "directory" ? 1 : 0;
}

function sortDefaultMentionItems(items: MentionItem[]): MentionItem[] {
  return items
    .map((item, index) => ({ index, item, priority: getDefaultMentionItemPriority(item) }))
    .sort((left, right) => left.priority - right.priority || left.index - right.index)
    .map(({ item }) => item);
}

export function filterMentionItemsWithOptions(
  items: MentionItem[],
  query: string,
  options: FilterMentionItemsOptions = {},
): MentionItem[] {
  const effectiveLimit = options.limit ?? MENTION_DISPLAY_CAP;
  const normalizedQuery = query.trim();
  if (!normalizedQuery) {
    // The `@` panel enters here as soon as it opens. Previously an empty query directly returned all files,
    // and a large workspace would instantly render thousands of options, and then every up/down key press would make the whole list take part in an update, which felt very laggy.
    // Here it supports "a query must be typed before results are shown" on demand, and keeps the result cap, to avoid pushing a large list into the render layer again.
    return options.requireQuery
      ? []
      : applyMentionItemLimit(sortDefaultMentionItems(items), effectiveLimit);
  }

  return applyMentionItemLimit(
    sortScoredItems(
      items,
      (item) => {
        const labelScore = scoreFuzzyMatch(item.label, normalizedQuery);
        // A plugin's long description is display-only, to avoid subsequence matching bringing unrelated candidates into the search (plugin-reference-mention).
        const descriptionScore =
          item.category === "plugins" ? null : scoreFuzzyMatch(item.description, normalizedQuery);
        const valueScore = scoreFuzzyMatch(item.value, normalizedQuery);
        const keywordScore = Math.min(
          ...(item.keywords ?? []).map((keyword) => {
            const score = scoreFuzzyMatch(keyword, normalizedQuery);
            return score === null ? Number.POSITIVE_INFINITY : score + 300;
          }),
          Number.POSITIVE_INFINITY,
        );
        const bestScore = Math.min(
          labelScore ?? Number.POSITIVE_INFINITY,
          valueScore !== null ? valueScore + 25 : Number.POSITIVE_INFINITY,
          descriptionScore !== null ? descriptionScore + 100 : Number.POSITIVE_INFINITY,
          keywordScore,
        );

        return Number.isFinite(bestScore) ? bestScore : null;
      },
      (item) => item.label,
    ),
    effectiveLimit,
  );
}
