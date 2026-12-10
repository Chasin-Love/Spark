# bot-topic-history-attachment

\`topicHistoryAttachment.ts\` writes Feishu topic increments as a \`text/plain\` attachment, handed to the model with the user message; server-side archiving is for permissions and checkpoints and does not generate model-hidden messages.

- Public surface: \`createTopicHistoryAttachment\` from \`../topicHistoryAttachment.ts\`; signature in \`contract.ts\`.
- Attachments carry the snapshot ID, coverage, and message body; files and images list only resource indices (A1, A2...), with contents not expanded. Each index item is \`{ inputId, messageId, index }\`, the input of \`ReadTopicResource\` ([Session tool design](../../../../../docs/architecture/forge-app-control-design.md) 0.8).
- 超过协议附件上限时抛错，不截断正文。
