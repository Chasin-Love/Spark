import { zcodeProtocolMethods } from "@spark/shared";
import type { ZCodeProtocolAgentServer } from "../../src/zcode-protocol/server.js";

/**
 * The fake Host answers session/readReplyLanguage, same result as a Host with no reply language set (language: null, no language announcement).
 * A real Host always answers this request immediately; when a fake Host answering only the methods it cares about leaves it unanswered,
 * the CLI waits out the request timeout on every input-attachment collection, slowing or timing out the case.
 */
export function answerReplyLanguageRequest(
  server: Pick<ZCodeProtocolAgentServer, "handleMessage">,
  message: { id?: unknown; method?: unknown },
): boolean {
  if (message.method !== zcodeProtocolMethods.sessionReadReplyLanguage) return false;
  if (typeof message.id !== "string" && typeof message.id !== "number") return false;
  void server.handleMessage({ id: message.id, result: { language: null } });
  return true;
}
