export interface PickerTemplateLike {
  readonly templateId: string;
}

/**
 * Neutrality (private working copy, a user ruling of 2026-11-27, as claimed in the repo comment): the template selection page no longer pins vendor-owned templates to the top as
 * an independent group with a brand name, and all templates are uniformly sorted alphabetically by localized display name, in a single group.
 *
 * Neutrality (private work copy): the template picker no longer hoists the vendor's own
 * templates into a leading branded group. Every template sorts alphabetically by its
 * localized display name in one group.
 */
export function orderProviderTemplatesForPicker<T extends PickerTemplateLike>(
  templates: readonly T[],
  displayName: (template: T) => string,
): readonly T[] {
  return Object.freeze(
    [...templates].sort((a, b) => displayName(a).localeCompare(displayName(b))),
  );
}
