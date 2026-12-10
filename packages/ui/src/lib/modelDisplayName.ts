// v67 (his word): the picker and chat bar showed the full model address
// ("hf.co/saidutta69/Qwen2.5-Coder-3B-Instruct-heretic:Q4_K_M"), too long to read.
// The display name keeps the model family, size, variant and quant, dropping the
// host/author prefix; the full address stays available on hover (item title).
export function formatModelDisplayName(modelId: string): string {
  const trimmed = modelId.trim();
  if (!trimmed) return modelId;
  // Drop the host/author prefix: everything through the last slash.
  const afterSlash = trimmed.slice(trimmed.lastIndexOf("/") + 1);
  // The quant rides after a colon; show it as a separate word.
  const display = afterSlash.replace(":", " ").trim();
  return display || trimmed;
}
