// Pure secret scan for conversation sharing (decision #10). Returns only the KIND of each
// finding, never the secret itself, so the message shown to the user cannot leak it.
const PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  ["private key block", /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/],
  ["Anthropic API key", /\bsk-ant-[A-Za-z0-9_-]{16,}/],
  ["OpenAI-style API key", /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}/],
  ["GitHub token", /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}/],
  ["AWS access key id", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ["Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["Slack token", /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ["JSON web token", /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ["password or secret assignment", /\b(?:password|passwd|secret|api[_-]?key|access[_-]?token)\b["']?\s*[:=]\s*["']?[^\s"',;]{8,}/i],
];

export function findShareSecrets(text: string): string[] {
  const kinds: string[] = [];
  for (const [kind, re] of PATTERNS) if (re.test(text)) kinds.push(kind);
  return kinds;
}

export function findShareSecretsInRows(rows: readonly unknown[]): string[] {
  let text = "";
  try {
    text = JSON.stringify(rows) ?? "";
  } catch {
    return [];
  }
  return findShareSecrets(text);
}
