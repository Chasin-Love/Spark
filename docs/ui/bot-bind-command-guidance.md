# Bot Bind Command Guidance

## Background

After the user generates a bind code in Bot settings, the UI only shows `/bind <code>` and a copy icon. The current notice does not clearly say "this command needs to be sent to the bot", so users easily mistake copying for completing the bind.

## Goal

- The bind command panel must show clear guidance before the command: copy the command below and send it to the bot in a DM.
- The copy button's copy uses "copy bind command", reducing ambiguity when only the icon is seen.
- The copy-success toast keeps giving the next step: open the bot DM, paste and send the command.
- Bind code expiry, refresh and countdown logic stay unchanged.

## UI Rules

- Use the existing `DetailPanel` level; no new overlay or nested card.
- The command body keeps using `font-mono` and `bg-surface`, keeping the technical look of copyable content.
- The guidance copy uses `text-ui-base leading-5 text-foreground-subtle`, fitting Chinese/English wrapping and mobile widths.
- The steps are only an auxiliary hint, introducing no new business state.

## Copy

- Title: 绑定命令 (Bind command)
- Guidance: 复制下面的绑定命令，并发送给机器人私聊。 (Copy the bind command below and send it to the bot in a DM.)
- Copy button: 复制绑定命令 (Copy bind command)
- Copy success: 绑定命令已复制，请打开机器人私聊，粘贴并发送。 (Bind command copied; open the bot DM, paste and send.)
