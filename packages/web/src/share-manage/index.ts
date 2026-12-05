// public entry of the share management page; the dev mock is dynamically loaded separately from mockConversationShareManageClient.ts, out of the production bundle's static dependencies.
export { ConversationShareManageLoader } from "./ConversationShareManagePage.js";
export { ConversationShareManageClient } from "./conversationShareManageClient.js";
export type { ConversationShareManageApi } from "./contract.js";
