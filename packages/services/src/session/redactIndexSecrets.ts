// Decision 20: the local task search index must not keep secrets typed in chats in plain text.
// Replaces secret-looking values with a marker that names only the KIND. Pure, never throws.
const RULES: ReadonlyArray<readonly [string, RegExp]> = [
  ["private key", /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z]+ )?PRIVATE KEY-----|$)/g],
  ["api key", /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}/g],
  ["token", /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}/g],
  ["aws key", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  ["google key", /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ["slack token", /\bxox[abprs]-[A-Za-z0-9-]{10,}/g],
  ["jwt", /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g],
];
const ASSIGN = /(\b(?:password|passwd|secret|api[_-]?key|access[_-]?token)\b["']?\s*[:=]\s*["']?)[^\s"',;]{8,}/gi;

export function redactIndexSecrets(text: string): string {
  try {
    let out = text;
    for (const [kind, re] of RULES) out = out.replace(re, `[hidden ${kind}]`);
    return out.replace(ASSIGN, "$1[hidden secret]");
  } catch {
    return text;
  }
}
