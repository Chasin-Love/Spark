# UI Language (UI Locales)

## Supported Languages

| Locale  | Native name (shown in menu) | Message table                           |
| ------- | ---------------- | --------------------------------------- |
| `zh-CN` | 中文简体 (Simplified Chinese) | `packages/ui/src/i18n/locales/zh-CN.ts` |
| `en-US` | English          | `packages/ui/src/i18n/locales/en-US.ts` |
| `ja-JP` | 日本語 (Japanese) | `packages/ui/src/i18n/locales/ja-JP.ts` |
| `ru-RU` | Русский          | `packages/ui/src/i18n/locales/ru-RU.ts` |
| `ko-KR` | 한국어           | `packages/ui/src/i18n/locales/ko-KR.ts` |

Single source of truth: `SUPPORTED_LOCALES` in `packages/shared/src/protocol.ts` (the `Locale` type is derived from it).
The native-name table `LOCALE_NATIVE_NAMES` and helper functions are in `packages/shared/src/locale.ts`.
The settings-page language dropdown, the sidebar personal menu's 「界面语言」 (UI Language) and `LocaleSwitcher` all render from `SUPPORTED_LOCALES`,
with options showing native names that do not change with the UI language. Mobile Web remote control reuses the same settings-page component.

## Follow System

`resolveLocaleFromLanguageTag(tag)`：`zh*`→`zh-CN`，`ja*`→`ja-JP`，`ru*`→`ru-RU`，`ko*`→`ko-KR`，
anything else and empty → `en-US`. Main (`resolveSystemApplicationLocale`), Renderer (`navigator.language`) and
ErrorBoundary all use it, no longer each writing `startsWith("zh")`.

## Fallback Strategy

1. Messages: `ja-JP`/`ru-RU`/`ko-KR` are merged as `{ ...enUS, ...<locale> }` (`i18n/localeMessages.ts`),
   a missing key shows English and never exposes the key. `zh-CN` and `en-US` are complete tables.
2. Places with only Chinese and English content use `toZhOrEnLocale(locale)`: Chinese gets Chinese, everything else gets English. Applies to:
   official site/rewards/Coding Plan webview, community links, share-site paths, Provider template names, built-in Skill descriptions,
   marketing campaign content rendering, release notes, bot messages, mobile push, Main native menu/About/Finder/context menu/log-export prompts, and the request-safety verification UI language of the official version.
3. Content not translated: logs, protocol values, commands, error codes, and Chinese/English content returned by the server. No new keys are added for a new language.

## X-Client-Language

Rule: for requests sent to Spark/BigModel servers, `X-Client-Language` equals the BCP-47 value of the current UI language
(such as `ja-JP`), taking effect on the very next request after switching; it must not first degrade to Chinese/English. Detailed chain see
[Spark Endpoint Client Language Header](../forge-endpoint-client-language-header.md)。

## setting.json Storage Format and Downgrade Compatibility

Problem: the settings schema of v3.17.x and earlier is `locale: z.enum(["zh-CN","en-US"])`,
`localePreference: z.enum(["system","zh-CN","en-US"])`, with no `.catch`. On reading a new value such as `ja-JP`,
`appSettingsSchema.safeParse` fails and `settingService` returns **the entire settings** as defaults; after that, any
`update()` by the old version (changing settings, window size, recent projects, etc.) merges and writes to disk on top of the defaults, overwriting and losing all settings on disk.
It triggers on downgrade, or when the beta and release builds share `~/.spark/v2/setting.json`.

Storage format (read and written uniformly by functions in `packages/shared/src/locale.ts`; do not hand-write it elsewhere):

| Field                | Content                                                           | Who reads    |
| -------------------- | ----------------------------------------------------------------- | ------------ |
| `locale`             | `toZhOrEnLocale(real language)`, only `zh-CN`/`en-US`             | Old versions |
| `localePreference`   | `system`/`zh-CN`/`en-US` written as-is; `ja-JP`/`ru-RU`/`ko-KR` written as `en-US` | Old versions |
| `uiLocale`           | Real UI language (such as `ja-JP`)                                | New versions read first |
| `uiLocalePreference` | Real UI language preference (`system` or a specific language)     | New versions read first |

- Write: when `settingService` writes to disk it overwrites these four fields with `toPersistedSettingsLocaleFields(settings)`.
  The preference degrades to `en-US` rather than `system`: `en-US` matches the degraded value of `locale` and is also the new languages' message fallback language;
  degrading to `system` would make an old version on a Chinese system show Chinese, further from the user's intent of "chose a non-Chinese language".
- Read: the preprocess of `appSettingsSchema` (`applyPersistedUiLocaleFields`) uses
  `resolvePersistedUiLocale` / `resolvePersistedUiLocalePreference` to merge the new fields back into the in-memory
  `locale` / `localePreference`; a new field is only trusted when "its degraded value equals the old field", otherwise the old field wins
  (the old field was hand-edited or changed by a writer that only recognizes old fields). In-memory `AppSettings` does not contain the new fields, and `locale` is always the real language,
  so consumers like X-Client-Language, `SPARK_CLIENT_LANGUAGE`, telemetry and Host fallback do not perceive this conversion layer.
- Places that read the raw JSON directly must also prefer the new fields: Main's cold-start synchronous read (`desktopApplicationLocaleBootstrap.ts`)
  uses `resolvePersistedUiLocale`; every other place that reads settings goes through `settingService` / `appSettingsSchema`.
- The old version schema's top-level `z.object` strips by default (no `.strict()` / `.passthrough()`), so reading new fields does not error,
  but its disk writes drop the new fields: after downgrade then upgrade, the UI language returns to the old field's degraded value (such as `en-US`), and other settings are not lost.
- Internal development builds once wrote `ja-JP` and the like directly into the old fields: new versions recognize this as usual; when `shouldPersistSettingsMigrations`
  detects that an old field contains a value the old version does not recognize (`hasLegacyIncompatiblePersistedLocale`), it immediately migrates to the new format on disk.
- The renderer-process localStorage `forge-locale-preference` may store `ja-JP`; old versions validate on read and ignore unknown values, without affecting settings.
- E2E: CLH-03/04/05 of `settings/general/settings-client-language-header.test.ts` assert the on-disk format and the cold-start request language.

## Steps to Add a New Language

1. Append the locale to `SUPPORTED_LOCALES`; add an entry to `LOCALE_NATIVE_NAMES` and the short label of `LocaleSwitcher`.
2. Add the primary-language prefix mapping to `resolveLocaleFromLanguageTag`.
3. Create `packages/ui/src/i18n/locales/<locale>.ts` (translate only the keys already in `en-US.ts`, keeping `{name}` placeholders consistent),
   and register it in `i18n/localeMessages.ts` as `{ ...enUS, ...new table }`.
4. Run `pnpm typecheck`: every `Record<Locale, …>` exhaustive check will error; decide one by one whether to add content or switch to `toZhOrEnLocale`.
5. Check regional conventions such as the 「本周」 (This Week) start point (`project-sidebar/timelineDates.ts`).
6. Run the E2E `settings/general/settings-client-language-header.test.ts`.

## Known Limitations

- The UI language does not decide the Agent's (`apps/spark-cli`) reply language. The reply language is a separate setting under 「行为与工具」 (Behavior and Tools); when left empty, the model replies in the conversation language,
  see [Agent Reply Language](agent-reply-language.md). The language of the Agent request header is the X-Client-Language above.
- After downgrading to an old version the UI language shows the Chinese/English degraded value; an old version's disk write discards `uiLocale`, and on upgrading again you need to reselect Japanese/Russian/Korean (see downgrade compatibility above).
