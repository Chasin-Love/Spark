import { readSafeLocalStorage } from "@/lib/browserEnvironment.js";

/** Spark: open the new-chat screen on start instead of the last task. On by default; "0" turns it off. */
export const START_WITH_NEW_CHAT_STORAGE_KEY = "spark.startWithNewChat";

export function isStartWithNewChatEnabled(): boolean {
  return readSafeLocalStorage(START_WITH_NEW_CHAT_STORAGE_KEY) !== "0";
}
