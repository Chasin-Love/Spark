# voice-input-service

The local Host service for Composer voice input (\`docs/chat/composer-voice-input.md\`): requests a realtime ASR ticket from forge-server, forwards renderer-captured PCM16 audio over WebSocket, and turns recognition events into \`VoiceInputEvent\`.

- \`IVoiceInputService\` (channel \`voice-input\`): \`start\`, \`sendAudio\`, \`finish\`, \`cancel\`; results emit \`started\` / \`result\` / \`completed\` / \`error\` via \`onEvent\`.
- \`createVoiceInputService({ apiClient, getToken, resolveOrigin })\` (\`node.ts\`): the ticket request goes through \`NodeApiClient\` (with \`forgejwttoken\`; 401 is handled by the global login-expiry flow); the WebSocket uses Node's native implementation with no \`Origin\` header.

Invariants:

- The only data source is the current session; only one session at a time, and a new \`start\` cancels the old one. Old-session callbacks and events are dropped directly.
- Each attempt emits at most one terminal event (\`completed\` or \`error\`); after \`cancel\` no more events are emitted.
- No client-side timeout; relies on server-side start / idle / finish timeouts.
- Logs do not record recognized text, audio, tickets, or JWTs.
- Exposed to the renderer only on the desktop base connection; not in the remote workspace RPC contract or the phone allowlist.
