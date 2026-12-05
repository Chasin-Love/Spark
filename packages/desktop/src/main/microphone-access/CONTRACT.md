# desktop-microphone-access

Composer voice input (\`docs/chat/composer-voice-input.md\`) in the Main process system-permissions section: check / request microphone system permission, macOS re-authorization, open the system settings page.

Invariants:

- Only the fixed system settings addresses listed by this module are opened; the renderer can only choose \`privacy\` or \`sound\` and cannot pass a URL.
- \`askForMediaAccess\` is only called when macOS reports \`not-determined\`; when Windows cannot determine the state it returns \`unsupported\` and defers to the real \`getUserMedia\` result.
- Linux has no unified system settings address, so \`openSettings\` returns \`false\`.
- Re-authorization only runs \`/usr/bin/tccutil reset Microphone <current App bundle id>\`; the bundle id is read from the running App's Info.plist, and the renderer cannot pass parameters. Dev builds (unpacked) skip tccutil.
- Whether a restart is needed after reset is decided by the post-reset state (still \`denied\` -> \`restart-required\`), not by timing.
- Already \`granted\` means no reset; concurrent reset requests are merged in the main process into a single run, with no parallel tccutil execution.
