/**
 * Normalizes the sortable members co-owned by Built-in/Personal.
 *
 * Neutrality (private working copy, user ruling 2026-11-27): bring-your-own API key / local providers and vendor built-in
 * providers are all equal. An order the user explicitly arranged always comes first; a never-sorted member must not jump ahead of
 * the user's choices on account of being "built-in". Unsorted members follow at the end in Built-in subgroup then Personal subgroup order, so a remotely added
 * Built-in member doesn't sink to the very end of the whole list either (original protection unchanged).
 *
 * Neutrality (private work copy): explicit user order always leads; never-ordered members do
 * not jump ahead of it by ownership. Unordered builtin subgroup still precedes unordered
 * personal subgroup, so a remote-added builtin can never sink to the absolute end.
 */
export function resolveOwnedOrder<T extends string>(
  builtinIds: readonly T[],
  personalIds: readonly T[],
  requestedOrder: readonly T[],
): readonly T[] {
  const builtin = uniqueInOrder(builtinIds);
  const builtinSet = new Set(builtin);
  const personal = uniqueInOrder(personalIds).filter((id) => !builtinSet.has(id));
  const members = new Set([...builtin, ...personal]);
  const ordered = uniqueInOrder(requestedOrder).filter((id) => members.has(id));
  const orderedSet = new Set(ordered);
  return [
    ...ordered,
    // Spark neutrality: providers the user configured come before vendor built-ins they never ordered.
    ...personal.filter((id) => !orderedSet.has(id)),
    ...builtin.filter((id) => !orderedSet.has(id)),
  ];
}

function uniqueInOrder<T extends string>(values: readonly T[]): T[] {
  const seen = new Set<T>();
  const result: T[] = [];
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}
