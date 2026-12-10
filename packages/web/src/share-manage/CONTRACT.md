# Share management page (web-share-manage)

The management page of the Web share site \`/share/manage\`, \`/cn/share/manage\`: lists the logged-in user's shares, supporting revoke, restore, delete, and editing validity and access. Spec: the "share validity and share management" section of \`docs/conversation-share-v1.md\`; the server contract is in section 17 of the zcode-server design doc.

Invariants:

- List, pagination cursor, row state, and confirmation dialogs are held only by \`ConversationShareManageLoader\`; the server response is the only truth, with no optimistic updates and no client-side expiry estimation.
- The only source of validity options is the server capabilities \`[min_ttl_ms, max_ttl_ms]\`, with the same rules as the publisher (\`conversationShareTtlChoices\`); when no range is declared or the read fails, the validity group is not shown.
- 同一行的操作串行：进行中禁用该行全部控件；不同行互不影响。
- 3211/3212 mean the share is no longer manageable and it is removed from the list; 401 clears login state back to the login page.
- A first-screen request's response is written to state only if the token at return is still the token at request time; after any request's 401 clears login state, all other late first-screen responses are dropped.
- Widening visibility (self only -> anyone with link), revoke, and delete must go through the confirmation dialog.
- The login card, error card, and theme switch reuse \`share/ConversationShareLandingPage\`; error classification reuses \`@spark/shared\`'s \`classifyConversationShareError\`.
- Dev mocks load only dynamically through \`mockConversationShareManageClient.ts\`, never entering the production bundle's static dependencies.
