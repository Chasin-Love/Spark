/**
 * The server warns (and still connects) when a remembered SSH server shows a different fingerprint.
 * The same words are shown as a pop-up. Never blocks anything.
 */
export function isSshSecurityWarning(message: string): boolean {
  return /^WARNING: the identity of SSH server \S+ has CHANGED/u.test(message.trim());
}
