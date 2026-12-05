import { useEffect, useState } from "react";
import type { BotContextState } from "@spark/shared";
import { useServices } from "@/hooks/useServices.js";
import { logger } from "@/logger.js";

export function useBotGroupMemberNames(context: BotContextState | null) {
  const { botsService } = useServices();
  const botId = context?.botId;
  const chatId = context?.group?.chatId;
  const authorizationId = context?.group?.authorizationId;
  const enabled = context?.group?.enabled;
  const key = JSON.stringify([botId, chatId, authorizationId, enabled]);
  const [resolved, setResolved] = useState<{ key: string; names: Record<string, string> } | null>(
    null,
  );
  useEffect(() => {
    let disposed = false;
    let loading = false;
    setResolved(null);
    const refresh = async () => {
      if (loading || !botId || !chatId || !enabled || !botsService.getGroupMemberNames) return;
      loading = true;
      try {
        const names = await botsService.getGroupMemberNames({ botId, chatId });
        if (!disposed) setResolved({ key, names });
      } catch (error) {
        if (!disposed) {
          setResolved(null);
          logger.debug("Failed to read the group member names", { error: String(error) });
        }
      } finally {
        loading = false;
      }
    };
    void refresh();
    const interval = setInterval(() => void refresh(), 60_000);
    window.addEventListener("focus", refresh);
    return () => {
      disposed = true;
      clearInterval(interval);
      window.removeEventListener("focus", refresh);
    };
  }, [botsService, botId, chatId, enabled, key]);
  // After switching group or authorization, hide the old cache immediately, without waiting for the effect cleanup to finish.
  return botId && chatId && enabled && resolved?.key === key
    ? { botId, chatId, names: resolved.names }
    : null;
}
