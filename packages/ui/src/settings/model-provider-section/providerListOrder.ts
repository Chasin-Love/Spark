// Spark: the vendor preset rows (Z.ai, BigModel) share one list with every other provider.
// The user's own saved order is kept as it is; each vendor row is inserted at its alphabetical
// spot relative to that order, so no vendor gets a fixed first slot.
export function mergeProviderItemsNeutrally<T extends { label: string }>(
  presetItems: readonly T[],
  customItems: readonly T[],
): T[] {
  const out = [...customItems];
  const compare = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base" });
  for (const preset of [...presetItems].sort((a, b) => compare(a.label, b.label))) {
    const index = out.findIndex((item) => compare(item.label, preset.label) > 0);
    if (index < 0) out.push(preset);
    else out.splice(index, 0, preset);
  }
  return out;
}
