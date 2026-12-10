# voice-input

The UI module for Composer voice input (\`docs/chat/composer-voice-input.md\`).

- \`useComposerVoiceInput({ inputApiRef, sessionId, enabled })\`: the state machine's only owner, returning \`available\`, \`state\`, \`toggle\`, \`settle(reason)\`.
- \`VoiceInputButton\`: a pure display component; pressing it does not steal input focus. The tooltip shows \`shortcut\` (empty string when unassigned).
- \`ui/useVoiceInputShortcut.ts\`: the shortcut \`toggleVoiceInput\`. Matching reads the effective table; ownership is judged by the caller's \`ownsEvent\` (SessionPane routes by conversation area); on a hit it focuses the input first, then calls \`toggle\`, holding no state. It does not respond at all while "recognizing"; pure Shift-character bindings do not match inside editable targets.
- \`ui/useMicrophonePermissionGuide.ts\`: the guide popover state for macOS / Windows permission denial (re-authorize, open system settings, restart Spark, re-check permission once on window focus); the popover is rendered by \`VoiceInputButton\`.
- \`adapters/pcmCapture.ts\`: getUserMedia + AudioWorklet, outputting 16kHz mono PCM16, one block per 100ms.
- \`domain/voiceInputFailure.ts\`: failure classification, silence judgment, and hint copy selection, pure functions.

Intersection with the editor: recognition results are written via \`LexicalChatInputHandle.setVoiceText\`, ending with \`endVoiceText\`. Voice text nodes and the last written content are held by the editor handle; this module keeps no second copy.

Invariants:

- One attemptId per recording; old attempts' events and async callbacks are dropped directly.
- User editing the input (\`onUserInputStart\` calling \`settle("user-input")\`), \`setVoiceText\` returning false, and send (\`await settle("submit")\`) all behave like clicking stop: send the tail block and finish, awaiting the final result. After the user takes over, interim results are no longer written; writing the final result does not move the cursor, and content the user appended after the voice text is kept.
- \`settle\`'s wait may span session switches and state changes: the caller must validate the target on resume, aborting on change; when the target is unchanged it must reread the latest state (Composer hands it the latest rendered \`submit\`), never reusing the pre-wait closure values.
- Only Escape deletes voice text; failure, session switch, or an unusable input (\`blocked\`) cancels immediately and keeps the voice text.
- When \`blocked\` (Composer disabled or hidden by an interaction card), \`toggle\` does not respond, the button is disabled, and the shortcut is not registered.
- 不加客户端超时，依赖服务端超时。
- Availability: \`platform.microphone\` exists, the base connection provides \`voiceInputService\`, and the user is logged in.
- 401 is not surfaced in this module; the global login-expiry dialog handles it.
