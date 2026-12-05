# Welcome Screen Provider Region Tags

The Welcome Screen's OAuth provider entries show both Z.AI and BigModel when signed out. To help users tell the two entries' service regions apart, a fixed region tag is shown after the button copy:

- Z.AI: Chinese `全球` (Global), English `Global`
- BigModel: Chinese `中国` (China), English `CN`

Tag copy must go through `packages/ui/src/i18n/locales/*`; the component keeps only the provider-id-to-message-id mapping. The tag only expresses entry region differences and takes no part in OAuth provider selection, ordering, availability or provider family domain checks. Size is a compact pill: `h-5 px-2 text-ui-xs`.

OAuth provider buttons use `Button variant="default"` with background from `bg-primary`. Under the ZAI theme, light mode is `#000000` and dark mode is `#ffffff`, with text using `text-primary-foreground`. The region tag is attached info inside the button and no longer uses the Coding Plan standalone gradient badge; its style should follow the button foreground color, using `border-primary-foreground/30 text-primary-foreground/60`，保证浅色和深色主题里都只是弱强调。
