// ============================================================
// Token Estimation
// ============================================================

// One shared divisor for every token estimate (a local copy of 4 under-counted tokens by a quarter).
import { ESTIMATED_TOKEN_CHAR_DIVISOR } from "@spark/shared";

/**
 * Estimate the token count of text
 * Uses the shared character-estimate divisor, and Chinese characters keep an extra weight
 * This is a rough estimate, good enough for debugging and monitoring
 */
export function estimateTokens(text: string): number {
  // Chinese characters usually take more tokens than English characters, so they are counted as two estimated characters.
  const chineseChars = (text.match(/[一-鿿]/g) || []).length;
  const otherChars = text.length - chineseChars;

  return Math.ceil((chineseChars * 2 + otherChars) / ESTIMATED_TOKEN_CHAR_DIVISOR);
}
