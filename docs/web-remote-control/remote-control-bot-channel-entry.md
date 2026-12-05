# Remote Control Bot Channel Entry

The remote control dialog now hosts two kinds of entries:

- Mobile Web: continues to use the current Web remote control session's connection state, QR code and copy link.
- Bot Channel: provides three entries, WeChat, Feishu and Telegram, for remote control from long-term or frequently used messaging tools.

Bot Channel card clicks uniformly open `packages/ui/src/BotsDialog.tsx`:

- If a bot for the channel already exists, select the first bot of that channel.
- If no bot exists for the channel, directly create a new bot for that channel and enter its configuration flow.

Entry selection logic is centralized in `resolveBotProviderEntry()`, so the remote control dialog does not need to understand BotsDialog's internal state structure.
