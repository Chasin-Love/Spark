const SHARE_CONTEXT_BLOCK_PATTERN =
  /(?:\n\n)?# zcode-share-context:\n```zcode-share-context\n([\s\S]*?)\n```\s*$/u;

export interface ConversationShareContextReference {
  contextId: string;
  shareUrl: string;
}

/**
 * Takes the still-attachable share handover context out of a conversation snapshot.
 *
 * Deliberately consumes only the snapshot (no separate parameters accepted): this line broke once before — the composer used to read a parallel
 * sharedContextImport prop that SessionPane never passed, so the first message never carried sharedContextRefs,
 * the CLI-side pending→reserved→attached could not move a single step, and the model never got the shared content (the top read-only block showed as usual,
 * so nothing looked wrong). The snapshot is what the composer necessarily holds, and deriving from it can never be mis-wired again.
 *
 * The legacy shape (title only, no contextId) returns null: without a contextId no sharedContextRefs can be built,
 * and there is nothing to attach.
 */
export function resolveAttachableShareContext(
  sharedContextImport:
    | { contextId: string; title: string; shareUrl: string; status: string }
    | { title: string }
    | null
    | undefined,
): { contextId: string; title: string; shareUrl: string; status: string } | null {
  if (!sharedContextImport || !("contextId" in sharedContextImport)) return null;
  return sharedContextImport.status === "discarded" ? null : sharedContextImport;
}

function isReference(value: unknown): value is ConversationShareContextReference {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  if (Object.keys(candidate).some((key) => key !== "contextId" && key !== "shareUrl")) return false;
  if (typeof candidate.contextId !== "string" || typeof candidate.shareUrl !== "string")
    return false;
  try {
    const url = new URL(candidate.shareUrl);
    return /^\/cn\/share\/[^/]+$/u.test(url.pathname) && !url.search && !url.hash;
  } catch {
    return false;
  }
}

/**
 * Strips the share-URL tail block that historical messages may carry from the visible body.
 *
 * This block is no longer produced: it was purely renderer self-dealing (no consumer exists in CLI/shared), its only job
 * was to drive a chip that has since been cut, and the cost was stuffing the share URL into the body sent to the model. The write side is deleted; here
 * only the read side is kept, so messages sent between "the wiring fix" and "the chip removal" do not show bare markup as body text.
 */
export function parseConversationShareContext(text: string): {
  visibleContent: string;
  reference: ConversationShareContextReference | null;
} {
  const match = text.match(SHARE_CONTEXT_BLOCK_PATTERN);
  if (!match) return { visibleContent: text, reference: null };
  try {
    const parsed: unknown = JSON.parse(match[1] ?? "");
    return isReference(parsed)
      ? { visibleContent: text.slice(0, match.index).trimEnd(), reference: parsed }
      : { visibleContent: text, reference: null };
  } catch {
    return { visibleContent: text, reference: null };
  }
}
