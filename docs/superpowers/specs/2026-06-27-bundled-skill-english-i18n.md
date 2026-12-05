# Chinese/English Descriptions for Built-in Skills in the `/` and `$` Panels

## Background

Spark's official built-in skills ship with the CLI through the official plugin. Users mainly discover them in the input box through two entries:

- `/` panel: the slash command panel also lists enabled skills as candidates, inserting `$skill` on selection.
- `$` panel: the skill mention panel shows skill candidates directly.

The official built-in skills' descriptions are currently some Chinese, some English; after switching the UI language, the `/` and `$` candidate panel descriptions do not follow the language.

## Goals

- Only provide Chinese / English descriptions for official built-in skills in the `/` and `$` candidate panels.
- User custom skills, third-party skills, Agent runtime injections and the CLI `zcode skills` output stay as-is.
- One localization helper is reused by both the `/` skill candidates and the `$` skill mention candidates, avoiding copy drift between the two.
- A skill with no localization hit keeps using the server-returned `description`.

## Non-goals

- No change to the `SKILL.md` body or frontmatter parsing format.
- No change to `@spark/protocol`, `@spark/contracts` or `ISkillsService` parameters.
- No effect on the model-visible skill selection metadata.
- No change to skill names, paths, enabled states, ordering or filter rules.

## Design

Add a UI-side helper:

- Inputs: `name`, `description`, `path`, `scope`, optional `pluginName`, current `Locale`.
- Localization is attempted only when the skill is judged an official built-in plugin skill: `scope === "plugin"` and `pluginName` belongs to the official built-in plugin set, or the path sits under the official plugin cache path.
- The copy table stores `zh-CN` / `en-US` descriptions keyed by skill `name`.
- Fallback: use the original `description` when no copy exists for the current language; keep the existing scope fallback when there is no description.

Integration points:

- `buildSkillSuggestions()` in `packages/ui/src/slashCommandHelpers.ts` takes the current locale and uses the helper to generate the `/` panel skill candidate descriptions.
- `packages/ui/src/mentions/providers/skillsMentionProvider.ts` reads the locale from `useZCodeIntl()` and uses the same helper to generate the `$` panel skill candidate descriptions and source labels.

## Verification

- Add `slashCommandHelpers` and `skillsMentionProvider` unit tests covering the official built-in skills' descriptions under Chinese and English locales.
- Run `pnpm typecheck` and `pnpm lint` per the repo requirements.
