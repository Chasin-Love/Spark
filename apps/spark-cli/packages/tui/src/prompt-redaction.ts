// Transcript redaction for /login (private copy). Any provider's key typed after
// "/login <provider>" is hidden, not only the two vendor coding-plan ids.
// The first word after /login is the provider id and stays visible; everything after it is hidden.
export function redactSensitivePromptForTranscript(text: string): string {
  const trimmed = text.trim();
  const match = /^\/login\s+([^\s]+)(?:\s+([\s\S]+))?$/u.exec(trimmed);
  if (!match?.[2]?.trim()) return text;
  return `/login ${match[1]} <redacted>`;
}
