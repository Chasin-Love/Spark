/**
 * IDs, URLs, keys and JSON in Provider / Model configuration are technical fields, not natural language.
 * Spell checking and auto-rewriting are disabled uniformly, so model IDs do not get misleading red underlines or get rewritten by the system.
 */
export const TECHNICAL_INPUT_ATTRIBUTES = {
  autoCapitalize: "none",
  autoComplete: "off",
  autoCorrect: "off",
  spellCheck: false,
} as const;
