import type {
  ConversationShareManagedItem,
  ConversationShareManagedList,
  ConversationShareManagedUpdateRequest,
  ConversationShareTtlOptions,
} from "@spark/shared";
import { ConversationSharePreviewClientError } from "../share/conversationSharePreviewClient.js";
import {
  CONVERSATION_SHARE_MANAGE_PAGE_SIZE,
  type ConversationShareManageApi,
} from "./contract.js";

const MOCK_SHARE_COUNT = 25;
const HOUR_MS = 60 * 60 * 1000;
// the cap is deliberately below the 30-day preset: SHARE-MG01 uses it to verify the validity options are bounded by the server range.
const MOCK_TTL_OPTIONS: ConversationShareTtlOptions = {
  defaultMs: 7 * 24 * HOUR_MS,
  minMs: HOUR_MS,
  maxMs: 7 * 24 * HOUR_MS,
};

function mockSearchParam(name: string): string | null {
  return new URLSearchParams(globalThis.location?.search).get(name);
}

async function mockDelay(name: string): Promise<void> {
  const delayMs = Number(mockSearchParam(name) ?? 0);
  if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
}

/**
 * dev-mode in-memory implementation: only for `pnpm dev:web-share:mock` and SHARE-MG01 browser acceptance.
 * 25 records guarantee a second page; every response returns a copy of the server view, so the page can only update from responses.
 */
export class MockConversationShareManageClient implements ConversationShareManageApi {
  private readonly items: ConversationShareManagedItem[];

  constructor(origin = globalThis.location?.origin ?? "http://localhost:5173") {
    const now = Date.now();
    this.items = Array.from({ length: MOCK_SHARE_COUNT }, (_, index) => {
      const shareCode = `mock-managed-${String(index + 1).padStart(2, "0")}`;
      return {
        share_id: `share-${index + 1}`,
        share_code: shareCode,
        share_url: `${origin}/cn/share/${shareCode}`,
        title:
          index === 0
            ? "A conversation share example with a very long title that must be truncated on narrow screens"
            : `Conversation share ${index + 1}`,
        access_mode:
          index % 3 === 0 ? "private" : index % 3 === 1 ? "public_readonly" : "public_importable",
        status: index === 2 ? "revoked" : "active",
        created_at: now - index * HOUR_MS,
        expires_at: now + (7 * 24 - index) * HOUR_MS,
      };
    });
  }

  async ttlOptions(accessToken: string): Promise<ConversationShareTtlOptions | undefined> {
    this.authorize(accessToken);
    // SHARE-MG01: ?mockTtlAuthFail=1 makes capabilities return 401 immediately, verifying a late list does not overwrite the login page.
    if (mockSearchParam("mockTtlAuthFail") === "1") this.authorize("");
    // SHARE-MG01: ?mockTtlDelayMs=N simulates a slow capabilities response, verifying the list is not blocked by it.
    await mockDelay("mockTtlDelayMs");
    return { ...MOCK_TTL_OPTIONS };
  }

  async list(accessToken: string, cursor?: string): Promise<ConversationShareManagedList> {
    this.authorize(accessToken);
    // SHARE-MG01: ?mockListDelayMs=N makes the list return after capabilities.
    await mockDelay("mockListDelayMs");
    const start = cursor ? Number(cursor) : 0;
    const end = start + CONVERSATION_SHARE_MANAGE_PAGE_SIZE;
    return {
      items: this.items.slice(start, end).map((item) => ({ ...item })),
      ...(end < this.items.length ? { next_cursor: String(end) } : {}),
    };
  }

  async update(
    accessToken: string,
    shareId: string,
    change: ConversationShareManagedUpdateRequest,
  ): Promise<ConversationShareManagedItem> {
    return this.mutate(accessToken, shareId, (item) => ({
      ...item,
      ...(change.access_mode ? { access_mode: change.access_mode } : {}),
      ...(change.ttl_ms ? { expires_at: Date.now() + change.ttl_ms } : {}),
    }));
  }

  async revoke(accessToken: string, shareId: string): Promise<ConversationShareManagedItem> {
    return this.mutate(accessToken, shareId, (item) => ({ ...item, status: "revoked" }));
  }

  async restore(accessToken: string, shareId: string): Promise<ConversationShareManagedItem> {
    return this.mutate(accessToken, shareId, (item) => ({ ...item, status: "active" }));
  }

  async remove(accessToken: string, shareId: string): Promise<void> {
    this.authorize(accessToken);
    const index = this.items.findIndex((item) => item.share_id === shareId);
    if (index >= 0) this.items.splice(index, 1);
  }

  private mutate(
    accessToken: string,
    shareId: string,
    change: (item: ConversationShareManagedItem) => ConversationShareManagedItem,
  ): ConversationShareManagedItem {
    this.authorize(accessToken);
    const index = this.items.findIndex((item) => item.share_id === shareId);
    if (index < 0) {
      throw new ConversationSharePreviewClientError({
        kind: "not_found",
        message: "Share not found",
        status: 404,
        code: 3211,
      });
    }
    const next = change(this.items[index]!);
    this.items[index] = next;
    return { ...next };
  }

  private authorize(accessToken: string): void {
    if (!accessToken) {
      throw new ConversationSharePreviewClientError({
        kind: "authentication_required",
        message: "Sign in required",
        status: 401,
      });
    }
  }
}
