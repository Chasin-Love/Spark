# Fix design for 11 directly fixable E2E failures

## Scope

This round only fixes the 11 failures in `summary.json` confirmed directly actionable:

- I35-I39 and I42, 6 Turbo provider cases: complete the WDIO Coding Plan mock's spec recognition.
- I25 and I29, 2 DeepSeek cases: case-local replay covers both the seed provider's OpenAI `/chat/completions` and the Anthropic `/messages` a restarted window may restore to first; the cases only verify provider/model, never pulling transport protocol races into semantics.
- `conversation-session-v4-refresh-permission`: no longer relies on the exact rule text hidden by product design, locating "always allow" through stable permission option semantics.
- `conversation-session-v4-queue`: the queue conflict toast assertion accepts both the Chinese and English copy the product supports.
- `conversation-session-v4-load-older`: records the real visible turn anchor when triggering backfill, correcting the viewport by DOM geometry delta after prepend; the existing total-height delta stays as the fallback with no DOM anchor.

I27 and I28 are out of scope; even if the shared fixes change their results, they are not declared fixed.

## Root causes and boundaries

### Provider startup and the replay contract

After the Turbo spec split, `shouldUseCodingPlanTeamMock` still only recognized the old spec, leaving no usable Coding Plan in the provider registry. The DeepSeek startup provider already uses `anthropic-messages`, but the two old fixtures still matched `/chat/completions` and returned OpenAI SSE.

```text
formal spec -> WDIO spec gate -> Coding Plan mock -> provider registry -> toolbar/session
                                  ^
                                  | misses the two post-split Turbo specs

startup DeepSeek(apiFormat=anthropic-messages) -> POST /anthropic/v1/messages
seeded DeepSeek(apiFormat=openai-compatible)   -> POST /chat/completions
case-local fixture                             -> two stable response contracts
```

The fix only updates E2E infrastructure and fixtures, changing no provider product logic.

### Permission option locating

The exact rule is not displayed per established product design, so the E2E helper can no longer infer allow-always from `data-permission-rule-scopes`. `PermissionDialog` exposes the normalized display kind on option buttons, and the helper selects by `allowAlways`. The refresh case keeps proving rule restoration through "dialog restored, approval succeeded, repeating the exact command no longer asks", never asserting the hidden text.

### Queue draft conflict notice

```text
workspace locale=zh-CN -> product shows the Chinese toast
                           |
old E2E only matched English ------+-> falsely reports the toast missing
```

Runtime logs confirm the product correctly blocked the withdrawal and showed the Chinese toast; the failure came from the test inheriting the workspace locale yet still only matching English. The assertion now accepts the same i18n key's Chinese and English copy, changing no queue admission, desktop continuous or Web replayable behavior.

### Load older anchor

```text
user nears the top
  -> record first visible turnId + viewport offset
  -> onLoadOlder
  -> prepend commit
  -> same turn new offset - old offset
  -> scrollTop += delta (before paint)
```

The old logic only compared `virtualizer.getTotalSize()`; when the prepended items' new estimated height had not yet entered that value the delta was 0, and by the next commit the "first row shrank" detection window was gone. A real DOM anchor wins, with the existing total-height delta fallback covering virtualized windows whose anchor is not yet mounted.

## Verification

- Second-scale unit tests cover the Turbo spec gate, permission option kind and prepend anchor delta.
- Both model-provider specs run the fixture check.
- Run the affected UI/desktop targeted tests.
- Finally run root `pnpm typecheck` and `pnpm lint`.
