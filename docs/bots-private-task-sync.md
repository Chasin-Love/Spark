# Private-chat bound task continuous relay

## Behavior and boundaries

After a Feishu/Lark, Telegram or Weixin iLink private chat binds a task, AI output from IM, desktop and phone input all relays back to the currently bound user. The channel replyMode is reused, and desktop input bodies are not additionally forwarded. Approvals/Q&A keep the original input's source authorization, never widening permissions because the subscription is resident.

A turn completing, failing or stopping only clears that turn's state, never releasing the bound subscription. Switching task, workspace, user or bot identity, or disabling/deleting, invalidates old targets; network requests already sent cannot be recalled. Enable, startup and connected-workspace restore subscribe to later events, never replaying history and never proactively connecting a remote for restore.

A background check every 10 seconds inspects existing remote connections and restores usable subscriptions, never proactively reconnecting; established subscriptions keep using continuous live events.

The same workspaceIdentity (locally falling back to workspacePath) and task share one Bot continuous event source; each receiving target processes serially and independently, and a failure must not block other targets. An automatic task matches its turn by the Host-dispatched runId, still using the terminal summary, merged with the same target's ordinary relay and never sent twice. Input admission and execution state stay with the existing task owner, with no new accepted queue; the desktop continuous and phone replayable boundaries are unchanged.

```mermaid
sequenceDiagram
  participant UI as desktop/phone/IM
  participant Task as task owner
  participant Bots as BotsService
  participant IM as channel
  UI->>Task: existing input command
  Task->>Bots: bot-channel-continuous output event
  Bots->>Bots: validate current binding, reset/finish per run
  Bots->>IM: send the reply to the matching target
  Note over Bots,IM: subscriptions survive a turn; after rebinding, old targets must not keep sending
```

## Weixin and failure handling

After inbound authorization passes, the latest context_token is saved per bot account and user to CredentialService; sending reads the latest value, supporting reuse after restart without assuming a fixed validity. The token must never appear in logs or getBotStates. When credentials are missing or the platform refuses, the existing deliveryError shows the failure plus guidance to message again in Weixin, and the task output is still kept. Updating the token only restores later sends, never auto-resending old replies.

The current process keeps each bot's most recent failed reply, and the user may explicitly resend the full body as text; the UI warns it may repeat already received content. Rebinding invalidates it, and a process restart keeps no pending retry body. Unknown results must never auto-resend, avoiding duplicate messages. Send rate limits and business errors must be preserved, never treating HTTP success as platform delivery success.

## Acceptance

- Three channels: after the first IM turn completes, desktop and phone each get one reply in the next two turns, with no prior-turn body or card pollution.
- When several targets share a task, only one underlying subscription is built, each target receiving replies independently; one target's failure does not affect another.
- A same-target automatic task sends only the terminal summary, never twice; later ordinary input restores the configured replyMode.
- Switching task or workspace, unbinding, disabling and deleting block late output; re-enabling restores the subscription. The same path with a different workspaceIdentity never crosses wires.
- Restart restores valid bindings without resending history; a disconnected remote is not proactively connected, and restores after reconnect.
- Weixin latest token replacement, post-restart read, user/bot isolation, and visible failures when missing or expired; unauthorized input must not overwrite a token.
- Feishu's two streaming-card turns are independent of each other; Telegram refusal, rate limiting and format fallback failures must not report success.
- Permissions and Q&A triggered from desktop/phone must not gain an operable IM authorization entry because of the private-chat subscription.

## Evidence

2026-09-17：

- service/provider/UI: `botsService.privateSync.test.ts` covers sustained multi-turn, multi-target, automatic-task runId isolation, Weixin credential update and service-restart read, rebinding, explicit failure retry and mirror batch; other Bot regressions ran with the UI retry interaction: 28 files, 432 cases passed.
- Desktop runner: the `BOT-E2E-PS-01` three-channel controlled-stream case passed (artifact `desktop-e2e-20260917035142993-p91509-fab905c1e30482ae`), proving service → HTTP and synthetic desktop/mobile input sources, never impersonating real phone/CLI input. Automatic-task delivery and the Feishu streaming-card cases were re-run in sync, all 3 specs passed.
- Root typecheck, E2E typecheck and architecture check passed; lint 0 errors, 48 pre-existing warnings.
- Real-component browser preview: 390px/1280px, Zai light/dark themes, Chinese/English; the button hides after success and is operable again after failure, no horizontal overflow, no console errors. CLI agent-browser was not installed; the built-in browser was used.
- Real IM accounts, Weixin with no inbound for a long period, Windows/Linux, real phone and remote reconnect are not yet tested; the new E2E stays pending, not promoted or added to CI.
